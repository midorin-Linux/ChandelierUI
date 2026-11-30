import analysis from "../locales/en/analysis.json" with { type: "json" }
import chat from "../locales/en/chat.json" with { type: "json" }
import common from "../locales/en/common.json" with { type: "json" }
import models from "../locales/en/models.json" with { type: "json" }
import provider from "../locales/en/provider.json" with { type: "json" }
import settings from "../locales/en/settings.json" with { type: "json" }

/** English is the source: every other language has the same namespaces and keys. */
const en = { common, chat, models, provider, settings, analysis }

/**
 * To add a language: copy `src/locales/en` to `src/locales/<code>`, translate
 * it, import it here, and list it in `languages`. Plural keys follow each
 * language's own forms (Japanese has only `_other`), so the types don't
 * compare languages; `resources.test.ts` checks keys and placeholders instead.
 */
export const resources = { en }

export type Language = keyof typeof resources

export const defaultLanguage: Language = "en"
export const defaultNS = "common"

/** Shown in the language picker, each in its own language. */
export const languages: readonly { code: Language; name: string }[] = [
  { code: "en", name: "English" },
]
