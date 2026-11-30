import { i18n } from "./index.ts"
import {
  isLanguagePreference,
  resolveLanguage,
  type LanguagePreference,
} from "./language.ts"

// A copy of the saved setting, read synchronously so the first render is
// already in the right language (settings arrive over IPC later).
const STORAGE_KEY = "ui-language"

export function readStoredLanguage(): LanguagePreference {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    return isLanguagePreference(saved) ? saved : "system"
  } catch {
    return "system"
  }
}

let current: LanguagePreference = "system"

/** Switches the UI to `preference` and remembers it for the next launch. */
export function applyLanguage(preference: LanguagePreference) {
  current = preference
  try {
    localStorage.setItem(STORAGE_KEY, preference)
  } catch {
    // Blocked storage: the setting still comes back from the settings file.
  }
  const language = resolveLanguage(preference, navigator.languages)
  document.documentElement.lang = language
  if (i18n.language !== language) void i18n.changeLanguage(language)
}

// Following the system means following it when it changes, too.
window.addEventListener("languagechange", () => {
  if (current === "system") applyLanguage("system")
})
