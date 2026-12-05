//! `web_fetch`: public pages only. Every hop (redirects included) is checked:
//! IP literals here, host names in `PublicOnly` at connect time, so DNS
//! rebinding cannot reach a private address either. robots.txt is honoured.

use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use reqwest::{
    Client, Url,
    dns::{Addrs, Name, Resolve, Resolving},
    header::{CONTENT_TYPE, LOCATION},
    redirect::Policy,
};
use texting_robots::Robot;

use super::USER_AGENT;
use crate::commands::agent::ToolOutput;

const MAX_REDIRECTS: usize = 5;
const MAX_PAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_ROBOTS_BYTES: usize = 512 * 1024;
/// Characters of Markdown handed to the model, unless `tools.fetch_max_chars` says
/// otherwise. Small enough for the context of a local model.
pub(super) const DEFAULT_OUTPUT_CHARS: usize = 12_000;
/// Bounds for `tools.fetch_max_chars`.
pub(super) const OUTPUT_CHARS_RANGE: std::ops::RangeInclusive<usize> = 1_000 ..= 200_000;
/// The product token robots.txt rules are matched against.
const ROBOTS_AGENT: &str = "ChandelierUI";
/// How long a robots.txt answer is reused; RFC 9309 asks for at most 24 hours.
const ROBOTS_TTL: Duration = Duration::from_secs(24 * 60 * 60);

pub(super) struct Fetcher {
    client: Client,
    /// Per origin: the parsed rules and when they were fetched.
    robots: Mutex<HashMap<String, (Instant, Arc<Robot>)>>,
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        || a == 0
        || (a == 100 && b & 0xc0 == 64) // 100.64.0.0/10, carrier-grade NAT
        || (a == 192 && b == 0 && c == 0) // 192.0.0.0/24, protocol assignments
        || (a == 192 && b == 88 && c == 99) // 192.88.99.0/24, 6to4 relay anycast
        || (a == 198 && b & 0xfe == 18) // 198.18.0.0/15, benchmarking
        || a >= 240)
}

/// False for every address that is not plainly on the public internet.
pub(crate) fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => public_v4(ip),
        IpAddr::V6(ip) => {
            if let Some(v4) = ip.to_ipv4_mapped() {
                return public_v4(v4);
            }
            let s = ip.segments();
            !(s[.. 6].iter().all(|&segment| segment == 0) // ::, ::1, IPv4-compatible
                || ip.is_multicast()
                || s[0] & 0xfe00 == 0xfc00 // fc00::/7, unique local
                || s[0] & 0xffc0 == 0xfe80 // fe80::/10, link-local
                || s[0] & 0xffc0 == 0xfec0 // fec0::/10, old site-local
                || (s[0] == 0x2001 && s[1] == 0x0db8) // documentation
                || (s[0] == 0x0064 && s[1] == 0xff9b) // NAT64, embeds IPv4
                || (s[0] == 0x2001 && s[1] == 0) // Teredo, embeds IPv4
                || s[0] == 0x2002) // 6to4, embeds IPv4
        }
    }
}

struct PublicOnly;

impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await?
                .filter(|addr| is_public(addr.ip()))
                .collect();
            if addrs.is_empty() {
                return Err(format!("{host} has no public address").into());
            }
            Ok(Box::new(addrs.into_iter()) as Addrs)
        })
    }
}

fn check_url(url: &Url) -> Result<(), String> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Only http and https URLs can be fetched.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("URLs with credentials cannot be fetched.".into());
    }
    let private = match url.host() {
        Some(url::Host::Ipv4(ip)) => !is_public(ip.into()),
        Some(url::Host::Ipv6(ip)) => !is_public(ip.into()),
        Some(url::Host::Domain(name)) => {
            let name = name.trim_end_matches('.').to_ascii_lowercase();
            name == "localhost" || name.ends_with(".localhost")
        }
        None => true,
    };
    if private {
        return Err("Private and local addresses cannot be fetched.".into());
    }
    Ok(())
}

struct Fetched {
    url: Url,
    content_type: String,
    body: Vec<u8>,
    truncated: bool,
}

