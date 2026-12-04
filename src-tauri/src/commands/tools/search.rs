//! `web_search` behind one `SearchProvider` setting (`search.provider`):
//! - `builtin`: the SearXNG instance bundled with the app. Used only after the
//!   user accepts consent text `CONSENT_VERSION`; queries are rate limited, and
//!   an engine that reports a block (CAPTCHA, 429, ...) is stopped, never evaded.
//! - `searxng`: the user's own SearXNG at `url`.
//! - `brave`: the Brave Search API, with its key in the keyring as `search:brave`.

use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
    time::{Duration, Instant},
};

use reqwest::{Client, Url, redirect::Policy};
use serde::Deserialize;
use serde_json::Value;

use super::USER_AGENT;
use crate::commands::{agent::ToolOutput, secrets};

const PROVIDER: &str = "search.provider";
/// The consent text version the user accepted for the built-in search.
const CONSENT: &str = "search.builtin_consent_version";
/// Bump when the consent text in docs/search-consent.md changes; users must accept again.
pub const CONSENT_VERSION: u64 = 1;
/// Where the bundled SearXNG listens.
const BUILTIN_URL: &str = "http://127.0.0.1:8888/";
/// Engines enabled in the bundled SearXNG's settings.yml; keep the two in step.
const BUILTIN_ENGINES: &[&str] = &["duckduckgo", "brave", "mojeek", "wikipedia"];
/// At most one built-in query per this interval.
const BUILTIN_INTERVAL: Duration = Duration::from_secs(2);
pub(crate) const BRAVE_KEY: &str = "search:brave";
const MAX_RESULTS: usize = 8;

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SearchProvider {
    Builtin,
    Searxng { url: String },
    Brave,
}

pub(super) fn provider(settings: &HashMap<String, Value>) -> Result<SearchProvider, String> {
    let provider: SearchProvider = settings
        .get(PROVIDER)
        .and_then(|value| serde_json::from_value(value.clone()).ok())
        .ok_or("Web search is not set up.")?;
    if provider == SearchProvider::Builtin
        && settings.get(CONSENT).and_then(Value::as_u64) != Some(CONSENT_VERSION)
    {
        return Err("The built-in search needs the user's consent first.".into());
    }
    Ok(provider)
}

pub(super) struct Searcher {
    client: Client,
    next_builtin: tokio::sync::Mutex<Instant>,
    // ponytail: in memory, so a restart tries a stopped engine again; persist if that hurts.
    stopped: Mutex<HashSet<String>>,
}

struct Hit {
    title: String,
    url: String,
    snippet: String,
}

/// Whether an `unresponsive_engines` reason means the engine blocked us.
fn is_block(reason: &str) -> bool {
    let reason = reason.to_ascii_lowercase();
    [
        "captcha",
        "too many requests",
        "access denied",
        "forbidden",
        "suspended",
        "blocked",
    ]
    .iter()
    .any(|word| reason.contains(word))
}

