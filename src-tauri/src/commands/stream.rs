use std::borrow::Cow;

use serde::Deserialize;

use super::{
    metrics::{ChunkIntervals, CompletionMetrics, MeasuredCompletion},
    types::{CompletionDelta, Message, Role, ToolCall},
};
use crate::error::{Error, ErrorKind};

const MAX_CAUSE_CHARS: usize = 4000;

#[derive(Deserialize)]
struct StreamEvent<'a> {
    #[serde(borrow)]
    choices: Option<ChoiceList<'a>>,
    usage: Option<Usage>,
    timings: Option<ServerTimings>,
    error: Option<serde::de::IgnoredAny>,
}

struct ChoiceList<'a>(Option<StreamChoice<'a>>);

impl<'de: 'a, 'a> Deserialize<'de> for ChoiceList<'a> {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ChoicesVisitor<'a>(std::marker::PhantomData<&'a ()>);
        impl<'de: 'a, 'a> serde::de::Visitor<'de> for ChoicesVisitor<'a> {
            type Value = ChoiceList<'a>;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("at most one completion choice")
            }

            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut sequence: A,
            ) -> Result<Self::Value, A::Error> {
                let choice = sequence.next_element()?;
                if sequence.next_element::<serde::de::IgnoredAny>()?.is_some() {
                    return Err(serde::de::Error::custom("multiple completion choices"));
                }
                Ok(ChoiceList(choice))
            }
        }
        deserializer.deserialize_seq(ChoicesVisitor(std::marker::PhantomData))
    }
}

#[derive(Deserialize)]
#[serde(transparent)]
struct StreamText<'a>(#[serde(borrow)] Cow<'a, str>);

impl std::ops::Deref for StreamText<'_> {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

#[derive(Deserialize)]
struct StreamChoice<'a> {
    index: u64,
    #[serde(borrow)]
    delta: Delta<'a>,
    #[serde(borrow)]
    finish_reason: Option<StreamText<'a>>,
}

#[derive(Default, Deserialize)]
struct Delta<'a> {
    #[serde(borrow)]
    role: Option<StreamText<'a>>,
    #[serde(borrow)]
    content: Option<StreamText<'a>>,
    #[serde(borrow)]
    reasoning_content: Option<StreamText<'a>>,
    #[serde(borrow)]
    reasoning: Option<StreamText<'a>>,
    #[serde(borrow)]
    refusal: Option<StreamText<'a>>,
    #[serde(borrow)]
    tool_calls: Option<Vec<ToolCallDelta<'a>>>,
}

/// One fragment of a streamed tool call. Servers differ: llama.cpp and vLLM send
/// `index` with `id` and `name` on the first fragment only, some omit `index`,
/// some send the whole call at once, and some send `arguments` as an object.
#[derive(Deserialize)]
struct ToolCallDelta<'a> {
    index: Option<u64>,
    #[serde(borrow)]
    id: Option<StreamText<'a>>,
    #[serde(borrow)]
    function: Option<FunctionDelta<'a>>,
}

#[derive(Deserialize)]
struct FunctionDelta<'a> {
    #[serde(borrow)]
    name: Option<StreamText<'a>>,
    arguments: Option<serde_json::Value>,
}

#[derive(Default)]
pub(super) struct PendingToolCall {
    index: Option<u64>,
    id: String,
    name: String,
    arguments: String,
}

#[derive(Deserialize)]
struct Usage {
    prompt_tokens: Option<u64>,
    completion_tokens: Option<u64>,
    total_tokens: Option<u64>,
    prompt_tokens_details: Option<PromptDetails>,
    completion_tokens_details: Option<CompletionDetails>,
}

