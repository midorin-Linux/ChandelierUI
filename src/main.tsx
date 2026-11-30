import React from "react"
import ReactDOM from "react-dom/client"
import { getCurrentWindow } from "@tauri-apps/api/window"
import App from "@/src/App"
import { applyLanguage } from "@/src/i18n/apply"
import { desktop, settingsWriter } from "@/src/lib/api"
import { session } from "@/src/stores/chat"
import { useSettingsStore } from "@/src/stores/settings"

// Before the first render, from the local copy of the setting.
applyLanguage(useSettingsStore.getState().language)

// One handler, so the window closes only after both writes land.
// It must not reject, or the window would stay open.
if (desktop) {
  void getCurrentWindow().onCloseRequested(async () => {
    await Promise.all([
      settingsWriter.flush(),
      session
        .flush()
        .catch((cause) =>
          console.error("Could not save before closing", cause)
        ),
    ])
  })
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
