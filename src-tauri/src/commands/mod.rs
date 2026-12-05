pub mod agent;
pub mod approval;
mod client;
pub mod export;
pub mod licenses;
mod metrics;
mod providers;
pub mod secrets;
pub mod sessions;
pub mod settings;
mod sse;
mod stream;
#[cfg(test)]
mod tests;
pub mod tools;
mod types;

use std::time::Duration;

pub use client::{HttpClient, http_client};
use client::{complete_cancellable, fetch_models};
use metrics::MeasuredCompletion;
use sqlx::SqlitePool;
use tauri::{State, ipc::Channel};
use types::{ChatPayload, CompletionDelta, Model, Provider};

use crate::{
    error::{Error, ErrorKind},
    storage::{Db, now_ms, runs::StepKind},
};

struct CancelGuard<'a>(&'a HttpClient, u64);

impl Drop for CancelGuard<'_> {
    fn drop(&mut self) {
        self.0.clear_cancel(self.1);
    }
}

#[tauri::command]
#[specta::specta]
pub async fn chat_completion(
    client: State<'_, HttpClient>,
    db: State<'_, Db>,
    mut payload: ChatPayload,
    on_event: Channel<CompletionDelta>,
) -> Result<MeasuredCompletion, Error> {
    providers::resolve(&db.0, &mut payload.provider, secrets::load).await?;
    payload.timeout = response_timeout(&db.0).await?;
    let (id, rx) = client.register_cancel();
    let _guard = CancelGuard(client.inner(), id);
    let cancel = async move {
        if rx.await.is_err() {
            std::future::pending::<()>().await;
        }
    };
    let provider = payload.provider.id.clone();
    let model = payload.request.model.clone();
    let completion = complete_cancellable(client.inner(), &payload, cancel, |delta| {
        on_event.send(delta).map_err(|_| Error::Channel)
    })
    .await;
    let metrics = &completion.metrics;
    match completion.error_kind {
        None | Some(ErrorKind::Cancelled) => tracing::info!(
            provider = provider.as_deref(),
            model,
            e2e_ms = metrics.e2e_ms,
            http_status = metrics.http_status,
            finish_reason = metrics.finish_reason,
            error_kind = ?completion.error_kind,
            "chat completion finished"
        ),
        Some(kind) => tracing::warn!(
            provider = provider.as_deref(),
            model,
            e2e_ms = metrics.e2e_ms,
            http_status = metrics.http_status,
            finish_reason = metrics.finish_reason,
            error_kind = ?kind,
            error = completion.error,
            output_tokens = metrics.output_tokens,
            reasoning_tokens = metrics.reasoning_tokens,
            content_chars = completion.message.as_ref().map(|m| m.content.chars().count()),
            reasoning_chars = completion.message.as_ref().map(|m| m.reasoning.chars().count()),
            "chat completion failed"
        ),
    }
    Ok(completion)
}

/// The saved response timeout; `None` when unset or outside 1..=3600 seconds.
async fn response_timeout(pool: &SqlitePool) -> Result<Option<Duration>, Error> {
    let settings = crate::storage::get_settings(pool).await?;
    Ok(settings
        .get("chat.timeout_secs")
        .and_then(serde_json::Value::as_u64)
        .filter(|secs| (1 ..= 3600).contains(secs))
        .map(Duration::from_secs))
}

