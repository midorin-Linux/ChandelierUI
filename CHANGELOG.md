# Changelog

All notable changes to Chandelier UI will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-11-30

### Added

- **Japanese localization**: The whole UI is available in Japanese. Choose English, Japanese, or follow the system language under Settings → General → Language.
- **Noto Sans JP**: Japanese text is shown in Noto Sans JP instead of the system font.

### Changed

- Release notes are generated from commit messages instead of being written by hand.

## [0.1.1] - 2026-11-29

### Added

- **Markdown chat export**: Export the current branch of a chat as Markdown from its sidebar menu; the file is saved to the Downloads folder.
- **Analysis history and per-model comparison**: A History tab charts TTFT and output TPS over past attempts, and a per-model table shows attempts, error rate, and median/p95 TTFT and TPS.
- **Estimated cost**: Enter USD prices per 1M tokens per model to estimate the cost of each attempt.
- **Analysis export**: Save all attempts of a session as CSV or JSON to the Downloads folder.
- **Reasoning token estimate**: When the provider does not report reasoning tokens, Analysis shows a lower bound counted from streamed reasoning chunks.
- **Stall detection**: Flag attempts whose longest gap between chunks stands out.

### Changed

- **Easier-to-read Analysis**: Compare TTFT, latency, and output TPS with the session median for the same model; split the latency bar into stages; add a token breakdown with cache hit rate; suggest next steps for failed attempts; fold technical rows under "More details".

### Fixed

- User-cancelled attempts are no longer counted as errors or included in error and timeout rates.
- Removed inter-token latency and other Analysis rows that were never measured.
- Linux caption buttons and blurry dialog text.

## [0.1.0] - 2026-11-29

### Added

- **OpenAI-compatible chat streaming**: Real-time SSE streaming over the Chat Completions API with mid-stream cancellation and configurable response timeouts.
- **Reasoning display and effort control**: Collapsible thinking panel with elapsed thinking time and configurable `reasoning_effort` (`off`, `low`, `medium`, `high`, `xhigh`, `max`).
- **Provider presets and OS keyring storage**: Save, edit, and switch multiple OpenAI-compatible endpoints with automatic model discovery; API keys are stored in the OS keyring (Windows Credential Manager and Linux Secret Service) rather than plain text.
- **Per-session model settings and chat defaults**: Keep provider, model, reasoning effort, and system prompt per session, with configurable defaults for new chats.
- **Branching conversations**: Edit a sent message or regenerate an assistant reply to create branches in the session message tree and switch between them.
- **Persistent SQLite storage**: Store sessions, message trees, settings, and per-attempt analytics in a local SQLite database (`chandelier.db`).
- **Chat search and history sidebar**: Browse conversations grouped by date and search titles from a search dialog.
- **Inference analytics**: Inspect TTFT, TTFB, end-to-end latency, decode throughput, TPOT, connection/TCP/TLS waterfall timings, context utilization, and detailed completion error diagnostics (with API key redaction).
- **Rich message rendering**: Markdown (Streamdown), syntax-highlighted code blocks (Shiki), and math rendering (KaTeX).
- **Appearance customization**: Light, dark, and system themes alongside `Simple` and `Olive` base color palettes.
- **Desktop integration**: Custom frameless title bar, single-instance focus handling, persistent window position/size/maximized state, daily rotating log files, and an About section in Settings to locate bundled third-party license notices.
- **Release distribution**: Windows x64 (NSIS) and Linux x64 (`.deb`, `.rpm`) packages with bundled `THIRD_PARTY_LICENSES.txt` and `SHA256SUMS` verification files.

[Unreleased]: https://github.com/midorin-Linux/ChandelierUI/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/midorin-Linux/ChandelierUI/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/midorin-Linux/ChandelierUI/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/midorin-Linux/ChandelierUI/releases/tag/v0.1.0
