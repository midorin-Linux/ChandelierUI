A desktop AI chat app that works with local LLM servers (llama.cpp, Ollama, vLLM, …) and any OpenAI-compatible API.

### What's new

{{CHANGES}}

<details>
<summary>Details</summary>

{{DETAILS}}

{{FULL_CHANGELOG}}

</details>

---

**Website:**

- https://suwako.me

{{ATTESTATIONS}}**Windows:**

- [Windows 10 / 11 (x64) — Installer](https://github.com/{{REPO}}/releases/download/{{TAG}}/ChandelierUI_{{VERSION}}_x64-setup.exe)

**Linux:**

- [Ubuntu / Debian (x64) — .deb](https://github.com/{{REPO}}/releases/download/{{TAG}}/chandelier-ui_{{VERSION}}_amd64.deb)
- [Fedora (x64) — .rpm](https://github.com/{{REPO}}/releases/download/{{TAG}}/chandelier-ui-{{VERSION}}-1.x86_64.rpm)

**macOS:**

- Not available yet

**Checksums & licenses:**

- [SHA256SUMS](https://github.com/{{REPO}}/releases/download/{{TAG}}/SHA256SUMS)
- [THIRD_PARTY_LICENSES.txt](https://github.com/{{REPO}}/releases/download/{{TAG}}/THIRD_PARTY_LICENSES.txt)

---

<details>
<summary>How to install</summary>

### Windows

1. Download the **Installer** above and run it.
2. If you see **"Windows protected your PC"**, click **More info**, then **Run anyway**. This appears because the installer is not code-signed yet. (Optional: check the file against `SHA256SUMS` first; see "Verifying downloads" below.)
3. If Microsoft Edge WebView2 is missing, the installer downloads it automatically.

### Ubuntu / Debian

```bash
sudo apt install ./chandelier-ui_{{VERSION}}_amd64.deb
```

### Fedora

```bash
sudo dnf install ./chandelier-ui-{{VERSION}}-1.x86_64.rpm
```

### Updating

Install the new version over the old one. Your chats and saved API keys are kept.

</details>

<details>
<summary>Troubleshooting (Linux)</summary>

- **API keys cannot be saved**: a keyring service such as GNOME Keyring or KWallet must be running and unlocked. Chandelier UI never stores keys in plain text.
- **Blank white window on NVIDIA GPUs**: start the app with

  ```bash
  WEBKIT_DISABLE_DMABUF_RENDERER=1 chandelier-ui
  ```

</details>

<details>
<summary>Verifying downloads</summary>

Windows (PowerShell):

```powershell
Get-FileHash ".\ChandelierUI_{{VERSION}}_x64-setup.exe" -Algorithm SHA256
Get-Content .\SHA256SUMS
```

Linux (in the folder with the downloaded files):

```bash
sha256sum -c --ignore-missing SHA256SUMS
```

Build provenance can be checked with the GitHub CLI:

```bash
gh attestation verify <file> --repo {{REPO}}
```

</details>

<details>
<summary>Known limitations</summary>

- Chats can be exported only as Markdown; importing is not supported yet.
- Only the Chat Completions API is supported (no Open Responses API yet).
- No macOS build.

</details>
