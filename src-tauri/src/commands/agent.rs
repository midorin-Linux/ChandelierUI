//! The agent loop: call the model, run the tool calls it asks for, feed the
//! results back, and repeat until it answers without tools.

use std::{future::Future, sync::Mutex};

use serde::Serialize;
use specta::Type;
use tokio::sync::watch;

use super::{
    client::{HttpClient, complete_cancellable},
    metrics::MeasuredCompletion,
    types::{ChatPayload, CompletionDelta, Message, Role, ToolCall},
};
use crate::{
    error::{Error, ErrorKind},
    storage::{
        now_ms,
        runs::{Step, StepKind},
    },
};

/// Model calls per run; a model that keeps calling tools is stopped here.
pub(super) const MAX_MODEL_CALLS: usize = 16;

#[derive(Debug, Serialize, PartialEq, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AgentEvent {
    Delta(CompletionDelta),
    ToolCall(ToolCall),
    /// Answer with `respond_approval(request_id, ...)`; the run waits until then.
    ApprovalRequest {
        request_id: String,
        call: ToolCall,
    },
    ToolResult {
        id: String,
        content: String,
        is_error: bool,
    },
}

#[derive(Debug, Serialize, Type)]
pub struct AgentRun {
    /// Messages the run added after the request's: assistant turns (with their
    /// tool calls) and tool results, in order.
    pub(super) messages: Vec<Message>,
    /// One per model call, in order.
    pub(super) completions: Vec<MeasuredCompletion>,
    /// The run stopped after `MAX_MODEL_CALLS` with tool calls still pending.
    pub(super) step_limit_reached: bool,
    /// The event channel closed (the window went away), so the run stopped early.
    #[serde(skip)]
    pub(super) interrupted: bool,
}

/// What a tool call produced: text for the model, or an error to show it.
pub(super) type ToolOutput = Result<String, String>;

/// A step of the trace, recorded when dropped: a step cut short by a cancel
/// (the future holding it dropped mid-await) is kept with `"cancelled": true`.
pub(super) struct StepGuard<'a> {
    trace: &'a Mutex<Vec<Step>>,
    kind: StepKind,
    started_at: i64,
    data: serde_json::Value,
}

impl<'a> StepGuard<'a> {
    pub(super) fn start(
        trace: &'a Mutex<Vec<Step>>,
        kind: StepKind,
        data: serde_json::Value,
    ) -> Self {
        let mut data = data;
        data["cancelled"] = true.into();
        Self {
            trace,
            kind,
            started_at: now_ms(),
            data,
        }
    }

    /// Ends the step normally, adding `fields` to its data.
    pub(super) fn finish(mut self, fields: serde_json::Value) {
        self.data["cancelled"] = false.into();
        if let (Some(data), serde_json::Value::Object(fields)) = (self.data.as_object_mut(), fields)
        {
            data.extend(fields);
        }
    }
}

impl Drop for StepGuard<'_> {
    fn drop(&mut self) {
        // Never panic in drop: a poisoned trace only loses this step.
        if let Ok(mut trace) = self.trace.lock() {
            trace.push(Step {
                kind: self.kind,
                started_at: self.started_at,
                ended_at: now_ms(),
                data: std::mem::take(&mut self.data),
            });
        }
    }
}

/// Resolves once `cancel` turns true; never if its sender goes away first.
pub(super) fn cancelled(cancel: &watch::Receiver<bool>) -> impl Future<Output = ()> + use<> {
    let mut cancel = cancel.clone();
    async move {
        if cancel.wait_for(|cancelled| *cancelled).await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

pub(super) async fn run_agent<F: Future<Output = ToolOutput>>(
    client: &HttpClient,
    mut payload: ChatPayload,
    cancel: watch::Receiver<bool>,
    trace: &Mutex<Vec<Step>>,
    mut on_event: impl FnMut(AgentEvent) -> Result<(), Error>,
    mut call_tool: impl FnMut(ToolCall) -> F,
) -> AgentRun {
    let mut run = AgentRun {
        messages: Vec::new(),
        completions: Vec::new(),
        step_limit_reached: false,
        interrupted: false,
    };
    for _ in 0 .. MAX_MODEL_CALLS {
        let started_at = now_ms();
        let completion = complete_cancellable(client, &payload, cancelled(&cancel), |delta| {
            on_event(AgentEvent::Delta(delta))
        })
        .await;
        trace.lock().expect("trace lock").push(Step {
            kind: StepKind::ModelCall,
            started_at,
            ended_at: now_ms(),
            data: serde_json::json!({
                "model": payload.request.model,
                "error_kind": completion.error_kind,
                "metrics": completion.metrics,
            }),
        });
        let reply = completion
            .error
            .is_none()
            .then(|| completion.message.clone())
            .flatten();
        run.interrupted = completion.error_kind == Some(ErrorKind::Channel);
        run.completions.push(completion);
        let Some(reply) = reply else {
            return run;
        };
        let calls = reply.tool_calls.clone();
        run.messages.push(reply.clone());
        payload.request.messages.push(reply);
        if calls.is_empty() {
            return run;
        }
        for call in calls {
            if on_event(AgentEvent::ToolCall(call.clone())).is_err() {
                run.interrupted = true;
                return run;
            }
            let output = tokio::select! {
                biased;
                () = cancelled(&cancel) => return run,
                output = call_tool(call.clone()) => output,
            };
            let is_error = output.is_err();
            let content = match output {
                Ok(text) if text.trim().is_empty() => "(no output)".into(),
                Ok(text) => text,
                Err(error) => format!("Error: {error}"),
            };
            if on_event(AgentEvent::ToolResult {
                id: call.id.clone(),
                content: content.clone(),
                is_error,
            })
            .is_err()
            {
                run.interrupted = true;
                return run;
            }
            let result = Message {
                role: Role::Tool,
                content,
                tool_call_id: Some(call.id),
                ..Default::default()
            };
            run.messages.push(result.clone());
            payload.request.messages.push(result);
        }
    }
    run.step_limit_reached = true;
    run
}
