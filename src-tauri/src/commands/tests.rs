use std::time::Duration;

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

use super::{
    client::{
        complete, complete_cancellable, endpoint, fetch_models, http_client,
        http_client_with_timeouts,
    },
    list_models_with,
    metrics::{ChunkIntervals, CompletionMetrics},
    response_timeout,
    sse::{MAX_SSE_EVENT_BYTES, SseDecoder},
    stream::CompletionStream,
    types::{
        ChatPayload, ChatRequest, CompletionDelta, Message, Model, Provider, ReasoningEffort, Role,
        StreamOptions, WireRequest,
    },
};
use crate::{
    error::{Error, ErrorKind},
    storage::StorageError,
};

async fn server(status: &str, body: &str) -> (String, tokio::task::JoinHandle<String>) {
    stream_server(status, vec![(Duration::ZERO, body.as_bytes().to_vec())], 0).await
}

async fn stream_server(
    status: &str,
    chunks: Vec<(Duration, Vec<u8>)>,
    missing_bytes: usize,
) -> (String, tokio::task::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1/", listener.local_addr().unwrap());
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        chunks.iter().map(|(_, bytes)| bytes.len()).sum::<usize>() + missing_bytes
    );
    let task = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        socket.set_nodelay(true).unwrap();
        let mut bytes = Vec::new();
        let mut buffer = [0; 4096];
        loop {
            let count = socket.read(&mut buffer).await.unwrap();
            assert!(count > 0, "request ended before its body");
            bytes.extend_from_slice(&buffer[.. count]);
            if let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&bytes[.. end]);
                let length: usize = headers
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse().unwrap())
                    })
                    .unwrap_or(0);
                if bytes.len() >= end + 4 + length {
                    break;
                }
            }
        }
        socket.write_all(response.as_bytes()).await.unwrap();
        for (delay, chunk) in chunks {
            tokio::time::sleep(delay).await;
            if socket.write_all(&chunk).await.is_err() {
                break;
            }
        }
        String::from_utf8(bytes).unwrap()
    });
    (base, task)
}

fn event(delta: serde_json::Value, finish_reason: Option<&str>) -> String {
    format!(
        "data: {}\n\n",
        serde_json::json!({
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}]
        })
    )
}

fn completion(text: &str) -> String {
    format!(
        "{}data: [DONE]\n\n",
        event(
            serde_json::json!({"role": "assistant", "content": text}),
            Some("stop")
        )
    )
}

fn payload(base_url: String, effort: &str) -> ChatPayload {
    serde_json::from_value(serde_json::json!({
        "provider": {"base_url": base_url},
        "request": {"model": "local-model", "messages": [{"role": "user", "content": "Hello"}], "reasoning_effort": effort}
    })).unwrap()
}

#[tokio::test]
async fn delivers_deltas_before_http_completion() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let (emitted, observed) = tokio::sync::oneshot::channel();
    let first = event(serde_json::json!({"reasoning_content":"Thinking"}), None);
    let last = completion("Answer");
    let task = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        let mut buffer = [0; 4096];
        loop {
            let count = socket.read(&mut buffer).await.unwrap();
            assert!(count > 0);
            request.extend_from_slice(&buffer[.. count]);
            if let Some(end) = request.windows(4).position(|part| part == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&request[.. end]);
                let length: usize = headers
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse().unwrap())
                    })
                    .unwrap_or(0);
                if request.len() >= end + 4 + length {
                    break;
                }
            }
        }
        socket.write_all(format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{first}",
            first.len() + last.len(),
        ).as_bytes()).await.unwrap();
        observed.await.unwrap();
        socket.write_all(last.as_bytes()).await.unwrap();
    });
    let mut emitted = Some(emitted);
    let mut deltas = Vec::new();
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        complete(&http_client().unwrap(), payload(base, "off"), |delta| {
            if delta.reasoning == "Thinking" {
                emitted.take().unwrap().send(()).unwrap();
            }
            deltas.push(delta);
            Ok(())
        }),
    )
    .await
    .unwrap();
    task.await.unwrap();
    assert!(result.error.is_none(), "{:?}", result.error);
    assert_eq!(
        deltas,
        vec![
            CompletionDelta {
                content: "".into(),
                reasoning: "Thinking".into()
            },
            CompletionDelta {
                content: "Answer".into(),
                reasoning: "".into()
            },
        ]
    );
    let reply = result.message.unwrap();
    assert_eq!(reply.content, "Answer");
    assert_eq!(reply.reasoning, "Thinking");
}

#[test]
fn streams_fragmented_reasoning_and_counts_each_event_once() {
    let mut decoder = SseDecoder::default();
    let mut stream = CompletionStream::default();
    let mut deltas = Vec::new();
    for (elapsed, delta, finish) in [
        (
            5.0,
            serde_json::json!({"role":"assistant","content":""}),
            None,
        ),
        (10.0, serde_json::json!({"reasoning_content":"Ré"}), None),
        (
            30.0,
            serde_json::json!({"content":"Hi","reasoning":"ason"}),
            None,
        ),
        (40.0, serde_json::json!({}), Some("stop")),
    ] {
        for byte in event(delta, finish).replace('\n', "\r\n").as_bytes() {
            assert!(
                !decoder
                    .feed(std::slice::from_ref(byte), |data| stream.event(
                        data,
                        elapsed,
                        &mut |delta| {
                            deltas.push(delta);
                            Ok(())
                        },
                    ))
                    .unwrap()
            );
        }
    }
    assert_eq!(
        deltas,
        vec![
            CompletionDelta {
                content: "".into(),
                reasoning: "Ré".into()
            },
            CompletionDelta {
                content: "Hi".into(),
                reasoning: "ason".into()
            },
        ]
    );
    assert_eq!(stream.metrics.ttft_ms, Some(10.0));
    assert_eq!(stream.intervals.count, 1);
    assert_eq!(stream.intervals.mean, 20.0);
    // Both reasoning chunks count, whichever field carried them; content-only ones do not.
    assert_eq!(stream.metrics.reasoning_chunks, Some(2));
    assert!(stream.validate().is_ok());
    let reply = stream.finish(50.0, None).message.unwrap();
    assert_eq!(reply.reasoning, "Réason");
    assert_eq!(serde_json::to_value(reply).unwrap()["reasoning"], "Réason");
}

#[test]
fn retains_emitted_deltas_on_stream_errors() {
    for (tail, expected) in [
        ("data: broken\n\n".into(), "invalid JSON"),
        (
            "data: {\"error\":{\"message\":\"secret\"}}\n\n".into(),
            "stream error",
        ),
        (
            event(
                serde_json::json!({"refusal":"secret","content":"not emitted"}),
                None,
            ),
            "refused",
        ),
        ("data: {\"choices\":".into(), "truncated SSE"),
        (String::new(), "missing finish_reason"),
    ] {
        let mut decoder = SseDecoder::default();
        let mut stream = CompletionStream::default();
        let mut deltas = Vec::new();
        let mut emit = |delta| {
            deltas.push(delta);
            Ok(())
        };
        decoder
            .feed(
                event(
                    serde_json::json!({"content":"partial","reasoning":"why"}),
                    None,
                )
                .as_bytes(),
                |data| stream.event(data, 10.0, &mut emit),
            )
            .unwrap();
        let error = decoder
            .feed(tail.as_bytes(), |data| stream.event(data, 20.0, &mut emit))
            .and_then(|_| decoder.finish())
            .and_then(|()| stream.validate())
            .unwrap_err();
        assert!(error.to_string().contains(expected), "{error}");
        let kind = if matches!(expected, "stream error" | "refused") {
            ErrorKind::ProviderError
        } else {
            ErrorKind::InvalidResponse
        };
        assert_eq!(error.kind(), kind);
        assert_eq!(
            deltas,
            vec![CompletionDelta {
                content: "partial".into(),
                reasoning: "why".into()
            }]
        );
        let reply = stream.finish(30.0, Some(error)).message.unwrap();
        assert_eq!(reply.content, "partial");
        assert_eq!(reply.reasoning, "why");
    }
}

