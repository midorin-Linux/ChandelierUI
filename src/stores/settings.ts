import { create } from "zustand"
import { applyLanguage, readStoredLanguage } from "@/src/i18n/apply"
import {
  isLanguagePreference,
  type LanguagePreference,
} from "@/src/i18n/language"
import type { ModelPrice } from "@/src/lib/analysis"
import { settingsWriter, storage } from "@/src/lib/api"
import { migrate } from "@/src/lib/providerPresets"
import {
  efforts,
  type ProviderPreset,
  type SessionDefaults,
} from "@/src/types/chat"

const SETTING_BASE_URL = "provider.base_url" // legacy single URL, read for migration only
const SETTING_PRESETS = "provider.presets"
const SETTING_ACTIVE_ID = "provider.active_id"
const SETTING_LAST_SESSION = "ui.last_session_id"
const SETTING_DEFAULT_EFFORT = "session.default_effort"
const SETTING_DEFAULT_MODEL = "session.default_model"
const SETTING_DEFAULT_PROMPT = "session.default_system_prompt"
const SETTING_TIMEOUT = "chat.timeout_secs" // read by the backend
const SETTING_MODEL_PRICES = "analysis.model_prices"
const SETTING_LANGUAGE = "ui.language"
// The tool settings are read by the backend; see `commands::tools` and `approval`.
const SETTING_TOOLS_ENABLED = "tools.enabled"
const SETTING_TOOL_POLICIES = "tools.approval"
const SETTING_FETCH_MAX_CHARS = "tools.fetch_max_chars"
const SETTING_SEARCH_PROVIDER = "search.provider"

export const toolNames = [
  "get_current_time",
  "web_fetch",
  "web_search",
] as const
export type ToolName = (typeof toolNames)[number]
export const toolPolicies = ["allow", "ask", "deny"] as const
export type ToolPolicy = (typeof toolPolicies)[number]
export const isToolPolicy = (value: unknown): value is ToolPolicy =>
  toolPolicies.includes(value as ToolPolicy)

/** Where `web_search` sends queries; the built-in SearXNG is not bundled yet. */
export type SearchProvider =
  { kind: "searxng"; url: string } | { kind: "brave" } | null

/** The keyring account of the Brave Search API key (never a chat provider id). */
export const BRAVE_KEY_ID = "search:brave"

function readSearchProvider(value: unknown): SearchProvider {
  if (typeof value !== "object" || value === null) return null
  const { kind, url } = value as { kind?: unknown; url?: unknown }
  if (kind === "brave") return { kind }
  if (kind === "searxng" && typeof url === "string") return { kind, url }
  return null
}

function readPolicies(value: unknown): Partial<Record<ToolName, ToolPolicy>> {
  if (typeof value !== "object" || value === null) return {}
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [ToolName, ToolPolicy] =>
        (toolNames as readonly string[]).includes(entry[0]) &&
        isToolPolicy(entry[1])
    )
  )
}

// Keep in step with `DEFAULT_OUTPUT_CHARS` and `OUTPUT_CHARS_RANGE` in the backend.
export const DEFAULT_FETCH_MAX_CHARS = 12_000
export const MIN_FETCH_MAX_CHARS = 1_000
export const MAX_FETCH_MAX_CHARS = 200_000
export const isFetchMaxChars = (value: unknown): value is number =>
  Number.isInteger(value) &&
  (value as number) >= MIN_FETCH_MAX_CHARS &&
  (value as number) <= MAX_FETCH_MAX_CHARS

const isPrice = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0

/** Keeps only well-formed `{ model: { input, output } }` entries. */
function readPrices(value: unknown): Record<string, ModelPrice> {
  if (typeof value !== "object" || value === null) return {}
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, ModelPrice] =>
        isPrice(entry[1]?.input) && isPrice(entry[1]?.output)
    )
  )
}

// Keep in step with the backend's default and accepted range.
export const DEFAULT_TIMEOUT_SECS = 120
export const MAX_TIMEOUT_SECS = 3600
export const isTimeoutSecs = (value: unknown): value is number =>
  Number.isInteger(value) &&
  (value as number) >= 1 &&
  (value as number) <= MAX_TIMEOUT_SECS

interface SettingsState {
  /** False until the first read finishes; nothing below is meaningful before that. */
  loaded: boolean
  presets: ProviderPreset[]
  defaults: SessionDefaults
  /** Longest silence allowed from the provider during a reply, in seconds. */
  timeoutSecs: number
  /** The session to reopen on launch. */
  lastSessionId: string | null
  /** User-entered USD per 1M tokens, by model ID, for cost estimates. */
  modelPrices: Record<string, ModelPrice>
  /** The UI language; "system" follows the OS. */
  language: LanguagePreference
  /** Whether the model is offered tools at all; off by default. */
  toolsEnabled: boolean
  /** Per tool; a tool without an entry asks every time. */
  toolPolicies: Partial<Record<ToolName, ToolPolicy>>
  /** Characters of a fetched page handed to the model. */
  fetchMaxChars: number
  searchProvider: SearchProvider
}

/** The single source of truth for persisted settings. Actions below update it and save. */
export const useSettingsStore = create<SettingsState>(() => ({
  loaded: false,
  presets: [],
  defaults: { providerId: null, effort: "off", model: "", systemPrompt: "" },
  timeoutSecs: DEFAULT_TIMEOUT_SECS,
  lastSessionId: null,
  modelPrices: {},
  language: readStoredLanguage(),
  toolsEnabled: false,
  toolPolicies: {},
  fetchMaxChars: DEFAULT_FETCH_MAX_CHARS,
  searchProvider: null,
}))