#[derive(Deserialize)]
struct PromptDetails {
    cached_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct CompletionDetails {
    reasoning_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct ServerTimings {
    prompt_ms: Option<f64>,
    predicted_ms: Option<f64>,
}

#[derive(Default)]
pub(super) struct CompletionStream {
    pub(super) text: String,
    pub(super) reasoning: String,
    pub(super) metrics: CompletionMetrics,
    pub(super) intervals: ChunkIntervals,
    pub(super) tool_calls: Vec<PendingToolCall>,
    /// Tools were offered, so a reply of tool calls alone is complete. Without
    /// tools it stays an error: some servers emit calls anyway.
    pub(super) tools_offered: bool,
    /// The provider's text or the underlying cause of a failure, for `error_detail`.
    pub(super) cause: String,
}

impl CompletionStream {
    pub(super) fn note(&mut self, text: &str) {
        if !text.trim().is_empty() {
            if !self.cause.is_empty() {
                self.cause.push('\n');
            }
            self.cause.push_str(text.trim());
        }
    }

    /// Removes the API key a provider may echo back, then bounds the length.
    pub(super) fn redact_cause(&mut self, api_key: Option<&str>) {
        if let Some(key) = api_key.map(str::trim).filter(|key| !key.is_empty()) {
            self.cause = self.cause.replace(key, "[redacted]");
        }
        if let Some((end, _)) = self.cause.char_indices().nth(MAX_CAUSE_CHARS) {
            self.cause.truncate(end);
            self.cause.push('…');
        }
    }

    pub(super) fn event(
        &mut self,
        data: &[u8],
        elapsed_ms: f64,
        on_event: &mut impl FnMut(CompletionDelta) -> Result<(), Error>,
    ) -> Result<bool, Error> {
        let result = self.parse(data, elapsed_ms, on_event);
        if result
            .as_ref()
            .is_err_and(|error| !matches!(error, Error::Channel))
        {
            self.note(&format!("Event: {}", String::from_utf8_lossy(data)));
        }
        result
    }

    fn parse(
        &mut self,
        data: &[u8],
        elapsed_ms: f64,
        on_event: &mut impl FnMut(CompletionDelta) -> Result<(), Error>,
    ) -> Result<bool, Error> {
        if data == b"[DONE]" {
            return Ok(true);
        }
        let event: StreamEvent<'_> = serde_json::from_slice(data).map_err(|cause| {
            self.note(&cause.to_string());
            Error::InvalidResponse("Chat provider returned an invalid JSON stream event.")
        })?;
        if event.error.is_some() {
            return Err(Error::ProviderReported(
                "Chat provider returned a stream error.",
            ));
        }
        let choice = event.choices.and_then(|choices| choices.0);
        if choice.is_none() && event.usage.is_none() && event.timings.is_none() {
            return Err(Error::InvalidResponse("Chat provider returned no choices."));
        }
        if let Some(usage) = event.usage {
            if usage.prompt_tokens.is_some() {
                self.metrics.input_tokens = usage.prompt_tokens;
            }
            if usage.completion_tokens.is_some() {
                self.metrics.output_tokens = usage.completion_tokens;
            }
            if usage.total_tokens.is_some() {
                self.metrics.total_tokens = usage.total_tokens;
            }
            if let Some(details) = usage.prompt_tokens_details
                && details.cached_tokens.is_some()
            {
                self.metrics.cached_tokens = details.cached_tokens;
            }
            if let Some(details) = usage.completion_tokens_details
                && details.reasoning_tokens.is_some()
            {
                self.metrics.reasoning_tokens = details.reasoning_tokens;
            }
        }
        if let Some(timings) = event.timings {
            // Provider-reported llama.cpp timings, not client-side phase measurements.
            if let Some(value) = timings
                .prompt_ms
                .filter(|value| value.is_finite() && *value >= 0.0)
            {
                self.metrics.prefill_ms = Some(value);
            }
            if let Some(value) = timings
                .predicted_ms
                .filter(|value| value.is_finite() && *value >= 0.0)
            {
                self.metrics.server_decode_ms = Some(value);
            }
        }
        if let Some(mut choice) = choice {
            for delta in choice.delta.tool_calls.take().unwrap_or_default() {
                self.metrics.ttft_ms.get_or_insert(elapsed_ms);
                self.add_tool_delta(delta);
            }
            if choice.index != 0 {
                return Err(Error::InvalidResponse(
                    "Chat provider returned an unexpected choice index.",
                ));
            }
            if choice
                .delta
                .role
                .as_deref()
                .is_some_and(|role| role != "assistant")
            {
                return Err(Error::InvalidResponse(
                    "Chat provider did not return an assistant message.",
                ));
            }
            if choice
                .delta
                .refusal
                .as_deref()
                .is_some_and(|text| !text.trim().is_empty())
            {
                return Err(Error::ProviderReported(
                    "Chat provider refused the request.",
                ));
            }
            let content = choice.delta.content.as_deref().unwrap_or("");
            let reasoning = choice
                .delta
                .reasoning_content
                .as_deref()
                .filter(|text| !text.is_empty())
                .or(choice.delta.reasoning.as_deref())
                .unwrap_or("");
            if self.metrics.finish_reason.is_some()
                && (!content.is_empty() || !reasoning.is_empty())
            {
                return Err(Error::InvalidResponse(
                    "Chat provider returned a choice after its finish reason.",
                ));
            }
            if !content.is_empty() || !reasoning.is_empty() {
                self.metrics.ttft_ms.get_or_insert(elapsed_ms);
                self.intervals.record(elapsed_ms);
                self.text.push_str(content);
                self.reasoning.push_str(reasoning);
                if !reasoning.is_empty() {
                    *self.metrics.reasoning_chunks.get_or_insert(0) += 1;
                }
                on_event(CompletionDelta {
                    content: content.into(),
                    reasoning: reasoning.into(),
                })?;
            }
            if let Some(reason) = choice.finish_reason {
                if reason.trim().is_empty() {
                    return Err(Error::InvalidResponse(
                        "Chat provider returned an empty finish reason.",
                    ));
                }
                if &*reason == "error" {
                    return Err(Error::ProviderReported(
                        "Chat provider returned an error finish reason.",
                    ));
                }
                if self
                    .metrics
                    .finish_reason
                    .as_deref()
                    .is_some_and(|prev| prev != &*reason)
                {
                    return Err(Error::InvalidResponse(
                        "Chat provider returned a choice after its finish reason.",
                    ));
                }
                if self.metrics.finish_reason.is_none() {
                    self.metrics.finish_reason = Some(reason.0.into_owned());
                }
            }
        }
        Ok(false)
    }