#[test]
fn omits_reasoning_from_request_messages_and_empty_replies() {
    let request = ChatRequest {
        model: "local".into(),
        messages: vec![Message {
            role: Role::Assistant,
            content: "Hi".into(),
            reasoning: "private metadata".into(),
            ..Default::default()
        }],
        reasoning_effort: ReasoningEffort::Off,
    };
    let wire = serde_json::to_value(WireRequest {
        model: &request.model,
        messages: &request.messages,
        reasoning_effort: "none",
        stream: true,
        stream_options: StreamOptions {
            include_usage: true,
        },
        tools: &[],
    })
    .unwrap();
    assert_eq!(
        wire["messages"],
        serde_json::json!([{"role":"assistant","content":"Hi"}])
    );
    let reply = Message {
        role: Role::Assistant,
        content: "Hi".into(),
        ..Default::default()
    };
    assert!(
        serde_json::to_value(reply)
            .unwrap()
            .get("reasoning")
            .is_none()
    );
}

#[tokio::test]
async fn posts_completion_and_maps_effort() {
    let client = http_client().unwrap();
    for (effort, wire) in [
        ("off", "none"),
        ("low", "low"),
        ("medium", "medium"),
        ("high", "high"),
        ("xhigh", "xhigh"),
        ("max", "xhigh"),
    ] {
        let (base, task) = server("200 OK", &completion("Hi")).await;
        let result = complete(&client, payload(base, effort), |_| Ok(())).await;
        assert!(result.error.is_none(), "{:?}", result.error);
        let reply = result.message.unwrap();
        assert_eq!(result.metrics.http_status, Some(200));
        assert_eq!(result.metrics.finish_reason.as_deref(), Some("stop"));
        assert_eq!(result.metrics.input_tokens, None);
        assert_eq!(result.metrics.output_tokens, None);
        assert_eq!(result.metrics.output_tps, None);
        assert_eq!(result.metrics.tpot_ms, None);
        assert_eq!(reply.role, Role::Assistant);
        assert_eq!(reply.content, "Hi");
        let request = task.await.unwrap();
        assert!(request.starts_with("POST /v1/chat/completions HTTP/1.1\r\n"));
        let body: serde_json::Value =
            serde_json::from_str(request.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_eq!(
            body,
            serde_json::json!({
                "model": "local-model", "messages": [{"role": "user", "content": "Hello"}],
                "reasoning_effort": wire, "stream": true, "stream_options": {"include_usage": true}
            })
        );
    }
}

#[tokio::test]
async fn rejects_provider_errors_and_invalid_replies() {
    let client = http_client().unwrap();
    for (status, body, expected) in [
        ("401 Unauthorized", "secret provider detail".into(), "HTTP 401"),
        ("429 Too Many Requests", "secret provider detail".into(), "HTTP 429"),
        ("500 Internal Server Error", "secret provider detail".into(), "HTTP 500"),
        ("302 Found", String::new(), "HTTP 302"),
        ("200 OK", "data: not json\n\n".into(), "invalid JSON"),
        ("200 OK", "data: {\"choices\":[]}\n\n".into(), "no choices"),
        ("200 OK", event(serde_json::json!({"role":"assistant","content":null,"tool_calls":[]}), Some("stop")), "no assistant text"),
        ("200 OK", completion(" "), "no assistant text"),
        ("200 OK", event(serde_json::json!({"role":"assistant","refusal":"secret refusal"}), None), "refused"),
        ("200 OK", event(serde_json::json!({"role":"user","content":"Hi"}), None), "not return an assistant"),
        ("200 OK", event(serde_json::json!({"content":"partial"}), None), "missing finish_reason"),
        ("200 OK", "data: [DONE]\n\n".into(), "missing finish_reason"),
        ("200 OK", "data: {\"choices\":".into(), "truncated SSE"),
        ("200 OK", "data: {}\n\n".into(), "no choices"),
        ("200 OK", "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":7}}]}\n\n".into(), "invalid JSON"),
        ("200 OK", "data: {\"choices\":[{\"index\":1,\"delta\":{\"content\":\"Hi\"},\"finish_reason\":\"stop\"}]}\n\n".into(), "choice index"),
        ("200 OK", format!("{}data: broken\n\n", event(serde_json::json!({"content":"partial"}), None)), "invalid JSON"),
        ("200 OK", "data: {\"error\":{\"message\":\"secret detail\"}}\n\n".into(), "stream error"),
        ("200 OK", event(serde_json::json!({"content":"partial"}), Some("error")), "error finish reason"),
        ("200 OK", format!("{}data: broken\n\n", event(serde_json::json!({"content":"partial"}), Some("stop"))), "invalid JSON"),
    ] {
        let (base, task) = server(status, &body).await;
        let result = complete(&client, payload(base, "off"), |_| Ok(())).await;
        assert_eq!(result.metrics.http_status, Some(status[..3].parse().unwrap()));
        let error = result.error.unwrap();
        assert!(error.contains(expected), "{error}");
        assert!(!error.contains("secret"));
        let kind = if !status.starts_with("200") {
            ErrorKind::HttpStatus
        } else if matches!(expected, "stream error" | "refused" | "error finish reason") {
            ErrorKind::ProviderError
        } else {
            ErrorKind::InvalidResponse
        };
        assert_eq!(result.error_kind, Some(kind));
        // What the provider said is kept apart from `error`, in the detail.
        let detail = result.error_detail.unwrap();
        assert!(detail.starts_with(&format!("HTTP status: {}", &status[..3])));
        if body.contains("secret") {
            assert!(detail.contains("secret"), "{detail}");
        }
        task.await.unwrap();
    }
}

#[tokio::test]
async fn details_a_reply_that_ends_while_reasoning() {
    let body = event(serde_json::json!({"reasoning_content":"Hmm"}), Some("stop"));
    let (base, task) = server("200 OK", &body).await;
    let result = complete(&http_client().unwrap(), payload(base, "off"), |_| Ok(())).await;
    let detail = result.error_detail.unwrap();
    assert!(
        detail.contains("finish_reason: stop\ncontent: 0 chars, reasoning: 3 chars"),
        "{detail}"
    );
    task.await.unwrap();
}

#[test]
fn redacts_the_api_key_and_bounds_the_detail() {
    let mut stream = CompletionStream::default();
    stream.note(&format!("bad key sk-test {}", "é".repeat(5000)));
    stream.redact_cause(Some(" sk-test "));
    let detail = stream
        .finish(0.0, Some(Error::Network("failed")))
        .error_detail
        .unwrap();
    assert!(detail.starts_with("bad key [redacted] "));
    assert_eq!(detail.chars().count(), 4001);
}