const set = useSettingsStore.setState
const get = useSettingsStore.getState
const str = (value: unknown) => (typeof value === "string" ? value : "")

let loading: Promise<void> | null = null

/** Reads settings once; later calls return the same promise. A failed read starts from empty. */
export function loadSettings() {
  loading ??= storage
    .getSettings()
    .catch((cause) => {
      console.error("Could not read settings", cause)
      return {} as Record<string, unknown>
    })
    .then((saved) => {
      const presets = migrate(saved[SETTING_PRESETS], saved[SETTING_BASE_URL])
      const providerId =
        presets.find((p) => p.id === saved[SETTING_ACTIVE_ID])?.id ??
        presets[0]?.id ??
        null
      set({
        loaded: true,
        presets,
        defaults: {
          providerId,
          effort:
            efforts.find((e) => e === saved[SETTING_DEFAULT_EFFORT]) ?? "off",
          model: str(saved[SETTING_DEFAULT_MODEL]),
          systemPrompt: str(saved[SETTING_DEFAULT_PROMPT]),
        },
        timeoutSecs: isTimeoutSecs(saved[SETTING_TIMEOUT])
          ? saved[SETTING_TIMEOUT]
          : DEFAULT_TIMEOUT_SECS,
        lastSessionId: str(saved[SETTING_LAST_SESSION]) || null,
        modelPrices: readPrices(saved[SETTING_MODEL_PRICES]),
        toolsEnabled: saved[SETTING_TOOLS_ENABLED] === true,
        toolPolicies: readPolicies(saved[SETTING_TOOL_POLICIES]),
        fetchMaxChars: isFetchMaxChars(saved[SETTING_FETCH_MAX_CHARS])
          ? saved[SETTING_FETCH_MAX_CHARS]
          : DEFAULT_FETCH_MAX_CHARS,
        searchProvider: readSearchProvider(saved[SETTING_SEARCH_PROVIDER]),
      })
      // The saved setting wins over the local copy the first render used.
      const language = saved[SETTING_LANGUAGE]
      if (isLanguagePreference(language) && language !== get().language) {
        set({ language })
        applyLanguage(language)
      }
      // A migrated legacy URL gets its generated id saved right away,
      // because the API key is stored under that id.
      if (!Array.isArray(saved[SETTING_PRESETS]) && presets.length > 0) {
        settingsWriter.set(SETTING_PRESETS, presets)
        settingsWriter.set(SETTING_ACTIVE_ID, providerId)
      }
    })
  return loading
}

/** `debounced` is for names typed key by key. */
export function setPresets(presets: ProviderPreset[], debounced = false) {
  set({ presets })
  if (debounced) settingsWriter.setDebounced(SETTING_PRESETS, presets)
  else settingsWriter.set(SETTING_PRESETS, presets)
}

export function setDefaults(patch: Partial<SessionDefaults>) {
  const prev = get().defaults
  const next = { ...prev, ...patch }
  set({ defaults: next })
  if (next.providerId !== prev.providerId)
    settingsWriter.set(SETTING_ACTIVE_ID, next.providerId)
  if (next.effort !== prev.effort)
    settingsWriter.set(SETTING_DEFAULT_EFFORT, next.effort)
  if (next.model !== prev.model)
    settingsWriter.set(SETTING_DEFAULT_MODEL, next.model)
  // Typed key by key, so saved once typing pauses.
  if (next.systemPrompt !== prev.systemPrompt)
    settingsWriter.setDebounced(SETTING_DEFAULT_PROMPT, next.systemPrompt)
}

export function setTimeoutSecs(timeoutSecs: number) {
  set({ timeoutSecs })
  settingsWriter.setDebounced(SETTING_TIMEOUT, timeoutSecs)
}

/** `null` forgets the model's price. Typed digit by digit, so saved once typing pauses. */
export function setModelPrice(model: string, price: ModelPrice | null) {
  const modelPrices = { ...get().modelPrices }
  if (price) modelPrices[model] = price
  else delete modelPrices[model]
  set({ modelPrices })
  settingsWriter.setDebounced(SETTING_MODEL_PRICES, modelPrices)
}

export function setLastSessionId(id: string | null) {
  set({ lastSessionId: id })
  settingsWriter.set(SETTING_LAST_SESSION, id)
}

export function setLanguage(language: LanguagePreference) {
  set({ language })
  applyLanguage(language)
  settingsWriter.set(SETTING_LANGUAGE, language)
}

export function setToolsEnabled(toolsEnabled: boolean) {
  set({ toolsEnabled })
  settingsWriter.set(SETTING_TOOLS_ENABLED, toolsEnabled)
}

export function setToolPolicy(tool: ToolName, policy: ToolPolicy) {
  const toolPolicies = { ...get().toolPolicies, [tool]: policy }
  set({ toolPolicies })
  settingsWriter.set(SETTING_TOOL_POLICIES, toolPolicies)
}

/** Typed digit by digit, so saved once typing pauses. */
export function setFetchMaxChars(fetchMaxChars: number) {
  set({ fetchMaxChars })
  settingsWriter.setDebounced(SETTING_FETCH_MAX_CHARS, fetchMaxChars)
}

/** `debounced` is for a URL typed key by key. */
export function setSearchProvider(
  searchProvider: SearchProvider,
  debounced = false
) {
  set({ searchProvider })
  if (debounced)
    settingsWriter.setDebounced(SETTING_SEARCH_PROVIDER, searchProvider)
  else settingsWriter.set(SETTING_SEARCH_PROVIDER, searchProvider)
}
