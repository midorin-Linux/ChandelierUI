//! Human approval of tool calls. Each tool has a policy in the `tools.approval`
//! setting (`{ "<tool>": "allow" | "ask" | "deny" }`, default "ask"). On "ask"
//! the agent sends an `approvalRequest` event and waits for `respond_approval`.
//! "Allow for this session" lives in memory only, so a restart asks again.

use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use specta::Type;
use sqlx::SqlitePool;
use tauri::State;
use tokio::sync::oneshot;

use crate::{error::Error, storage};

const POLICIES: &str = "tools.approval";

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Type)]
#[serde(rename_all = "camelCase")]
pub enum Policy {
    Allow,
    #[default]
    Ask,
    Deny,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Type)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    Once,
    Session,
    Deny,
}

#[derive(Default)]
pub struct Approvals {
    pending: Mutex<HashMap<String, oneshot::Sender<Decision>>>,
    /// (session id, tool name) pairs allowed for the rest of the app's lifetime.
    session_allowed: Mutex<HashSet<(String, String)>>,
}

/// Drops the pending request when the wait ends, including on cancel.
struct Pending<'a>(&'a Approvals, String);

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        self.0
            .pending
            .lock()
            .expect("approval lock")
            .remove(&self.1);
    }
}

pub(super) async fn policy(pool: &SqlitePool, tool: &str) -> Result<Policy, Error> {
    Ok(policy_in(&storage::get_settings(pool).await?, tool))
}

/// An unreadable entry falls back to asking rather than failing the run.
pub(super) fn policy_in(settings: &HashMap<String, serde_json::Value>, tool: &str) -> Policy {
    settings
        .get(POLICIES)
        .and_then(|policies| policies.get(tool))
        .and_then(|value| serde_json::from_value(value.clone()).ok())
        .unwrap_or_default()
}

impl Approvals {
    /// Whether the call may run. `ask` sends the request id to the user; if it
    /// cannot be sent, or the answer never comes, the call is denied.
    pub(super) async fn check(
        &self,
        policy: Policy,
        session_id: &str,
        tool: &str,
        ask: impl FnOnce(String) -> Result<(), Error>,
    ) -> bool {
        match policy {
            Policy::Allow => return true,
            Policy::Deny => return false,
            Policy::Ask => {}
        }
        let key = (session_id.to_owned(), tool.to_owned());
        if self
            .session_allowed
            .lock()
            .expect("approval lock")
            .contains(&key)
        {
            return true;
        }
        let id = uuid::Uuid::now_v7().to_string();
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .expect("approval lock")
            .insert(id.clone(), tx);
        let _pending = Pending(self, id.clone());
        if ask(id).is_err() {
            return false;
        }
        match rx.await {
            Ok(Decision::Once) => true,
            Ok(Decision::Session) => {
                self.session_allowed
                    .lock()
                    .expect("approval lock")
                    .insert(key);
                true
            }
            Ok(Decision::Deny) | Err(_) => false,
        }
    }

    /// False when no request with this id is waiting (answered, cancelled, unknown).
    pub(super) fn respond(&self, request_id: &str, decision: Decision) -> bool {
        self.pending
            .lock()
            .expect("approval lock")
            .remove(request_id)
            .is_some_and(|tx| tx.send(decision).is_ok())
    }
}

#[tauri::command]
#[specta::specta]
pub fn respond_approval(
    approvals: State<'_, Approvals>,
    request_id: String,
    decision: Decision,
) -> Result<(), Error> {
    if approvals.respond(&request_id, decision) {
        Ok(())
    } else {
        Err(Error::InvalidInput(
            "This approval request is no longer pending.",
        ))
    }
}