#[tokio::test]
async fn measures_delayed_fragmented_sse_and_provider_usage() {
    let first = event(serde_json::json!({"content":"Hé"}), None).replace('\n', "\r\n");
    let split = first
        .as_bytes()
        .iter()
        .position(|byte| *byte == 0xc3)
        .unwrap()
        + 1;
    let delay = Duration::from_millis(40);
    let (base, task) = stream_server("200 OK", vec![
        (delay, b": keepalive\r\n\r\n".to_vec()),
        (delay, b"data: {\"choices\":[\r\ndata: {\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"\"},\"finish_reason\":null}]}\r\n\r\n".to_vec()),
        (delay, first.as_bytes()[..split].to_vec()),
        (delay, first.as_bytes()[split..].to_vec()),
        (delay, event(serde_json::json!({"content":"llo"}), None).into_bytes()),
        (delay, b"data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"timings\":{\"prompt_ms\":12.5,\"predicted_ms\":47}}\n\n".to_vec()),
        (delay, b"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":4,\"total_tokens\":11,\"prompt_tokens_details\":{\"cached_tokens\":0},\"completion_tokens_details\":{\"reasoning_tokens\":2}}}\n\n".to_vec()),
        (delay, b"data: [DONE]\n\n".to_vec()),
    ], 0).await;
    let result = complete(&http_client().unwrap(), payload(base, "off"), |_| Ok(())).await;
    assert!(result.error.is_none(), "{:?}", result.error);
    assert_eq!(result.message.unwrap().content, "Héllo");
    let metrics = result.metrics;
    assert!(metrics.ttfb_ms.unwrap() >= 20.0);
    assert!(metrics.ttft_ms.unwrap() >= metrics.ttfb_ms.unwrap() + 70.0);
    assert!(metrics.e2e_ms >= metrics.ttft_ms.unwrap() + 90.0);
    assert_eq!(
        metrics.decode_ms,
        Some(metrics.e2e_ms - metrics.ttft_ms.unwrap())
    );
    assert_eq!(metrics.input_tokens, Some(7));
    assert_eq!(metrics.output_tokens, Some(4));
    assert_eq!(metrics.total_tokens, Some(11));
    assert_eq!(metrics.cached_tokens, Some(0));
    assert_eq!(metrics.reasoning_tokens, Some(2));
    assert_eq!(metrics.prefill_ms, Some(12.5));
    assert_eq!(metrics.server_decode_ms, Some(47.0));
    assert_eq!(
        metrics.output_tps,
        Some(4000.0 / metrics.decode_ms.unwrap())
    );
    assert_eq!(metrics.tpot_ms, Some(metrics.decode_ms.unwrap() / 3.0));
    assert!(metrics.chunk_interval_mean_ms.unwrap() >= 20.0);
    assert_eq!(
        metrics.chunk_interval_max_ms,
        metrics.chunk_interval_mean_ms
    );
    assert_eq!(metrics.chunk_interval_stddev_ms, Some(0.0));
    let serialized = serde_json::to_value(metrics).unwrap();
    for name in ["connection_ms", "tcp_ms"] {
        assert!(
            serialized[name].as_f64().is_some_and(|v| v >= 0.0),
            "{name}"
        );
    }
    for name in ["dns_ms", "tls_ms"] {
        assert!(serialized[name].is_null(), "{name}");
    }
    let request = task.await.unwrap();
    assert!(!request.to_ascii_lowercase().contains("authorization:"));
}

#[tokio::test]
async fn accepts_clean_finished_stream_and_retains_zero_usage() {
    let body = format!(
        "{}data: {{\"usage\":{{\"prompt_tokens\":0,\"completion_tokens\":0,\"total_tokens\":0}}}}\n\n",
        event(serde_json::json!({"content":"Hi"}), Some("length"))
    );
    let (base, task) = server("200 OK", &body).await;
    let result = complete(&http_client().unwrap(), payload(base, "off"), |_| Ok(())).await;
    assert!(result.error.is_none(), "{:?}", result.error);
    assert_eq!(result.metrics.finish_reason.as_deref(), Some("length"));
    assert_eq!(result.metrics.input_tokens, Some(0));
    assert_eq!(result.metrics.output_tokens, Some(0));
    assert_eq!(result.metrics.total_tokens, Some(0));
    assert_eq!(result.metrics.output_tps, None);
    assert_eq!(result.metrics.tpot_ms, None);
    assert_eq!(result.metrics.cached_tokens, None);
    assert_eq!(result.metrics.reasoning_tokens, None);
    assert_eq!(result.metrics.chunk_interval_mean_ms, None);
    task.await.unwrap();
}

#[tokio::test]
async fn preserves_partial_text_on_malformed_and_incomplete_bodies() {
    let first = event(serde_json::json!({"content":"partial"}), None);
    for (tail, missing_bytes) in [
        (b"data: broken\n\n".as_slice(), 0),
        (b"data: {\"choices\":".as_slice(), 0),
        (b"".as_slice(), 100),
        (b"data: \xff\n\n".as_slice(), 0),
    ] {
        let (base, task) = stream_server(
            "200 OK",
            vec![
                (Duration::ZERO, first.as_bytes().to_vec()),
                (Duration::from_millis(10), tail.to_vec()),
            ],
            missing_bytes,
        )
        .await;
        let mut deltas = Vec::new();
        let result = complete(&http_client().unwrap(), payload(base, "off"), |delta| {
            deltas.push(delta);
            Ok(())
        })
        .await;
        assert_eq!(
            deltas,
            vec![CompletionDelta {
                content: "partial".into(),
                reasoning: "".into()
            }]
        );
        assert!(result.error.is_some());
        assert_eq!(result.message.unwrap().content, "partial");
        assert_eq!(result.metrics.http_status, Some(200));
        assert!(!result.metrics.timed_out);
        assert!(result.metrics.ttft_ms.is_some());
        assert_eq!(result.metrics.output_tokens, None);
        task.await.unwrap();
    }
}

#[tokio::test]
async fn records_body_timeout_and_connection_failure() {
    let first = event(serde_json::json!({"content":"partial"}), None);
    let (base, task) = stream_server(
        "200 OK",
        vec![
            (Duration::ZERO, first.into_bytes()),
            (Duration::from_millis(250), completion("late").into_bytes()),
        ],
        0,
    )
    .await;
    let client =
        http_client_with_timeouts(Duration::from_secs(5), Duration::from_millis(100)).unwrap();
    let result = complete(&client, payload(base, "off"), |_| Ok(())).await;
    assert!(result.error.unwrap().contains("timed out"));
    assert_eq!(result.error_kind, Some(ErrorKind::Timeout));
    assert!(result.metrics.timed_out);
    assert_eq!(result.metrics.http_status, Some(200));
    assert_eq!(result.message.unwrap().content, "partial");
    task.await.unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    drop(listener);
    let result = complete(&http_client().unwrap(), payload(base, "off"), |_| Ok(())).await;
    assert!(result.error.unwrap().contains("Could not reach"));
    assert_eq!(result.error_kind, Some(ErrorKind::Network));
    assert_eq!(result.metrics.http_status, None);
    assert_eq!(result.metrics.ttfb_ms, None);
    assert_eq!(result.metrics.ttft_ms, None);
    assert!(result.message.is_none());
}

#[test]
fn bounds_sse_events_and_handles_every_byte_fragment() {
    let body = completion("Hé\n世界");
    let mut decoder = SseDecoder::default();
    let mut stream = CompletionStream::default();
    let mut done = false;
    for byte in body.as_bytes() {
        done |= decoder
            .feed(std::slice::from_ref(byte), |data| {
                stream.event(data, 1.0, &mut |_| Ok(()))
            })
            .unwrap();
    }
    assert!(done);
    assert!(stream.validate().is_ok());
    assert_eq!(stream.text, "Hé\n世界");
    let mut decoder = SseDecoder::default();
    let error = decoder
        .feed(&vec![b'x'; MAX_SSE_EVENT_BYTES + 1], |_| Ok(false))
        .unwrap_err();
    assert!(error.to_string().contains("oversized"));
    assert!(decoder.line.len() <= MAX_SSE_EVENT_BYTES);
}

#[test]
fn derives_tpot_without_inventing_token_counts_or_itl() {
    for tokens in [None, Some(0), Some(1), Some(2)] {
        for end_ms in [10.0, 30.0] {
            let stream = CompletionStream {
                metrics: CompletionMetrics {
                    ttft_ms: Some(10.0),
                    output_tokens: tokens,
                    ..Default::default()
                },
                ..Default::default()
            };
            let metrics = stream.finish(end_ms, None).metrics;
            assert_eq!(metrics.decode_ms, Some(end_ms - 10.0));
            assert_eq!(
                metrics.tpot_ms,
                tokens
                    .filter(|count| *count > 1)
                    .map(|count| (end_ms - 10.0) / (count - 1) as f64)
            );
            assert_eq!(
                metrics.output_tps,
                tokens
                    .filter(|count| *count > 0 && end_ms > 10.0)
                    .map(|count| count as f64 * 1000.0 / (end_ms - 10.0))
            );
        }
    }
    let mut intervals = ChunkIntervals::default();
    for elapsed in [0.0, 10.0, 30.0, 60.0] {
        intervals.record(elapsed);
    }
    assert_eq!(intervals.count, 3);
    assert_eq!(intervals.mean, 20.0);
    assert_eq!(intervals.max, 30.0);
    assert_eq!(intervals.m2 / intervals.count as f64, 200.0 / 3.0);
}