impl Fetcher {
    pub(super) fn new() -> Result<Self, reqwest::Error> {
        Ok(Self {
            client: Client::builder()
                .user_agent(USER_AGENT)
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(30))
                .redirect(Policy::none())
                // A proxy would resolve names itself, past `PublicOnly`.
                .no_proxy()
                .dns_resolver(PublicOnly)
                .build()?,
            robots: Mutex::default(),
        })
    }

    /// GET with manual redirects, so each hop is checked again.
    async fn get(&self, url: &str, max_bytes: usize, robots: bool) -> Result<Fetched, String> {
        let mut url = Url::parse(url).map_err(|error| format!("Invalid URL: {error}"))?;
        for _ in 0 ..= MAX_REDIRECTS {
            check_url(&url)?;
            if robots && !self.robots_allow(&url).await {
                return Err(format!("robots.txt does not allow fetching {url}."));
            }
            let mut response = self
                .client
                .get(url.clone())
                .send()
                .await
                .map_err(|error| format!("Could not fetch {url}: {error}"))?;
            let status = response.status();
            if status.is_redirection() {
                let location = response
                    .headers()
                    .get(LOCATION)
                    .and_then(|value| value.to_str().ok())
                    .ok_or_else(|| format!("HTTP {status} without a Location header."))?;
                url = url
                    .join(location)
                    .map_err(|error| format!("Invalid redirect: {error}"))?;
                continue;
            }
            if !status.is_success() {
                return Err(format!("HTTP {}", status.as_u16()));
            }
            let content_type = response
                .headers()
                .get(CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .unwrap_or("")
                .to_ascii_lowercase();
            let mut body = Vec::new();
            let mut truncated = false;
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|error| format!("Could not read {url}: {error}"))?
            {
                let room = max_bytes - body.len();
                if chunk.len() > room {
                    body.extend_from_slice(&chunk[.. room]);
                    truncated = true;
                    break;
                }
                body.extend_from_slice(&chunk);
            }
            return Ok(Fetched {
                url,
                content_type,
                body,
                truncated,
            });
        }
        Err(format!("More than {MAX_REDIRECTS} redirects."))
    }

    async fn robots_allow(&self, url: &Url) -> bool {
        let origin = url.origin().ascii_serialization();
        let cached = self
            .robots
            .lock()
            .expect("robots lock")
            .get(&origin)
            .filter(|(fetched_at, _)| fetched_at.elapsed() < ROBOTS_TTL)
            .map(|(_, robot)| robot.clone());
        let robot = match cached {
            Some(robot) => robot,
            None => {
                // RFC 9309: a missing file (4xx) allows everything; an unreachable
                // one (5xx, network) disallows everything.
                let rules: &[u8] = b"User-agent: *\nDisallow: /";
                let fetched =
                    Box::pin(self.get(&format!("{origin}/robots.txt"), MAX_ROBOTS_BYTES, false))
                        .await;
                let robot = match &fetched {
                    Ok(fetched) => Robot::new(ROBOTS_AGENT, &fetched.body),
                    Err(error) if error.starts_with("HTTP 4") => Robot::new(ROBOTS_AGENT, b""),
                    Err(_) => Robot::new(ROBOTS_AGENT, rules),
                };
                let Ok(robot) = robot else {
                    return false;
                };
                let robot = Arc::new(robot);
                let mut cache = self.robots.lock().expect("robots lock");
                // Expired entries go on every miss, so the cache stays bounded by a day of use.
                cache.retain(|_, (fetched_at, _)| fetched_at.elapsed() < ROBOTS_TTL);
                cache.insert(origin, (Instant::now(), robot.clone()));
                robot
            }
        };
        robot.allowed(url.as_str())
    }

    pub(super) async fn page(&self, url: &str, max_chars: usize) -> ToolOutput {
        let fetched = self.get(url, MAX_PAGE_BYTES, true).await?;
        let text = String::from_utf8_lossy(&fetched.body).into_owned();
        let mime = fetched.content_type.split(';').next().unwrap_or("").trim();
        let mut output = match mime {
            "text/html" | "application/xhtml+xml" | "" => {
                let url = fetched.url.to_string();
                tokio::task::spawn_blocking(move || readable(&text, &url))
                    .await
                    .map_err(|_| "Could not convert the page.".to_string())??
            }
            "application/json" | "application/xml" => text,
            mime if mime.starts_with("text/") => text,
            mime => return Err(format!("Unsupported content type: {mime}")),
        };
        let header = format!("URL: {}\n\n", fetched.url);
        if let Some((end, _)) = output.char_indices().nth(max_chars) {
            output.truncate(end);
            output.push_str("\n\n[truncated]");
        } else if fetched.truncated {
            output.push_str("\n\n[truncated: the page exceeded the size limit]");
        }
        Ok(header + &output)
    }
}

/// The main content of an HTML page as Markdown, via dom_smoothie then htmd;
/// the whole page when no main content is found.
pub(crate) fn readable(html: &str, url: &str) -> Result<String, String> {
    let article = dom_smoothie::Readability::new(html, Some(url), None)
        .and_then(|mut reader| reader.parse())
        .ok();
    let (title, body) = match &article {
        Some(article) => (article.title.as_str(), article.content.to_string()),
        None => ("", html.to_owned()),
    };
    let markdown =
        htmd::convert(&body).map_err(|error| format!("Could not convert the page: {error}"))?;
    Ok(if title.is_empty() {
        markdown
    } else {
        format!("# {title}\n\n{markdown}")
    })
}
