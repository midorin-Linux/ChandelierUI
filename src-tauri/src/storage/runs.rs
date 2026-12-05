//! Agent traces: one `runs` row per agent run and its `steps`. Written once, when
//! the run ends; `attempts` stays as it is.

use serde_json::Value;
use sqlx::{SqlitePool, types::Json};

use super::StorageError;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum StepKind {
    ModelCall,
    ToolCall,
    /// Time spent waiting for the user; left out of `runs.active_ms`.
    Approval,
}

impl StepKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::ModelCall => "model_call",
            Self::ToolCall => "tool_call",
            Self::Approval => "approval",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Step {
    pub kind: StepKind,
    pub started_at: i64,
    pub ended_at: i64,
    pub data: Value,
}

/// Saves the run and its steps (ordered by start) and returns the run id.
pub async fn save(
    pool: &SqlitePool,
    session_id: &str,
    started_at: i64,
    ended_at: i64,
    status: &str,
    mut steps: Vec<Step>,
) -> Result<String, StorageError> {
    steps.sort_by_key(|step| step.started_at);
    let waiting: i64 = steps
        .iter()
        .filter(|step| step.kind == StepKind::Approval)
        .map(|step| step.ended_at - step.started_at)
        .sum();
    let id = uuid::Uuid::now_v7().to_string();
    let mut tx = pool.begin().await?;
    sqlx::query(
        "INSERT INTO runs (id, session_id, started_at, ended_at, active_ms, status)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
    .bind(&id)
    .bind(session_id)
    .bind(started_at)
    .bind(ended_at)
    .bind((ended_at - started_at - waiting).max(0))
    .bind(status)
    .execute(&mut *tx)
    .await?;
    for (seq, step) in steps.iter().enumerate() {
        sqlx::query(
            "INSERT INTO steps (run_id, seq, kind, started_at, ended_at, data)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )
        .bind(&id)
        .bind(seq as i64)
        .bind(step.kind.as_str())
        .bind(step.started_at)
        .bind(step.ended_at)
        .bind(Json(&step.data))
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(id)
}