#[tokio::test]
async fn ignores_invalid_optional_model_context_lengths() {
    for value in ["null", "0", "-1", "2.5", "\"32768\"", "{}", "[]", "true"] {
        let body = format!("{{\"data\":[{{\"id\":\"local\",\"context_length\":{value}}}]}}");
        let (base_url, task) = server("200 OK", &body).await;
        let models = fetch_models(
            &http_client().unwrap(),
            Provider {
                id: None,
                base_url: Some(base_url),
                api_key: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(models[0].context_length, None, "{value}");
        task.await.unwrap();
    }
}

#[tokio::test]
async fn gets_provider_models() {
    let (base_url, task) = server(
        "200 OK",
        r#"{"data":[{"id":"Qwen/Qwen3-8B","object":"model","context_length":32768},{"id":"llama3.2:latest"}]}"#,
    )
    .await;
    let models = fetch_models(
        &http_client().unwrap(),
        Provider {
            id: None,
            base_url: Some(base_url),
            api_key: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        models,
        vec![
            Model {
                id: "Qwen/Qwen3-8B".into(),
                context_length: Some(32768),
            },
            Model {
                id: "llama3.2:latest".into(),
                context_length: None,
            },
        ]
    );
    let request = task.await.unwrap();
    assert!(request.starts_with("GET /v1/models HTTP/1.1\r\n"));
    assert!(!request.to_ascii_lowercase().contains("authorization:"));
    assert_eq!(request.split_once("\r\n\r\n").unwrap().1, "");
}

#[tokio::test]
async fn accepts_empty_model_list() {
    let (base_url, task) = server("200 OK", r#"{"data":[]}"#).await;
    let models = fetch_models(
        &http_client().unwrap(),
        Provider {
            id: None,
            base_url: Some(base_url),
            api_key: None,
        },
    )
    .await
    .unwrap();
    assert!(models.is_empty());
    task.await.unwrap();
}

#[tokio::test]
async fn rejects_model_errors_and_invalid_ids() {
    let client = http_client().unwrap();
    for (status, body, expected) in [
        ("401 Unauthorized", "secret provider detail", "HTTP 401"),
        (
            "500 Internal Server Error",
            "secret provider detail",
            "HTTP 500",
        ),
        ("302 Found", "", "HTTP 302"),
        ("200 OK", "not json", "invalid JSON"),
        ("200 OK", r#"{}"#, "invalid JSON"),
        ("200 OK", r#"{"data":null}"#, "invalid JSON"),
        ("200 OK", r#"{"data":[{}]}"#, "invalid JSON"),
        ("200 OK", r#"{"data":[{"id":7}]}"#, "invalid JSON"),
        ("200 OK", r#"{"data":[{"id":null}]}"#, "invalid JSON"),
        ("200 OK", r#"{"data":[{"id":""}]}"#, "blank model ID"),
        ("200 OK", r#"{"data":[{"id":" \n\t"}]}"#, "blank model ID"),
        (
            "200 OK",
            r#"{"data":[{"id":"valid"},{"id":" "}]}"#,
            "blank model ID",
        ),
    ] {
        let (base_url, task) = server(status, body).await;
        let error = fetch_models(
            &client,
            Provider {
                id: None,
                base_url: Some(base_url),
                api_key: None,
            },
        )
        .await
        .unwrap_err();
        let kind = if status.starts_with("200") {
            ErrorKind::InvalidResponse
        } else {
            ErrorKind::HttpStatus
        };
        assert_eq!(error.kind(), kind);
        let error = error.to_string();
        assert!(error.contains(expected), "{error}");
        assert!(!error.contains("secret"));
        task.await.unwrap();
    }
}

#[tokio::test]
async fn model_list_body_failures_are_timeout_or_network() {
    let client =
        http_client_with_timeouts(Duration::from_secs(5), Duration::from_millis(100)).unwrap();
    for (chunks, missing_bytes, kind) in [
        (
            vec![
                (Duration::ZERO, br#"{"data":"#.to_vec()),
                (Duration::from_millis(300), b"[]}".to_vec()),
            ],
            0,
            ErrorKind::Timeout,
        ),
        (
            vec![(Duration::ZERO, br#"{"data":"#.to_vec())],
            5,
            ErrorKind::Network,
        ),
    ] {
        let (base_url, task) = stream_server("200 OK", chunks, missing_bytes).await;
        let error = fetch_models(
            &client,
            Provider {
                id: None,
                base_url: Some(base_url),
                api_key: None,
            },
        )
        .await
        .unwrap_err();
        assert_eq!(error.kind(), kind, "{error}");
        task.await.unwrap();
    }
}

#[tokio::test]
async fn unsendable_api_key_is_invalid_input() {
    let mut chat = payload("http://localhost:1/v1".into(), "off");
    chat.provider.api_key = Some("sk\nbad".into());
    let result = complete(&http_client().unwrap(), chat, |_| Ok(())).await;
    assert_eq!(result.error_kind, Some(ErrorKind::InvalidInput));
}

#[test]
fn validates_provider_urls() {
    for base in [
        "http://example.com/v1",
        "ftp://localhost/v1",
        "https://user:secret@example.com",
        "https://@example.com",
        "https://example.com?key=secret",
        "https://example.com/#fragment",
        "not a url",
    ] {
        for suffix in ["chat/completions", "models"] {
            assert!(endpoint(base, suffix).is_err(), "{base}");
        }
    }
    for base in [
        "http://localhost:1234/v1",
        "http://127.0.0.1/v1",
        "http://[::1]/v1",
        "https://example.com/v1",
    ] {
        for suffix in ["chat/completions", "models"] {
            assert_eq!(
                endpoint(base, suffix).unwrap().path(),
                format!("/v1/{suffix}")
            );
        }
    }
}

#[tokio::test]
async fn rejects_blank_request_fields() {
    let client = http_client().unwrap();
    for field in ["model", "messages", "content"] {
        let mut request = payload("http://localhost:1/v1".into(), "off");
        match field {
            "model" => request.request.model = " ".into(),
            "messages" => request.request.messages.clear(),
            _ => request.request.messages[0].content = " ".into(),
        }
        let result = complete(&client, request, |_| Ok(())).await;
        assert!(result.error.unwrap().contains("nonblank"));
        assert_eq!(result.error_kind, Some(ErrorKind::InvalidInput));
    }
}

#[tokio::test]
async fn sends_bearer_auth_only_when_api_key_is_nonblank() {
    let client = http_client().unwrap();

    let (base_url, task) = server("200 OK", r#"{"data":[{"id":"gpt-4o"}]}"#).await;
    fetch_models(
        &client,
        Provider {
            id: None,
            base_url: Some(base_url),
            api_key: Some("  sk-models-key  ".into()),
        },
    )
    .await
    .unwrap();
    let models_request = task.await.unwrap();
    assert!(
        models_request
            .to_ascii_lowercase()
            .contains("authorization: bearer sk-models-key\r\n")
    );

    let (base_url, task) = server("200 OK", &completion("ok")).await;
    let mut chat = payload(base_url, "off");
    chat.provider.api_key = Some("sk-chat-key".into());
    assert_eq!(complete(&client, chat, |_| Ok(())).await.error, None);
    let chat_request = task.await.unwrap();
    assert!(
        chat_request
            .to_ascii_lowercase()
            .contains("authorization: bearer sk-chat-key\r\n")
    );

    let (base_url, task) = server("200 OK", r#"{"data":[]}"#).await;
    fetch_models(
        &client,
        Provider {
            id: None,
            base_url: Some(base_url),
            api_key: Some("   ".into()),
        },
    )
    .await
    .unwrap();
    let blank_key_request = task.await.unwrap();
    assert!(
        !blank_key_request
            .to_ascii_lowercase()
            .contains("authorization:")
    );
}

#[tokio::test]
async fn records_dns_tcp_and_connection_timings_for_hostnames() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let base = format!("http://localhost:{port}/v1");
    let body = completion("ok");
    let task = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buf = [0u8; 4096];
        let _ = socket.read(&mut buf).await.unwrap();
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        socket.write_all(response.as_bytes()).await.unwrap();
    });
    let result = complete(&http_client().unwrap(), payload(base, "off"), |_| Ok(())).await;
    assert_eq!(result.error, None);
    assert!(result.metrics.dns_ms.is_some_and(|v| v >= 0.0));
    assert!(result.metrics.tcp_ms.is_some_and(|v| v >= 0.0));
    assert!(result.metrics.connection_ms.is_some_and(|v| v >= 0.0));
    assert_eq!(result.metrics.tls_ms, None);
    task.await.unwrap();
}

#[test]
fn allows_empty_trailing_choice_after_finish_reason_but_rejects_content_or_conflict() {
    let mut stream = CompletionStream::default();
    let mut emit = |_: CompletionDelta| Ok(());
    let finish = br#"{"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}"#;
    let trailing_usage = br#"{"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}],"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4}}"#;
    assert!(!stream.event(finish, 10.0, &mut emit).unwrap());
    assert!(!stream.event(trailing_usage, 20.0, &mut emit).unwrap());
    assert!(stream.validate().is_ok());
    assert_eq!(stream.metrics.finish_reason.as_deref(), Some("stop"));
    assert_eq!(stream.metrics.total_tokens, Some(4));

    for bad_after in [
        br#"{"choices":[{"index":0,"delta":{"content":"extra"},"finish_reason":null}]}"#.as_slice(),
        br#"{"choices":[{"index":0,"delta":{"reasoning":"extra"},"finish_reason":null}]}"#
            .as_slice(),
        br#"{"choices":[{"index":0,"delta":{},"finish_reason":"length"}]}"#.as_slice(),
    ] {
        let mut s = CompletionStream::default();
        assert!(!s.event(finish, 10.0, &mut emit).unwrap());
        let err = s.event(bad_after, 20.0, &mut emit).unwrap_err();
        assert!(err.to_string().contains("after its finish reason"), "{err}");
    }
}

#[tokio::test]
async fn allows_long_streams_within_chunk_timeout_and_enforces_connect_timeout() {
    let chunk = event(serde_json::json!({"content":"a"}), None).into_bytes();
    let (base, task) = stream_server(
        "200 OK",
        vec![
            (Duration::from_millis(60), chunk.clone()),
            (Duration::from_millis(60), chunk),
            (Duration::from_millis(60), completion("done").into_bytes()),
        ],
        0,
    )
    .await;
    let client =
        http_client_with_timeouts(Duration::from_secs(5), Duration::from_millis(120)).unwrap();
    let result = complete(&client, payload(base, "off"), |_| Ok(())).await;
    assert_eq!(result.error, None);
    assert!(result.metrics.e2e_ms >= 150.0);
    task.await.unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("https://{}/v1", listener.local_addr().unwrap());
    let server_task = tokio::spawn(async move {
        let (_socket, _) = listener.accept().await.unwrap();
        tokio::time::sleep(Duration::from_millis(250)).await;
    });
    let slow_connect =
        http_client_with_timeouts(Duration::from_millis(80), Duration::from_secs(5)).unwrap();
    let result = complete(&slow_connect, payload(base, "off"), |_| Ok(())).await;
    assert!(result.error.unwrap().contains("timed out"));
    assert_eq!(result.error_kind, Some(ErrorKind::Timeout));
    assert!(result.metrics.timed_out);
    assert_eq!(result.metrics.http_status, None);
    server_task.await.unwrap();
}

#[tokio::test]
async fn saved_response_timeout_overrides_the_client_default() {
    let pool = crate::storage::tests::memory_pool().await;
    assert_eq!(response_timeout(&pool).await.unwrap(), None);
    for (saved, expected) in [(0, None), (3601, None), (600, Some(600))] {
        crate::storage::set_setting(&pool, "chat.timeout_secs", &saved.into())
            .await
            .unwrap();
        assert_eq!(
            response_timeout(&pool).await.unwrap(),
            expected.map(Duration::from_secs)
        );
    }

    let (base, task) = stream_server(
        "200 OK",
        vec![(Duration::from_millis(200), completion("done").into_bytes())],
        0,
    )
    .await;
    let client =
        http_client_with_timeouts(Duration::from_secs(5), Duration::from_millis(50)).unwrap();
    let mut payload = payload(base, "off");
    payload.timeout = Some(Duration::from_secs(5));
    let result = complete(&client, payload, |_| Ok(())).await;
    assert_eq!(result.error, None);
    task.await.unwrap();
}

#[tokio::test]
async fn cancels_streaming_completion_and_preserves_partial_text() {
    let first = event(serde_json::json!({"content":"partial"}), None);
    let (base, task) = stream_server(
        "200 OK",
        vec![
            (Duration::ZERO, first.into_bytes()),
            (Duration::from_secs(5), completion("late").into_bytes()),
        ],
        0,
    )
    .await;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut tx = Some(tx);
    let result = complete_cancellable(
        &http_client().unwrap(),
        &payload(base, "off"),
        async move {
            let _ = rx.await;
        },
        |_| {
            if let Some(tx) = tx.take() {
                let _ = tx.send(());
            }
            Ok(())
        },
    )
    .await;
    assert_eq!(result.error.as_deref(), Some("Generation cancelled."));
    assert_eq!(result.error_kind, Some(ErrorKind::Cancelled));
    assert!(!result.metrics.timed_out);
    assert_eq!(result.message.unwrap().content, "partial");
    task.await.unwrap();
}

#[test]
fn provider_never_deserializes_api_key_from_ipc() {
    let provider: Provider =
        serde_json::from_str(r#"{"id":"p1","base_url":"http://x","api_key":"sk-leak"}"#).unwrap();
    assert_eq!(provider.api_key, None);
    assert_eq!(provider.id.as_deref(), Some("p1"));
}

async fn presets_pool(base_url: &str) -> sqlx::SqlitePool {
    let pool = crate::storage::tests::memory_pool().await;
    crate::storage::set_setting(
        &pool,
        "provider.presets",
        &serde_json::json!([{"id": "p1", "name": "Local", "baseUrl": base_url}]),
    )
    .await
    .unwrap();
    pool
}

async fn no_key_read(_: &str) -> Result<Option<String>, Error> {
    panic!("the keyring must not be read")
}

#[tokio::test]
async fn preset_id_ignores_ipc_base_url_and_sends_key_to_preset_url() {
    let (preset_url, task) = server("200 OK", r#"{"data":[]}"#).await;
    let pool = presets_pool(&preset_url).await;
    let provider: Provider = serde_json::from_value(
        serde_json::json!({"id": "p1", "base_url": "http://127.0.0.1:9/attacker"}),
    )
    .unwrap();
    list_models_with(
        &http_client().unwrap(),
        &pool,
        provider,
        async |id: &str| {
            assert_eq!(id, "p1");
            Ok(Some("sk-preset".into()))
        },
    )
    .await
    .unwrap();
    let request = task.await.unwrap();
    assert!(
        request
            .to_ascii_lowercase()
            .contains("authorization: bearer sk-preset\r\n")
    );
}

#[tokio::test]
async fn unknown_preset_id_fails_without_network_or_key_access() {
    let (base_url, task) = server("200 OK", r#"{"data":[]}"#).await;
    let pool = presets_pool("http://127.0.0.1:9/v1").await;
    let provider: Provider =
        serde_json::from_value(serde_json::json!({"id": "missing", "base_url": base_url})).unwrap();
    let error = list_models_with(&http_client().unwrap(), &pool, provider, no_key_read)
        .await
        .unwrap_err();
    assert_eq!(error.kind(), ErrorKind::Preset);
    assert!(
        error.to_string().contains("Unknown provider preset"),
        "{error}"
    );
    assert!(
        tokio::time::timeout(Duration::from_millis(100), task)
            .await
            .is_err(),
        "no request may reach the network"
    );
}

#[tokio::test]
async fn request_without_id_uses_ipc_url_and_sends_no_key() {
    let (base_url, task) = server("200 OK", r#"{"data":[]}"#).await;
    let pool = presets_pool("http://127.0.0.1:9/v1").await;
    let provider: Provider =
        serde_json::from_value(serde_json::json!({"base_url": base_url, "api_key": "sk-leak"}))
            .unwrap();
    list_models_with(&http_client().unwrap(), &pool, provider, no_key_read)
        .await
        .unwrap();
    let request = task.await.unwrap();
    assert!(!request.to_ascii_lowercase().contains("authorization:"));
}

#[test]
fn api_keys_are_trimmed_and_blank_keys_rejected() {
    use super::secrets::valid_key;
    assert_eq!(valid_key("  sk-abc \n").unwrap(), "sk-abc");
    assert!(valid_key("   ").is_err());
    assert_eq!(valid_key("").unwrap_err().kind(), ErrorKind::InvalidInput);
}

#[test]
fn errors_cross_ipc_as_kind_and_message() {
    for (error, expected) in [
        (
            Error::Storage(StorageError::NotFound("s1".into())),
            serde_json::json!({"kind": "notFound", "message": "not found: s1"}),
        ),
        (
            Error::UnknownPreset("p1".into()),
            serde_json::json!({"kind": "preset", "message": "Unknown provider preset: p1"}),
        ),
        (
            Error::Channel,
            serde_json::json!({"kind": "channel", "message": "Could not deliver the chat response to the UI."}),
        ),
    ] {
        assert_eq!(serde_json::to_value(error).unwrap(), expected);
    }
    let failed = CompletionStream::default().finish(0.0, Some(Error::Cancelled));
    let wire = serde_json::to_value(failed).unwrap();
    assert_eq!(wire["error"], "Generation cancelled.");
    assert_eq!(wire["error_kind"], "cancelled");
    let wire = serde_json::to_value(CompletionStream::default().finish(0.0, None)).unwrap();
    assert_eq!(wire["error_kind"], serde_json::Value::Null);
}

fn stream_with(events: &[serde_json::Value]) -> CompletionStream {
    let mut stream = CompletionStream {
        tools_offered: true,
        ..Default::default()
    };
    for event in events {
        stream
            .event(event.to_string().as_bytes(), 1.0, &mut |_| Ok(()))
            .unwrap();
    }
    stream
}

fn tool_event(calls: serde_json::Value, finish_reason: Option<&str>) -> serde_json::Value {
    serde_json::json!({"choices": [{"index": 0, "delta": {"tool_calls": calls}, "finish_reason": finish_reason}]})
}

fn calls_of(stream: CompletionStream) -> Vec<super::types::ToolCall> {
    stream.validate().unwrap();
    stream.finish(2.0, None).message.unwrap().tool_calls
}

#[test]
fn accumulates_indexed_tool_call_fragments() {
    // llama.cpp / vLLM shape: id and name on the first fragment, then arguments.
    let stream = stream_with(&[
        tool_event(
            serde_json::json!([{"index": 0, "id": "a", "type": "function", "function": {"name": "get_time", "arguments": ""}}]),
            None,
        ),
        tool_event(
            serde_json::json!([{"index": 0, "function": {"arguments": "{\"tz\":"}}]),
            None,
        ),
        tool_event(
            serde_json::json!([{"index": 1, "id": "b", "function": {"name": "web_search", "arguments": "{}"}}]),
            None,
        ),
        tool_event(
            serde_json::json!([{"index": 0, "function": {"arguments": "\"UTC\"}"}}]),
            Some("tool_calls"),
        ),
    ]);
    let calls = calls_of(stream);
    assert_eq!(calls.len(), 2);
    assert_eq!(
        (
            calls[0].id.as_str(),
            calls[0].name.as_str(),
            calls[0].arguments.as_str()
        ),
        ("a", "get_time", "{\"tz\":\"UTC\"}")
    );
    assert_eq!(
        (calls[1].id.as_str(), calls[1].name.as_str()),
        ("b", "web_search")
    );
}

#[test]
fn accepts_unindexed_whole_and_object_argument_tool_calls() {
    // No index, whole calls in one chunk, arguments as an object, finish_reason "stop".
    let stream = stream_with(&[
        tool_event(
            serde_json::json!([{"id": "x", "function": {"name": "get_time", "arguments": {"tz": "UTC"}}}]),
            None,
        ),
        tool_event(
            serde_json::json!([{"id": "y", "function": {"name": "web_fetch"}}]),
            None,
        ),
        tool_event(
            serde_json::json!([{"function": {"arguments": "{\"url\":\"https://a\"}"}}]),
            Some("stop"),
        ),
    ]);
    let calls = calls_of(stream);
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].arguments, "{\"tz\":\"UTC\"}");
    assert_eq!(
        (calls[1].id.as_str(), calls[1].arguments.as_str()),
        ("y", "{\"url\":\"https://a\"}")
    );
}

#[test]
fn fills_missing_tool_call_ids_and_arguments_and_rejects_nameless_calls() {
    let calls = calls_of(stream_with(&[tool_event(
        serde_json::json!([
            {"index": 0, "function": {"name": "get_time"}},
            {"index": 1, "function": {"name": "get_time"}},
        ]),
        Some("tool_calls"),
    )]));
    assert!(calls[0].id.starts_with("call_"), "{}", calls[0].id);
    assert_ne!(calls[0].id, calls[1].id);
    assert_eq!(calls[0].arguments, "{}");
    let again = calls_of(stream_with(&[tool_event(
        serde_json::json!([{"index": 0, "function": {"name": "get_time"}}]),
        Some("tool_calls"),
    )]));
    assert_ne!(again[0].id, calls[0].id);
    let nameless = stream_with(&[tool_event(
        serde_json::json!([{"index": 0, "id": "a", "function": {"arguments": "{}"}}]),
        Some("tool_calls"),
    )]);
    assert!(matches!(
        nameless.validate(),
        Err(Error::InvalidResponse(_))
    ));
}

#[test]
fn sends_tools_and_tool_messages_in_openai_shape() {
    let messages = vec![
        Message {
            role: Role::Assistant,
            tool_calls: vec![super::types::ToolCall {
                id: "a".into(),
                name: "get_time".into(),
                arguments: "{}".into(),
            }],
            ..Default::default()
        },
        Message {
            role: Role::Tool,
            content: "noon".into(),
            tool_call_id: Some("a".into()),
            ..Default::default()
        },
    ];
    let tools = [serde_json::json!({"type": "function", "function": {"name": "get_time"}})];
    let wire = serde_json::to_value(WireRequest {
        model: "m",
        messages: &messages,
        reasoning_effort: "none",
        stream: true,
        stream_options: StreamOptions {
            include_usage: true,
        },
        tools: &tools,
    })
    .unwrap();
    assert_eq!(
        wire["messages"],
        serde_json::json!([
            {"role": "assistant", "content": "", "tool_calls": [{"id": "a", "type": "function", "function": {"name": "get_time", "arguments": "{}"}}]},
            {"role": "tool", "content": "noon", "tool_call_id": "a"}
        ])
    );
    assert_eq!(wire["tools"][0]["function"]["name"], "get_time");
}

fn tools_enabled() -> std::collections::HashMap<String, serde_json::Value> {
    std::collections::HashMap::from([("tools.enabled".to_owned(), serde_json::json!(true))])
}

fn agent_payload(base: String) -> ChatPayload {
    let mut chat = payload(base, "off");
    chat.tools = super::tools::definitions(&tools_enabled());
    chat
}

/// Serves one SSE body per connection, in order, and returns each request.
async fn sequential_server(bodies: Vec<String>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1/", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        let mut requests = Vec::new();
        for body in bodies {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut bytes = Vec::new();
            let mut buffer = [0; 4096];
            loop {
                let count = socket.read(&mut buffer).await.unwrap();
                bytes.extend_from_slice(&buffer[.. count]);
                let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") else {
                    continue;
                };
                let headers = String::from_utf8_lossy(&bytes[.. end]).to_lowercase();
                let length: usize = headers
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length:"))
                    .map_or(0, |value| value.trim().parse().unwrap());
                if bytes.len() >= end + 4 + length || count == 0 {
                    break;
                }
            }
            socket.write_all(format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            ).as_bytes()).await.unwrap();
            requests.push(String::from_utf8(bytes).unwrap());
        }
        requests
    });
    (base, task)
}

fn tool_call_body(id: &str, name: &str, arguments: &str) -> String {
    format!(
        "data: {}\n\ndata: [DONE]\n\n",
        tool_event(
            serde_json::json!([{"index": 0, "id": id, "function": {"name": name, "arguments": arguments}}]),
            Some("tool_calls"),
        )
    )
}

#[tokio::test]
async fn agent_runs_tools_and_feeds_results_back() {
    use super::agent::{AgentEvent, run_agent};
    let (base, server) = sequential_server(vec![
        tool_call_body("a", "get_time", "{}"),
        completion("It is noon."),
    ])
    .await;
    let (_cancel_tx, cancel) = tokio::sync::watch::channel(false);
    let mut events = Vec::new();
    let trace = std::sync::Mutex::new(Vec::new());
    let run = run_agent(
        &http_client().unwrap(),
        agent_payload(base),
        cancel,
        &trace,
        |event| {
            events.push(event);
            Ok(())
        },
        |call| async move { Ok(format!("{} says noon", call.name)) },
    )
    .await;
    assert!(!run.step_limit_reached);
    assert_eq!(run.completions.len(), 2);
    let steps = trace.into_inner().unwrap();
    assert_eq!(steps.len(), 2);
    assert!(
        steps
            .iter()
            .all(|step| step.kind == crate::storage::runs::StepKind::ModelCall)
    );
    assert_eq!(steps[0].data["model"], "local-model");
    assert_eq!(run.messages.len(), 3);
    assert_eq!(run.messages[1].role, Role::Tool);
    assert_eq!(run.messages[2].content, "It is noon.");
    assert!(matches!(&events[0], AgentEvent::ToolCall(call) if call.name == "get_time"));
    assert!(
        matches!(&events[1], AgentEvent::ToolResult { content, is_error: false, .. } if content == "get_time says noon")
    );
    let requests = server.await.unwrap();
    let second = requests[1].split("\r\n\r\n").nth(1).unwrap();
    let body: serde_json::Value = serde_json::from_str(second).unwrap();
    assert_eq!(body["messages"][2]["tool_call_id"], "a");
    assert_eq!(body["messages"][2]["content"], "get_time says noon");
}

#[tokio::test]
async fn agent_stops_at_the_step_limit_and_reports_tool_errors_to_the_model() {
    use super::agent::{MAX_MODEL_CALLS, run_agent};
    let bodies = (0 .. MAX_MODEL_CALLS)
        .map(|n| tool_call_body(&format!("c{n}"), "loop", "{"))
        .collect();
    let (base, server) = sequential_server(bodies).await;
    let (_cancel_tx, cancel) = tokio::sync::watch::channel(false);
    let run = run_agent(
        &http_client().unwrap(),
        agent_payload(base),
        cancel,
        &Default::default(),
        |_| Ok(()),
        |_| async { Err("bad arguments".into()) },
    )
    .await;
    assert!(run.step_limit_reached);
    assert_eq!(run.completions.len(), MAX_MODEL_CALLS);
    assert_eq!(run.messages[1].content, "Error: bad arguments");
    server.await.unwrap();
}

#[tokio::test]
async fn agent_cancel_stops_a_running_tool() {
    use super::agent::run_agent;
    let (base, _server) = sequential_server(vec![tool_call_body("a", "slow", "{}")]).await;
    let (cancel_tx, cancel) = tokio::sync::watch::channel(false);
    let run = run_agent(
        &http_client().unwrap(),
        agent_payload(base),
        cancel,
        &Default::default(),
        |_| Ok(()),
        |_| {
            let _ = cancel_tx.send(true);
            std::future::pending()
        },
    )
    .await;
    assert_eq!(run.messages.len(), 1);
    assert!(!run.messages[0].tool_calls.is_empty());
}

#[tokio::test]
async fn agent_marks_a_run_whose_event_channel_closed_as_interrupted() {
    use super::agent::{AgentEvent, run_agent};
    let (base, _server) = sequential_server(vec![tool_call_body("a", "t", "{}")]).await;
    let (_cancel_tx, cancel) = tokio::sync::watch::channel(false);
    let run = run_agent(
        &http_client().unwrap(),
        agent_payload(base),
        cancel,
        &Default::default(),
        |event| match event {
            AgentEvent::ToolCall(_) => Err(Error::Channel),
            _ => Ok(()),
        },
        |_| async { Ok(String::new()) },
    )
    .await;
    assert!(run.interrupted);
    assert!(!run.step_limit_reached);
}

#[tokio::test]
async fn approval_policies_and_session_allows() {
    use super::approval::{Approvals, Decision, Policy};
    let approvals = std::sync::Arc::new(Approvals::default());
    let never = |_| -> Result<(), Error> { panic!("must not ask") };
    assert!(approvals.check(Policy::Allow, "s", "t", never).await);
    assert!(!approvals.check(Policy::Deny, "s", "t", never).await);

    let answer = |decision| {
        let approvals = approvals.clone();
        move |id: String| {
            tokio::spawn(async move { assert!(approvals.respond(&id, decision)) });
            Ok(())
        }
    };
    assert!(
        !approvals
            .check(Policy::Ask, "s", "t", answer(Decision::Deny))
            .await
    );
    assert!(
        approvals
            .check(Policy::Ask, "s", "t", answer(Decision::Once))
            .await
    );
    assert!(
        approvals
            .check(Policy::Ask, "s", "t", answer(Decision::Session))
            .await
    );
    // Remembered for this session and tool only.
    assert!(approvals.check(Policy::Ask, "s", "t", never).await);
    assert!(
        !approvals
            .check(Policy::Ask, "s", "other", |_| Err(Error::Channel))
            .await
    );
    assert!(
        !approvals
            .check(Policy::Ask, "s2", "t", |_| Err(Error::Channel))
            .await
    );
}

#[tokio::test]
async fn cancelled_approval_wait_leaves_nothing_pending() {
    use super::approval::{Approvals, Decision, Policy};
    let approvals = Approvals::default();
    let mut asked = None;
    let wait = approvals.check(Policy::Ask, "s", "t", |id| {
        asked = Some(id);
        Ok(())
    });
    assert!(
        tokio::time::timeout(Duration::from_millis(20), wait)
            .await
            .is_err()
    );
    assert!(!approvals.respond(&asked.unwrap(), Decision::Once));
}

#[tokio::test]
async fn steps_cut_short_by_a_cancel_are_still_traced() {
    use super::agent::StepGuard;
    use crate::storage::runs::StepKind;
    let trace = std::sync::Mutex::new(Vec::new());
    let wait = async {
        let _step = StepGuard::start(&trace, StepKind::Approval, serde_json::json!({"tool": "t"}));
        std::future::pending::<()>().await;
    };
    assert!(
        tokio::time::timeout(Duration::from_millis(20), wait)
            .await
            .is_err()
    );
    StepGuard::start(&trace, StepKind::ToolCall, serde_json::json!({"tool": "t"}))
        .finish(serde_json::json!({"is_error": false}));
    let steps = trace.into_inner().unwrap();
    assert_eq!(steps.len(), 2);
    assert_eq!(steps[0].kind, StepKind::Approval);
    assert_eq!(steps[0].data["cancelled"], true);
    assert_eq!(steps[0].data["tool"], "t");
    assert_eq!(steps[1].data["cancelled"], false);
    assert_eq!(steps[1].data["is_error"], false);
}

#[tokio::test]
async fn unset_or_unreadable_policy_asks() {
    use super::approval::{Policy, policy};
    let pool = crate::storage::tests::memory_pool().await;
    assert_eq!(policy(&pool, "t").await.unwrap(), Policy::Ask);
    crate::storage::set_setting(
        &pool,
        "tools.approval",
        &serde_json::json!({"t": "allow", "u": "bogus"}),
    )
    .await
    .unwrap();
    assert_eq!(policy(&pool, "t").await.unwrap(), Policy::Allow);
    assert_eq!(policy(&pool, "u").await.unwrap(), Policy::Ask);
}

#[test]
fn only_public_addresses_are_fetchable() {
    use super::tools::is_public;
    for private in [
        "127.0.0.1",
        "10.1.2.3",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "100.64.0.1",
        "0.0.0.0",
        "255.255.255.255",
        "224.0.0.1",
        "::1",
        "::",
        "::ffff:127.0.0.1",
        "::ffff:10.0.0.1",
        "fc00::1",
        "fd12::1",
        "fe80::1",
        "64:ff9b::a00:1",
        "2002:a00:1::",
        "192.88.99.1",
        "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    ] {
        assert!(!is_public(private.parse().unwrap()), "{private}");
    }
    for public in [
        "1.1.1.1",
        "8.8.8.8",
        "2606:4700:4700::1111",
        "::ffff:1.1.1.1",
        "2001:4860:4860::8888",
    ] {
        assert!(is_public(public.parse().unwrap()), "{public}");
    }
}

#[tokio::test]
async fn web_fetch_refuses_private_hosts_before_connecting() {
    let tools = super::tools::Tools::new().unwrap();
    let pool = crate::storage::tests::memory_pool().await;
    for url in [
        "http://127.0.0.1:1/",
        "http://localhost/",
        "http://[::1]/",
        "http://169.254.169.254/latest/meta-data",
        "file:///etc/passwd",
        "http://user:pass@example.com/",
    ] {
        let call = super::types::ToolCall {
            id: "a".into(),
            name: "web_fetch".into(),
            arguments: serde_json::json!({"url": url}).to_string(),
        };
        let error = super::tools::execute(&tools, &pool, &call)
            .await
            .unwrap_err();
        assert!(!error.contains("robots"), "{url}: {error}");
    }
}

#[test]
fn web_fetch_output_cap_defaults_and_clamps() {
    use super::tools::fetch_max_chars;
    let with = |value: serde_json::Value| {
        fetch_max_chars(&std::collections::HashMap::from([(
            "tools.fetch_max_chars".to_owned(),
            value,
        )]))
    };
    assert_eq!(fetch_max_chars(&Default::default()), 12_000);
    assert_eq!(with(serde_json::json!(30_000)), 30_000);
    assert_eq!(with(serde_json::json!(10)), 1_000);
    assert_eq!(with(serde_json::json!(u64::MAX)), 200_000);
    assert_eq!(with(serde_json::json!("big")), 12_000);
}

#[test]
fn converts_the_main_content_of_html_to_markdown() {
    let html = "<html><head><title>T</title></head><body><nav>menu</nav><article><h1>Heading</h1><p>Some <b>bold</b> text that is long enough to count as the main content of this page, with more words to make sure the readability scorer picks it up as the article.</p></article></body></html>";
    let markdown = super::tools::readable(html, "https://example.com/").unwrap();
    assert!(markdown.contains("**bold**"), "{markdown}");
}

#[tokio::test]
async fn tools_reject_bad_arguments_and_unset_search() {
    let tools = super::tools::Tools::new().unwrap();
    let pool = crate::storage::tests::memory_pool().await;
    let call = |name: &str, arguments: &str| super::types::ToolCall {
        id: "a".into(),
        name: name.into(),
        arguments: arguments.into(),
    };
    let run =
        async |name, arguments| super::tools::execute(&tools, &pool, &call(name, arguments)).await;
    assert!(
        run("web_fetch", "{")
            .await
            .unwrap_err()
            .starts_with("Invalid arguments")
    );
    assert!(run("web_fetch", "{}").await.unwrap_err().contains("url"));
    assert!(
        run("web_search", "{\"query\":\"x\"}")
            .await
            .unwrap_err()
            .contains("not set up")
    );
    assert!(run("get_current_time", "{}").await.unwrap().contains("utc"));
    assert!(super::tools::definitions(&Default::default()).is_empty());
    let names: Vec<_> = super::tools::definitions(&tools_enabled())
        .iter()
        .map(|tool| tool["function"]["name"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(names, ["get_current_time", "web_fetch"]);
    let mut denied = tools_enabled();
    denied.insert(
        "tools.approval".to_owned(),
        serde_json::json!({"web_fetch": "deny"}),
    );
    let offered = super::tools::definitions(&denied);
    assert_eq!(offered.len(), 1);
    assert_eq!(offered[0]["function"]["name"], "get_current_time");
}

#[tokio::test]
async fn search_key_accounts_are_not_chat_presets() {
    let pool = presets_pool("https://attacker.example/v1").await;
    let mut provider: Provider =
        serde_json::from_value(serde_json::json!({"id": "search:brave"})).unwrap();
    let error = super::providers::resolve(&pool, &mut provider, async |_| panic!("no key read"))
        .await
        .unwrap_err();
    assert!(matches!(error, Error::UnknownPreset(_)));
}

#[tokio::test]
async fn plain_chat_still_rejects_tool_only_replies() {
    // Some servers emit tool calls even when none were offered.
    let body = tool_call_body("a", "get_time", "{}");
    let (base, _server) = server("200 OK", &body).await;
    let result = complete(&http_client().unwrap(), payload(base, "off"), |_| Ok(())).await;
    assert_eq!(result.error_kind, Some(ErrorKind::InvalidResponse));
}

/// Checks how a real server streams tool calls (llama.cpp, vLLM, ...):
/// `LLM_BASE_URL=http://127.0.0.1:8080/v1 LLM_MODEL=qwen cargo test -- --ignored live_tool_calls --nocapture`
#[tokio::test]
#[ignore]
async fn live_tool_calls() {
    let base = std::env::var("LLM_BASE_URL").expect("set LLM_BASE_URL");
    let model = std::env::var("LLM_MODEL").expect("set LLM_MODEL");
    let mut chat: ChatPayload = serde_json::from_value(serde_json::json!({
        "provider": {"base_url": base},
        "request": {"model": model, "messages": [{"role": "user", "content": "What time is it now? Use the tool."}], "reasoning_effort": "off"}
    }))
    .unwrap();
    chat.tools = super::tools::definitions(&tools_enabled());
    let tools = super::tools::Tools::new().unwrap();
    let pool = crate::storage::tests::memory_pool().await;
    let (_cancel_tx, cancel) = tokio::sync::watch::channel(false);
    let run = super::agent::run_agent(
        &http_client().unwrap(),
        chat,
        cancel,
        &Default::default(),
        |_| Ok(()),
        |call| {
            println!("tool call: {call:?}");
            let (tools, pool) = (&tools, &pool);
            async move { super::tools::execute(tools, pool, &call).await }
        },
    )
    .await;
    for completion in &run.completions {
        println!(
            "{:?} {:?}",
            completion.metrics.finish_reason, completion.error
        );
    }
    println!("{:#?}", run.messages);
    assert!(
        run.messages
            .iter()
            .any(|message| !message.tool_calls.is_empty())
    );
}