impl Searcher {
    pub(super) fn new() -> Result<Self, reqwest::Error> {
        Ok(Self {
            client: Client::builder()
                .user_agent(USER_AGENT)
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(20))
                .redirect(Policy::none())
                .build()?,
            next_builtin: tokio::sync::Mutex::new(Instant::now()),
            stopped: Mutex::default(),
        })
    }

    pub(super) async fn search(&self, provider: &SearchProvider, query: &str) -> ToolOutput {
        let hits = match provider {
            SearchProvider::Builtin => {
                let engines: Vec<&str> = {
                    let stopped = self.stopped.lock().expect("search lock");
                    BUILTIN_ENGINES
                        .iter()
                        .copied()
                        .filter(|engine| !stopped.contains(*engine))
                        .collect()
                };
                if engines.is_empty() {
                    return Err(
                        "Every built-in search engine has been stopped after blocking requests."
                            .into(),
                    );
                }
                {
                    let mut next = self.next_builtin.lock().await;
                    tokio::time::sleep_until((*next).into()).await;
                    *next = Instant::now() + BUILTIN_INTERVAL;
                }
                let (hits, unresponsive) = self.searxng(BUILTIN_URL, query, Some(&engines)).await?;
                let mut stopped = self.stopped.lock().expect("search lock");
                for (engine, reason) in unresponsive {
                    if is_block(&reason) && stopped.insert(engine.clone()) {
                        tracing::warn!(engine, reason, "built-in search engine stopped");
                    }
                }
                hits
            }
            SearchProvider::Searxng { url } => self.searxng(url, query, None).await?.0,
            SearchProvider::Brave => self.brave(query).await?,
        };
        if hits.is_empty() {
            return Ok("No results.".into());
        }
        Ok(hits
            .iter()
            .take(MAX_RESULTS)
            .enumerate()
            .map(|(n, hit)| {
                format!(
                    "{}. [{}]({})\n   {}",
                    n + 1,
                    hit.title,
                    hit.url,
                    hit.snippet
                )
            })
            .collect::<Vec<_>>()
            .join("\n"))
    }

    async fn searxng(
        &self,
        base: &str,
        query: &str,
        engines: Option<&[&str]>,
    ) -> Result<(Vec<Hit>, Vec<(String, String)>), String> {
        #[derive(Deserialize)]
        struct Response {
            #[serde(default)]
            results: Vec<Result>,
            #[serde(default)]
            unresponsive_engines: Vec<(String, String)>,
        }
        #[derive(Deserialize)]
        struct Result {
            title: String,
            url: String,
            #[serde(default)]
            content: String,
        }
        let mut url = Url::parse(base)
            .ok()
            .filter(|url| matches!(url.scheme(), "http" | "https"))
            .ok_or("The SearXNG URL is invalid.")?;
        url.path_segments_mut()
            .map_err(|()| "The SearXNG URL is invalid.")?
            .pop_if_empty()
            .push("search");
        url.query_pairs_mut()
            .append_pair("q", query)
            .append_pair("format", "json")
            .append_pair("safesearch", "1");
        if let Some(engines) = engines {
            url.query_pairs_mut()
                .append_pair("engines", &engines.join(","));
        }
        let response = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|error| format!("Could not reach SearXNG: {error}"))?;
        if response.status() == reqwest::StatusCode::FORBIDDEN {
            return Err("SearXNG refused the request (HTTP 403). Enable the json format under search.formats in its settings.yml.".into());
        }
        if !response.status().is_success() {
            return Err(format!(
                "SearXNG returned HTTP {}.",
                response.status().as_u16()
            ));
        }
        let body: Response = response
            .bytes()
            .await
            .ok()
            .and_then(|body| serde_json::from_slice(&body).ok())
            .ok_or("SearXNG returned an invalid response.")?;
        let hits = body
            .results
            .into_iter()
            .map(|hit| Hit {
                title: hit.title,
                url: hit.url,
                snippet: hit.content,
            })
            .collect();
        Ok((hits, body.unresponsive_engines))
    }

    async fn brave(&self, query: &str) -> Result<Vec<Hit>, String> {
        #[derive(Deserialize)]
        struct Response {
            web: Option<Web>,
        }
        #[derive(Deserialize)]
        struct Web {
            #[serde(default)]
            results: Vec<Result>,
        }
        #[derive(Deserialize)]
        struct Result {
            title: String,
            url: String,
            #[serde(default)]
            description: String,
        }
        let key = secrets::load(BRAVE_KEY)
            .await
            .map_err(|error| error.to_string())?
            .ok_or("No Brave Search API key is saved.")?;
        let mut url =
            Url::parse("https://api.search.brave.com/res/v1/web/search").expect("valid URL");
        url.query_pairs_mut()
            .append_pair("q", query)
            .append_pair("count", &MAX_RESULTS.to_string());
        let response = self
            .client
            .get(url)
            .header("Accept", "application/json")
            .header("X-Subscription-Token", key)
            .send()
            .await
            .map_err(|error| format!("Could not reach Brave Search: {error}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "Brave Search returned HTTP {}.",
                response.status().as_u16()
            ));
        }
        let body: Response = response
            .bytes()
            .await
            .ok()
            .and_then(|body| serde_json::from_slice(&body).ok())
            .ok_or("Brave Search returned an invalid response.")?;
        Ok(body
            .web
            .map(|web| web.results)
            .unwrap_or_default()
            .into_iter()
            .map(|hit| Hit {
                title: hit.title,
                url: hit.url,
                snippet: hit.description,
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn builtin_search_needs_current_consent() {
        let mut settings = HashMap::from([(PROVIDER.to_owned(), json!({"kind": "builtin"}))]);
        assert!(provider(&settings).is_err());
        settings.insert(CONSENT.into(), json!(CONSENT_VERSION - 1));
        assert!(provider(&settings).is_err());
        settings.insert(CONSENT.into(), json!(CONSENT_VERSION));
        assert_eq!(provider(&settings), Ok(SearchProvider::Builtin));
        settings.insert(
            PROVIDER.into(),
            json!({"kind": "searxng", "url": "http://nas:8080"}),
        );
        settings.remove(CONSENT);
        assert!(matches!(
            provider(&settings),
            Ok(SearchProvider::Searxng { .. })
        ));
        assert!(provider(&HashMap::new()).is_err());
    }

    #[test]
    fn recognizes_block_reasons() {
        assert!(is_block("CAPTCHA"));
        assert!(is_block("too many requests"));
        assert!(is_block("Suspended: access denied"));
        assert!(!is_block("timeout"));
        assert!(!is_block("unexpected crash"));
    }
}
