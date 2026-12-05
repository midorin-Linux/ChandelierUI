# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 0.3.x   | :white_check_mark: |
| < 0.3   | :x:                |

Security fixes are applied to the latest `0.3.x` release and the `master` branch.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues,
discussions, or pull requests.**

Use GitHub's private vulnerability reporting instead:

1. Go to the [Security tab](https://github.com/midorin-Linux/ChandelierUI/security) of this repository.
2. Click **Report a vulnerability** and fill in the form.

Please include, as far as you can:

- A description of the issue and its impact
- Steps to reproduce, or a proof of concept
- Affected version or commit
- Your OS and environment

You can expect an acknowledgement within a few days. This is a personal
project maintained on a best-effort basis, so fix timelines may vary. Once a
fix is available, the report will be disclosed in a GitHub Security Advisory
and you will be credited unless you prefer otherwise.

If you cannot use GitHub's private reporting, contact the maintainer at
`moriya@suwako.me`.

## Web Access by the Agent

Starting with 0.3.0, the model can call tools that read the web. This section
states what the app does and does not do.

### What it does

- **Asks first.** Each tool has a policy: always allow, ask every time, or
  deny. The default is to ask every time. When asked, you can allow the call
  once, allow that tool for the rest of the session, or deny it. Session
  permissions are kept in memory only and are forgotten when the app restarts.
- **Fetches public pages only.** `web_fetch` refuses loopback, private,
  link-local, carrier-grade NAT and other non-public addresses, including
  cloud metadata endpoints such as `169.254.169.254`. The check is repeated
  for every redirect and is made on the address actually connected to, so a
  DNS answer that changes between checks cannot reach a private address.
  System proxies are not used for these requests.
- **Honours robots.txt.** Pages disallowed for the `ChandelierUI` user agent
  are not fetched. An unreachable robots.txt is treated as disallowing
  everything.
- **Bounds what it reads.** Pages are read up to 2 MiB, at most 5 redirects
  are followed, and the text handed to the model is capped.
- **Identifies itself.** Requests carry a `ChandelierUI/<version>` user agent
  with a link to this repository.
- **Rate-limits the built-in search.** The bundled SearXNG (not yet shipped) is used only after
  you accept the consent text in [docs/search-consent.md](docs/search-consent.md),
  and at most one query is sent every 2 seconds.
- **Keeps keys in the OS keyring.** Search API keys are stored like provider
  keys and are never returned to the UI.

### What it does not do

- It does not get around blocks. When a search engine answers with a CAPTCHA,
  "too many requests", "access denied" or a similar block, that engine is
  stopped. The app does not retry it, rotate user agents or IP addresses, use
  proxies, or solve CAPTCHAs.
- It does not crawl. Pages are fetched one at a time, only when the model asks
  and the call is allowed. Links are not followed on their own.
- It does not log in, submit forms, or send cookies to the sites it fetches.
- It does not send your searches or fetched pages to any server run by this
  project.

### What it cannot prevent

- **Instructions hidden in web content.** Fetched pages and search results go
  to the model as they are, and a page can contain text written to steer the
  model (prompt injection). Such text can make the model call `web_fetch` with
  a URL that carries parts of your conversation in its path or query, which
  sends them to that site. The app cannot tell such a request from a normal one.
- **What this means for approval.** When you are asked about a `web_fetch`
  call, read the whole URL before you allow it. "Allow for this session" and
  the "always allow" policy skip that check for every later call of the tool
  in the session, including calls a fetched page asked for. Keep them for
  conversations that hold nothing you would not post publicly.
