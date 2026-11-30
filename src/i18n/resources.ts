import en_analysis from "../locales/en/analysis.json" with { type: "json" }
import en_chat from "../locales/en/chat.json" with { type: "json" }
import en_common from "../locales/en/common.json" with { type: "json" }
import en_models from "../locales/en/models.json" with { type: "json" }
import en_provider from "../locales/en/provider.json" with { type: "json" }
import en_settings from "../locales/en/settings.json" with { type: "json" }

import ja_analysis from "../locales/ja/analysis.json" with { type: "json" }
import ja_chat from "../locales/ja/chat.json" with { type: "json" }
import ja_common from "../locales/ja/common.json" with { type: "json" }
import ja_models from "../locales/ja/models.json" with { type: "json" }
import ja_provider from "../locales/ja/provider.json" with { type: "json" }
import ja_settings from "../locales/ja/settings.json" with { type: "json" }

/** English is the source: every other language has the same namespaces and keys. */
const en = {
  common: en_common,
  chat: en_chat,
  models: en_models,
  provider: en_provider,
  settings: en_settings,
  analysis: en_analysis,
}
const ja = {
  common: ja_common,
  chat: ja_chat,
  models: ja_models,
  provider: ja_provider,
  settings: ja_settings,
  analysis: ja_analysis,
}

/**
 * To add a language: copy `src/locales/en` to `src/locales/<code>`, translate
 * it, import it here, and list it in `languages`. Plural keys follow each
 * language's own forms (Japanese has only `_other`), so the types don't
 * compare languages; `resources.test.ts` checks keys and placeholders instead.
 */
export const resources = { en, ja }

export type Language = keyof typeof resources

export const defaultLanguage: Language = "en"
export const defaultNS = "common"

/** Shown in the language picker, each in its own language. */
export const languages: readonly { code: Language; name: string }[] = [
  { code: "ja", name: "日本語" },
  { code: "en", name: "English" },
]
