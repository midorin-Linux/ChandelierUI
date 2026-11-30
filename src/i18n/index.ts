import i18next from "i18next"
import { initReactI18next } from "react-i18next"
import { defaultLanguage, defaultNS, resources } from "./resources.ts"

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: typeof defaultNS
    resources: (typeof resources)["en"]
  }
}

/**
 * The one i18next instance. It needs no DOM, so `src/lib` modules (and their
 * Node tests) can translate with it, and `useTranslation` finds it without a
 * provider. It starts in English until `applyLanguage` picks the user's language.
 */
export const i18n = i18next.createInstance().use(initReactI18next)

void i18n.init({
  resources,
  lng: defaultLanguage,
  fallbackLng: defaultLanguage,
  defaultNS,
  ns: Object.keys(resources[defaultLanguage]),
  // Resources are bundled, so initialization finishes before the first render.
  initAsync: false,
  // React escapes text itself.
  interpolation: { escapeValue: false },
})

// Components import these from here, so the instance above is always set up
// before they render, even outside the app (e.g. in tests).
export { Trans, useTranslation } from "react-i18next"
