# Release Checklist & Procedure

Manual verification checklist and release steps for Chandelier UI releases. Complete every item before publishing a release on GitHub.

## 1. Pre-Release Checks

- [ ] CI is green on `master` (lint, tests, clippy, cargo-deny, workflow linters, and release build verification on `ubuntu-22.04` and `windows-latest`).
- [ ] `just version-check` passes (`package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` match the target version).
- [ ] `just migrations-check` passes (no published migration files were edited).
- [ ] `CHANGELOG.md` is updated with the final release date and accurate changes.
- [ ] Pull request titles merged since the previous tag read well to end users: release notes are generated from them (see [Release Notes](#7-release-notes)). The merge commit keeps the title a pull request had when it was merged, so give pull requests readable titles before merging.
- [ ] `.github/release-notes-template.md` is up to date (supported platforms, install steps, known limitations).
- [ ] The release notes preview in the summary of the `workflow_dispatch` dry run below looks right.
- [ ] Run a dry-run build via `workflow_dispatch` on `.github/workflows/release.yml` and download the generated installers and `THIRD_PARTY_LICENSES.txt` for manual testing below.

## 2. Clean-Environment Install & Uninstall

Test the downloaded artifacts on clean installations (fresh VMs or clean user accounts):

- [ ] **Windows 11 (x64, NSIS `.exe`)**
  - [ ] SmartScreen warning appears cleanly and can be bypassed via **More info → Run anyway** after verifying the hash.
  - [ ] Current-user installation completes without requiring administrator privileges.
  - [ ] App launches cleanly on first run (WebView2 bootstrapper works if WebView2 is absent).
  - [ ] Uninstaller removes the application cleanly from Apps & Features and the Start Menu.
- [ ] **Ubuntu 24.04 LTS (x64, `.deb`)**
  - [ ] Installs cleanly with `sudo apt install ./<package>.deb` and resolves runtime dependencies (`libwebkit2gtk-4.1-0`, `libgtk-3-0`, etc.).
  - [ ] App launches cleanly on first run from both desktop launcher and terminal.
  - [ ] Uninstalls cleanly with `sudo apt remove chandelier-ui`.
- [ ] **Fedora (latest supported release, x64, `.rpm`)**
  - [ ] Installs cleanly with `sudo dnf install ./<package>.rpm` and resolves runtime dependencies (`webkit2gtk4.1`, `gtk3`, `dbus-libs`).
  - [ ] App launches cleanly on first run from both desktop launcher and terminal.
  - [ ] Uninstalls cleanly with `sudo dnf remove chandelier-ui`.

## 3. Core Functional Verification

Verify on Windows 11, Ubuntu 24.04, and Fedora:

- [ ] **Provider presets & OS keyring**:
  - [ ] Add an OpenAI-compatible provider preset and save an API key.
  - [ ] Quit and relaunch the app; confirm the API key status still shows as saved and requests authenticate successfully.
  - [ ] (Linux) Verify behavior when the Secret Service daemon is locked or unavailable — a clear, actionable error message mentioning Secret Service (GNOME Keyring / KWallet) is shown and no plain-text fallback is written.
- [ ] **Chat & streaming**:
  - [ ] Stream a chat completion, verify real-time token rendering, and test cancelling mid-stream.
  - [ ] Verify reasoning/thinking panel and inference metrics in the Analysis sheet.
- [ ] **Session persistence**:
  - [ ] Create and rename sessions, restart the app, and confirm sessions and messages persist in `chandelier.db`.
- [ ] **Branching conversations**:
  - [ ] Edit a user message and regenerate an assistant reply to create branches; switch between branches and confirm state persists across restart.
- [ ] **Rich rendering**:
  - [ ] Verify Markdown tables/lists, syntax-highlighted fenced code blocks, and inline/display KaTeX math formulas render properly.

## 4. Window & Desktop Behavior

- [ ] **Custom frameless title bar**:
  - [ ] Minimize, maximize/restore, close, window dragging, and edge/corner resizing all work properly on Windows 11.
  - [ ] On Linux, verify minimize, maximize/restore, close, dragging, and resizing on **both Wayland and X11** sessions.
- [ ] **Single instance**:
  - [ ] Launching a second instance while the app is running focuses/restores the existing window instead of opening a duplicate window.
- [ ] **Window state restoration**:
  - [ ] Resize/move/maximize the window, close the app, relaunch, and verify the previous window state is restored.

## 5. Packaging & Compliance Checks

- [ ] `THIRD_PARTY_LICENSES.txt` is present inside the installed application on Windows, Ubuntu, and Fedora.
- [ ] Opening **Settings → General → About → Show file** reveals `THIRD_PARTY_LICENSES.txt` in the OS file manager on Windows, Ubuntu, and Fedora.
- [ ] `SHA256SUMS` matches every installer and `THIRD_PARTY_LICENSES.txt`:
  - [ ] Verified on Windows with `Get-FileHash`
  - [ ] Verified on Linux with `sha256sum -c SHA256SUMS`

## 6. Release Procedure

1. Complete Sections 1–5 above.
2. Make sure `master` contains the final release commit (including the updated `CHANGELOG.md` date) and all CI checks pass.
3. Create and push the annotated release tag from `master`:

   ```bash
   git checkout master
   git pull --ff-only
   git tag -a v0.1.0 -m "Release v0.1.0"
   git push origin v0.1.0
   ```

4. Monitor the **Release** GitHub Actions workflow triggered by the tag push until all jobs (`verify`, `build`, `create draft release`) succeed.
5. Open the newly created **draft** release on GitHub and verify:
   - The release body lists the expected changes, and every download link works.
   - The **Attestations** link opens the build provenance attestation.
   - All expected assets are attached: Windows NSIS `.exe`, Linux `.deb`, Linux `.rpm`, `THIRD_PARTY_LICENSES.txt`, and `SHA256SUMS`.
6. Click **Publish release** manually on GitHub.
7. Smoke-test downloading one installer and `SHA256SUMS` from the published release page and verifying the checksum.

## 7. Release Notes

The release body is generated by `scripts/generate-release-notes.mjs` from `.github/release-notes-template.md` and the commit messages since the previous `v*` tag:

- **What's new** lists one entry per merged pull request (its title and number) and one per commit pushed directly to `master`. Pull requests from `release/*` and `dependabot/*` branches are left out.
- **Details** (collapsed) lists the subjects of the commits in each pull request.
- Download links, checksums, and the build provenance attestation link follow.

Preview the notes locally before tagging (`--tag` is the version about to be released; the range ends at `HEAD` until the tag exists):

```bash
node scripts/generate-release-notes.mjs --tag v<version> --repo midorin-Linux/ChandelierUI
```

`docs/release-notes/v0.1.0.md` and `docs/release-notes/v0.1.1.md` are kept as the hand-written notes of those releases and are no longer used by the workflow.
