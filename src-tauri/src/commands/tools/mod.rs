//! Tools the agent can call. None changes anything outside the app: they read
//! the clock, search the web, and fetch pages.

mod fetch;
mod search;

use std::collections::HashMap;

use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::SqlitePool;

use super::{
    agent::ToolOutput,
    approval::{Policy, policy_in},
    types::ToolCall,
};

const USER_AGENT: &str = concat!(
    "ChandelierUI/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/midorin-Linux/ChandelierUI)"
);

/// Shared state of the tools: HTTP clients, the robots.txt cache and the
/// built-in search engine's rate limit and stopped engines.
pub struct Tools {
    fetch: fetch::Fetcher,
    search: search::Searcher,
}

impl Tools {
    pub fn new() -> Result<Self, reqwest::Error> {
        Ok(Self {
            fetch: fetch::Fetcher::new()?,
            search: search::Searcher::new()?,
        })
    }
}

fn function(name: &str, description: &str, parameters: Value) -> Value {
    json!({
        "type": "function",
        "function": {"name": name, "description": description, "parameters": parameters},
    })
}

fn string_parameter(name: &str, description: &str) -> Value {
    json!({
        "type": "object",
        "properties": {name: {"type": "string", "description": description}},
        "required": [name],
    })
}

const ENABLED: &str = "tools.enabled";

/// The tools offered to the model: none unless `tools.enabled` is true, since
/// some servers reject requests that carry tools; `web_search` only once a
/// provider is set up.
pub(super) fn definitions(settings: &HashMap<String, Value>) -> Vec<Value> {
    if settings.get(ENABLED).and_then(Value::as_bool) != Some(true) {
        return Vec::new();
    }
    let mut tools = vec![
        function(
            "get_current_time",
            "Get the current date and time in the user's time zone and in UTC.",
            json!({"type": "object", "properties": {}}),
        ),
        function(
            "web_fetch",
            "Fetch a public web page and return its main content as Markdown.",
            string_parameter("url", "An absolute http(s) URL."),
        ),
    ];
    if search::provider(settings).is_ok() {
        tools.push(function(
            "web_search",
            "Search the web. Returns titles, URLs and snippets.",
            string_parameter("query", "The search query."),
        ));
    }
    // A tool the user denied is not offered at all.
    tools.retain(|tool| {
        let name = tool["function"]["name"].as_str().unwrap_or("");
        policy_in(settings, name) != Policy::Deny
    });
    tools
}

pub(super) fn is_known(name: &str) -> bool {
    matches!(name, "get_current_time" | "web_fetch" | "web_search")
}

pub(super) async fn execute(tools: &Tools, pool: &SqlitePool, call: &ToolCall) -> ToolOutput {
    #[derive(Deserialize)]
    struct Args {
        url: Option<String>,
        query: Option<String>,
    }
    let args: Args = serde_json::from_str(&call.arguments)
        .map_err(|error| format!("Invalid arguments: {error}"))?;
    let required = |value: Option<String>, name: &str| {
        value
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| format!("Missing argument: {name}"))
    };
    let settings = || async {
        crate::storage::get_settings(pool)
            .await
            .map_err(|error| error.to_string())
    };
    match call.name.as_str() {
        "get_current_time" => Ok(current_time()),
        "web_fetch" => {
            let url = required(args.url, "url")?;
            let max_chars = fetch_max_chars(&settings().await?);
            tools.fetch.page(&url, max_chars).await
        }
        "web_search" => {
            let settings = settings().await?;
            let provider = search::provider(&settings)?;
            tools
                .search
                .search(&provider, &required(args.query, "query")?)
                .await
        }
        name => Err(format!("Unknown tool: {name}")),
    }
}

const FETCH_MAX_CHARS: &str = "tools.fetch_max_chars";

/// The `web_fetch` output cap: the setting, clamped, or the default when unset or unreadable.
pub(super) fn fetch_max_chars(settings: &HashMap<String, Value>) -> usize {
    settings
        .get(FETCH_MAX_CHARS)
        .and_then(Value::as_u64)
        .map_or(fetch::DEFAULT_OUTPUT_CHARS, |chars| {
            usize::try_from(chars).unwrap_or(usize::MAX).clamp(
                *fetch::OUTPUT_CHARS_RANGE.start(),
                *fetch::OUTPUT_CHARS_RANGE.end(),
            )
        })
}

fn current_time() -> String {
    let local = jiff::ZonedDateTime::now();
    json!({
        "local": local.to_string(),
        "utc": local.timestamp().to_string(),
        "weekday": format!("{:?}", local.weekday()),
    })
    .to_string()
}

#[cfg(test)]
pub(super) use fetch::{is_public, readable};