    fn add_tool_delta(&mut self, delta: ToolCallDelta<'_>) {
        let id = delta.id.as_deref().filter(|id| !id.is_empty());
        let position = match delta.index {
            Some(index) => self
                .tool_calls
                .iter()
                .position(|call| call.index == Some(index)),
            // Without an index, a new id starts a call; anything else continues the last.
            None => match (id, self.tool_calls.last()) {
                (_, None) => None,
                (Some(id), Some(last)) if !last.id.is_empty() && last.id != id => None,
                _ => Some(self.tool_calls.len() - 1),
            },
        };
        let call = match position {
            Some(position) => &mut self.tool_calls[position],
            None => {
                self.tool_calls.push(PendingToolCall {
                    index: delta.index,
                    ..Default::default()
                });
                self.tool_calls.last_mut().expect("just pushed")
            }
        };
        if let Some(id) = id
            && call.id.is_empty()
        {
            call.id = id.into();
        }
        let Some(function) = delta.function else {
            return;
        };
        if let Some(name) = function.name.as_deref().filter(|name| !name.is_empty())
            && call.name.is_empty()
        {
            call.name = name.into();
        }
        match function.arguments {
            None | Some(serde_json::Value::Null) => {}
            Some(serde_json::Value::String(text)) => call.arguments.push_str(&text),
            Some(object) => call.arguments = object.to_string(),
        }
    }

