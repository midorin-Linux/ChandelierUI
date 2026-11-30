import { defaultLanguage, languages, type Language } from "./resources.ts"

/** What the user picked: a language, or whatever the system uses. */
export type LanguagePreference = "system" | Language

export const isLanguagePreference = (
  value: unknown
): value is LanguagePreference =>
  value === "system" || languages.some(({ code }) => code === value)

/**
 * The supported language for `preference`. "system" takes the first of
 * `systemLanguages` (BCP 47 tags, most preferred first) that matches exactly
 * or by its primary subtag, e.g. "ja-JP" → "ja".
 */
export function resolveLanguage(
  preference: LanguagePreference,
  systemLanguages: readonly string[]
): Language {
  if (preference !== "system") return preference
  for (const tag of systemLanguages) {
    const lower = tag.toLowerCase()
    const match =
      languages.find(({ code }) => code.toLowerCase() === lower) ??
      languages.find(({ code }) => code.toLowerCase() === lower.split("-")[0])
    if (match) return match.code
  }
  return defaultLanguage
}
