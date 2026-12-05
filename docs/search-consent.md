# Built-in web search consent

Consent version: **1** (`CONSENT_VERSION` in `src-tauri/src/commands/tools/search.rs`)

When the text below changes, raise the version. Users who accepted an older
version are asked again before the built-in search runs.

---

The built-in web search runs a copy of [SearXNG](https://github.com/searxng/searxng)
on your computer. When the model searches the web, SearXNG sends your query to
public search engines (DuckDuckGo, Brave, Mojeek and Wikipedia) from your own
internet connection and IP address.

- Queries go straight from your computer to those engines. Chandelier UI has no
  server of its own and does not see or store your searches elsewhere.
- Each engine's own terms and privacy policy apply to the queries it receives.
- Searches are limited to one every 2 seconds.
- If an engine blocks requests (for example with a CAPTCHA or "too many
  requests"), Chandelier UI stops using that engine. It does not try to get
  around the block.
- You can withdraw this consent at any time in Settings. The built-in search
  then stops until you accept again. You can use your own SearXNG instance or a
  search API instead.

---

Storage: the accepted version is saved in the `search.builtin_consent_version`
setting. Withdrawing consent removes it, or sets a value other than the current
version.