    pub(super) fn validate(&self) -> Result<(), Error> {
        if self.metrics.finish_reason.is_none() {
            return Err(Error::InvalidResponse(
                "Chat provider returned a truncated completion (missing finish_reason).",
            ));
        }
        if self.tool_calls.iter().any(|call| call.name.is_empty()) {
            return Err(Error::InvalidResponse(
                "Chat provider returned a tool call without a name.",
            ));
        }
        if self.text.trim().is_empty() && (self.tool_calls.is_empty() || !self.tools_offered) {
            return Err(Error::InvalidResponse(
                "Chat provider returned no assistant text (empty or tool-only response).",
            ));
        }
        Ok(())
    }

    pub(super) fn finish(mut self, elapsed_ms: f64, error: Option<Error>) -> MeasuredCompletion {
        self.metrics.e2e_ms = elapsed_ms;
        self.metrics.decode_ms = self
            .metrics
            .ttft_ms
            .map(|first| (elapsed_ms - first).max(0.0));
        if let (Some(tokens), Some(decode_ms)) =
            (self.metrics.output_tokens, self.metrics.decode_ms)
        {
            if tokens > 0 && decode_ms > 0.0 {
                self.metrics.output_tps = Some(tokens as f64 * 1000.0 / decode_ms);
            }
            if tokens > 1 {
                // Derived time per output token; SSE deltas do not expose exact token ITL.
                self.metrics.tpot_ms = Some(decode_ms / (tokens - 1) as f64);
            }
        }
        if self.intervals.count > 0 {
            self.metrics.chunk_interval_mean_ms = Some(self.intervals.mean);
            self.metrics.chunk_interval_max_ms = Some(self.intervals.max);
            self.metrics.chunk_interval_stddev_ms = Some(
                (self.intervals.m2 / self.intervals.count as f64)
                    .max(0.0)
                    .sqrt(),
            );
        }
        let error_detail = error
            .as_ref()
            .filter(|error| error.kind() != ErrorKind::Cancelled)
            .map(|_| self.detail())
            .filter(|detail| !detail.is_empty());
        MeasuredCompletion {
            error_detail,
            message: (!self.text.is_empty()
                || !self.reasoning.is_empty()
                || !self.tool_calls.is_empty())
            .then(|| Message {
                role: Role::Assistant,
                content: self.text,
                reasoning: self.reasoning,
                tool_calls: self
                    .tool_calls
                    .into_iter()
                    .map(|call| ToolCall {
                        // Unique across the whole history: servers match results by id.
                        id: if call.id.is_empty() {
                            format!("call_{}", uuid::Uuid::now_v7().simple())
                        } else {
                            call.id
                        },
                        name: call.name,
                        arguments: if call.arguments.trim().is_empty() {
                            "{}".into()
                        } else {
                            call.arguments
                        },
                    })
                    .collect(),
                tool_call_id: None,
            }),
            error_kind: error.as_ref().map(Error::kind),
            error: error.map(|error| error.to_string()),
            metrics: self.metrics,
        }
    }

    fn detail(&self) -> String {
        let metrics = &self.metrics;
        let mut lines = Vec::new();
        if let Some(status) = metrics.http_status {
            lines.push(format!("HTTP status: {status}"));
            if (200 .. 300).contains(&status) {
                let count = |value: Option<u64>| value.map_or("unknown".into(), |n| n.to_string());
                lines.push(format!(
                    "finish_reason: {}\ncontent: {} chars, reasoning: {} chars, tool calls: {}\ntokens: input {}, output {}, reasoning {}",
                    metrics.finish_reason.as_deref().unwrap_or("none"),
                    self.text.chars().count(),
                    self.reasoning.chars().count(),
                    self.tool_calls.len(),
                    count(metrics.input_tokens),
                    count(metrics.output_tokens),
                    count(metrics.reasoning_tokens),
                ));
            }
        }
        if !self.cause.is_empty() {
            lines.push(self.cause.clone());
        }
        lines.join("\n")
    }
}