/// Like `chat_completion`, but runs the tool calls the model asks for and calls it
/// again with their results; see `agent::run_agent`.
#[tauri::command]
#[specta::specta]
pub async fn agent_chat(
    client: State<'_, HttpClient>,
    db: State<'_, Db>,
    approvals: State<'_, approval::Approvals>,
    tools: State<'_, tools::Tools>,
    session_id: String,
    mut payload: ChatPayload,
    on_event: Channel<agent::AgentEvent>,
) -> Result<agent::AgentRun, Error> {
    providers::resolve(&db.0, &mut payload.provider, secrets::load).await?;
    payload.timeout = response_timeout(&db.0).await?;
    payload.tools = tools::definitions(&crate::storage::get_settings(&db.0).await?);
    let (id, rx) = client.register_cancel();
    let _guard = CancelGuard(client.inner(), id);
    let (cancel_tx, cancel) = tokio::sync::watch::channel(false);
    tokio::spawn(async move {
        if rx.await.is_ok() {
            let _ = cancel_tx.send(true);
        }
    });
    let (pool, approvals, tools, session) =
        (&db.0, approvals.inner(), tools.inner(), session_id.as_str());
    let trace = std::sync::Mutex::new(Vec::new());
    let trace_ref = &trace;
    let started_at = now_ms();
    let run = agent::run_agent(
        client.inner(),
        payload,
        cancel.clone(),
        &trace,
        |event| on_event.send(event).map_err(|_| Error::Channel),
        |call| {
            let events = on_event.clone();
            async move {
                if !tools::is_known(&call.name) {
                    return Err(format!("Unknown tool: {}", call.name));
                }
                let policy = approval::policy(pool, &call.name)
                    .await
                    .map_err(|error| error.to_string())?;
                // Recorded even if a cancel drops this future while waiting.
                let mut waiting = None;
                let ask = |request_id| {
                    waiting = Some(agent::StepGuard::start(
                        trace_ref,
                        StepKind::Approval,
                        serde_json::json!({"tool": call.name, "call_id": call.id}),
                    ));
                    events
                        .send(agent::AgentEvent::ApprovalRequest {
                            request_id,
                            call: call.clone(),
                        })
                        .map_err(|_| Error::Channel)
                };
                let approved = approvals.check(policy, session, &call.name, ask).await;
                if let Some(waiting) = waiting {
                    waiting.finish(serde_json::json!({"approved": approved}));
                }
                if !approved {
                    // The user's reason, if any, is not passed on to the model.
                    return Err(match policy {
                        approval::Policy::Deny => "This tool is disabled in the user's settings.",
                        _ => "The user denied this tool call.",
                    }
                    .into());
                }
                let step = agent::StepGuard::start(
                    trace_ref,
                    StepKind::ToolCall,
                    serde_json::json!({
                        "tool": call.name,
                        "call_id": call.id,
                        "arguments": call.arguments,
                    }),
                );
                let output = tools::execute(tools, pool, &call).await;
                step.finish(serde_json::json!({"is_error": output.is_err()}));
                output
            }
        },
    )
    .await;
    // A closed event channel means nobody is left to see the reply: count it as cancelled.
    let status = if *cancel.borrow() || run.interrupted {
        "cancelled"
    } else if run.step_limit_reached {
        "step_limit"
    } else if run
        .completions
        .last()
        .is_some_and(|last| last.error.is_some())
    {
        "failed"
    } else {
        "completed"
    };
    let steps = trace.into_inner().expect("trace lock");
    // The trace is best effort: failing to save it does not fail the reply.
    if let Err(error) =
        crate::storage::runs::save(pool, session, started_at, now_ms(), status, steps).await
    {
        tracing::warn!(%error, "could not save the agent trace");
    }
    tracing::info!(
        status,
        model_calls = run.completions.len(),
        "agent run finished"
    );
    Ok(run)
}

#[tauri::command]
#[specta::specta]
pub fn cancel_chat(client: State<'_, HttpClient>) {
    tracing::info!("chat cancel requested");
    client.cancel_active();
}

#[tauri::command]
#[specta::specta]
pub async fn list_models(
    client: State<'_, HttpClient>,
    db: State<'_, Db>,
    provider: Provider,
) -> Result<Vec<Model>, Error> {
    list_models_with(client.inner(), &db.0, provider, secrets::load).await
}

async fn list_models_with(
    client: &HttpClient,
    pool: &SqlitePool,
    mut provider: Provider,
    load_key: impl AsyncFnOnce(&str) -> Result<Option<String>, Error>,
) -> Result<Vec<Model>, Error> {
    providers::resolve(pool, &mut provider, load_key).await?;
    fetch_models(client, provider).await
}
