//! Types shared by `commands` (chat) and `storage` (persistence).
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Type)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    System,
    #[default]
    User,
    Assistant,
    /// The result of one tool call; `tool_call_id` names it.
    Tool,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Type)]
pub struct Message {
    pub(crate) role: Role,
    pub(crate) content: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) reasoning: String,
    /// Calls an assistant message asks for; its `content` may then be empty.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) tool_calls: Vec<ToolCall>,
    /// Set exactly on `Role::Tool` messages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) tool_call_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Type)]
pub struct ToolCall {
    pub(crate) id: String,
    pub(crate) name: String,
    /// JSON text as the model wrote it; it may not parse.
    pub(crate) arguments: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Type)]
#[serde(rename_all = "lowercase")]
pub enum ReasoningEffort {
    #[serde(rename = "off")]
    Off,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}

impl ReasoningEffort {
    pub(crate) fn wire(&self) -> &'static str {
        match self {
            Self::Off => "none",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh | Self::Max => "xhigh",
        }
    }
}
