import { useState } from "react"
import { useTranslation } from "@/src/i18n"
import { RotateCcwIcon } from "lucide-react"
import { Section } from "@/src/components/setting/GeneralSettings"
import { ApiKeyField } from "@/src/components/setting/provider/ApiKeyField"
import { Button } from "@/src/components/ui/button"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldSeparator,
  FieldTitle,
} from "@/src/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/src/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/src/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/src/components/ui/tabs"
import { isHttpUrl } from "@/src/lib/url"
import {
  BRAVE_KEY_ID,
  DEFAULT_FETCH_MAX_CHARS,
  isFetchMaxChars,
  isToolPolicy,
  MAX_FETCH_MAX_CHARS,
  MIN_FETCH_MAX_CHARS,
  setFetchMaxChars,
  setSearchProvider,
  setToolPolicy,
  setToolsEnabled,
  toolNames,
  toolPolicies,
  useSettingsStore,
  type SearchProvider,
} from "@/src/stores/settings"

/** Whether tools are offered, how each is approved, and where searches go. */
export function ToolSettings() {
  const { t } = useTranslation("settings")
  const enabled = useSettingsStore((s) => s.toolsEnabled)

  return (
    <div className="flex flex-col gap-8">
      <Section title={t("tools.title")} description={t("tools.description")}>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle id="tools-enabled-label">
              {t("tools.enabled.title")}
            </FieldTitle>
            <FieldDescription>
              {t("tools.enabled.description")}
            </FieldDescription>
          </FieldContent>
          <Tabs
            value={enabled ? "on" : "off"}
            onValueChange={(value) => setToolsEnabled(value === "on")}
          >
            <TabsList aria-labelledby="tools-enabled-label">
              <TabsTrigger value="off">{t("tools.enabled.off")}</TabsTrigger>
              <TabsTrigger value="on">{t("tools.enabled.on")}</TabsTrigger>
            </TabsList>
          </Tabs>
        </Field>
      </Section>

      <Section
        title={t("tools.approval.title")}
        description={t("tools.approval.description")}
      >
        {toolNames.map((tool) => (
          <PolicyField key={tool} tool={tool} />
        ))}
      </Section>

      <Section title={t("tools.search.title")}>
        <SearchProviderField />
      </Section>

      <Section title={t("tools.fetch.title")}>
        <FetchMaxCharsField />
      </Section>
    </div>
  )
}

function PolicyField({ tool }: { tool: (typeof toolNames)[number] }) {
  const { t } = useTranslation(["settings", "chat"])
  const policy = useSettingsStore((s) => s.toolPolicies[tool] ?? "ask")
  const labelId = `tool-policy-${tool}`
  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldTitle id={labelId}>{t(`chat:tools.name.${tool}`)}</FieldTitle>
        <FieldDescription>{t(`tools.approval.about.${tool}`)}</FieldDescription>
      </FieldContent>
      <Select
        value={policy}
        onValueChange={(value) =>
          isToolPolicy(value) && setToolPolicy(tool, value)
        }
      >
        <SelectTrigger aria-labelledby={labelId} className="w-44">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {toolPolicies.map((value) => (
            <SelectItem key={value} value={value}>
              {t(`tools.approval.policy.${value}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

type ProviderKind = "none" | "searxng" | "brave" | "builtin"
const isProviderKind = (value: string): value is ProviderKind =>
  ["none", "searxng", "brave", "builtin"].includes(value)

function SearchProviderField() {
  const { t } = useTranslation("settings")
  const provider = useSettingsStore((s) => s.searchProvider)
  // Local, so SearXNG stays chosen while its URL is not valid yet (nothing is saved then).
  const [kind, setKind] = useState<ProviderKind>(provider?.kind ?? "none")
  // The URL as typed; saved only while it is a valid http(s) URL.
  const [url, setUrl] = useState(
    provider?.kind === "searxng" ? provider.url : ""
  )
  // Not flagged while empty: the field has just been shown.
  const urlInvalid =
    kind === "searxng" && url.trim() !== "" && !isHttpUrl(url.trim())

  function choose(next: ProviderKind) {
    setKind(next)
    const value: SearchProvider =
      next === "brave"
        ? { kind: "brave" }
        : next === "searxng" && isHttpUrl(url.trim())
          ? { kind: "searxng", url: url.trim() }
          : null
    setSearchProvider(value)
  }

  return (
    <>
      <Field orientation="horizontal">
        <FieldContent>
          <FieldTitle id="search-provider-label">
            {t("tools.search.provider")}
          </FieldTitle>
          <FieldDescription>
            {t(
              kind === "none"
                ? "tools.search.noneHint"
                : "tools.search.providerHint"
            )}
          </FieldDescription>
        </FieldContent>
        <Select
          value={kind}
          onValueChange={(value) => isProviderKind(value) && choose(value)}
        >
          <SelectTrigger
            aria-labelledby="search-provider-label"
            className="w-56"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{t("tools.search.none")}</SelectItem>
            <SelectItem value="searxng">{t("tools.search.searxng")}</SelectItem>
            <SelectItem value="brave">{t("tools.search.brave")}</SelectItem>
            <SelectItem value="builtin" disabled>
              {t("tools.search.builtin")}
            </SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {kind === "searxng" && (
        <Field data-invalid={urlInvalid || undefined}>
          <FieldLabel htmlFor="searxng-url">
            {t("tools.search.searxngUrl")}
          </FieldLabel>
          <InputGroup>
            <InputGroupInput
              id="searxng-url"
              type="url"
              spellCheck={false}
              placeholder="http://127.0.0.1:8888"
              aria-invalid={urlInvalid || undefined}
              aria-describedby="searxng-url-hint"
              value={url}
              onChange={(event) => {
                setUrl(event.target.value)
                const next = event.target.value.trim()
                setSearchProvider(
                  isHttpUrl(next) ? { kind: "searxng", url: next } : null,
                  true
                )
              }}
            />
          </InputGroup>
          {urlInvalid ? (
            <FieldError id="searxng-url-hint">
              {t("tools.search.searxngInvalid")}
            </FieldError>
          ) : (
            <FieldDescription id="searxng-url-hint">
              {t("tools.search.searxngHint")}
            </FieldDescription>
          )}
        </Field>
      )}
      {kind === "brave" && (
        <>
          <FieldSeparator />
          <ApiKeyField providerId={BRAVE_KEY_ID} onChanged={() => {}} />
        </>
      )}
    </>
  )
}

/** Saved only when valid; an invalid entry is explained, and dropped on blur. */
function FetchMaxCharsField() {
  const { t } = useTranslation("settings")
  const fetchMaxChars = useSettingsStore((s) => s.fetchMaxChars)
  const [draft, setDraft] = useState(String(fetchMaxChars))
  const invalid = !isFetchMaxChars(Number(draft))

  return (
    <Field orientation="horizontal" data-invalid={invalid || undefined}>
      <FieldContent>
        <FieldLabel htmlFor="fetch-max-chars">
          {t("tools.fetch.label")}
        </FieldLabel>
        <FieldDescription id="fetch-max-chars-hint">
          {t("tools.fetch.description")}
        </FieldDescription>
        {invalid && (
          <FieldError id="fetch-max-chars-error">
            {t("tools.fetch.invalid", {
              min: MIN_FETCH_MAX_CHARS,
              max: MAX_FETCH_MAX_CHARS,
            })}
          </FieldError>
        )}
      </FieldContent>
      <div className="flex shrink-0 items-center gap-1">
        {fetchMaxChars !== DEFAULT_FETCH_MAX_CHARS && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("tools.fetch.reset", {
              chars: DEFAULT_FETCH_MAX_CHARS,
            })}
            title={t("tools.fetch.reset", { chars: DEFAULT_FETCH_MAX_CHARS })}
            onClick={() => {
              setFetchMaxChars(DEFAULT_FETCH_MAX_CHARS)
              setDraft(String(DEFAULT_FETCH_MAX_CHARS))
            }}
          >
            <RotateCcwIcon />
          </Button>
        )}
        <InputGroup className="w-40">
          <InputGroupInput
            id="fetch-max-chars"
            type="number"
            inputMode="numeric"
            min={MIN_FETCH_MAX_CHARS}
            max={MAX_FETCH_MAX_CHARS}
            step={1000}
            aria-invalid={invalid || undefined}
            aria-describedby={
              invalid
                ? "fetch-max-chars-hint fetch-max-chars-error"
                : "fetch-max-chars-hint"
            }
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value)
              const next = Number(event.target.value)
              if (event.target.value.trim() && isFetchMaxChars(next))
                setFetchMaxChars(next)
            }}
            onBlur={() =>
              setDraft(String(useSettingsStore.getState().fetchMaxChars))
            }
          />
          <InputGroupAddon align="inline-end">
            <InputGroupText>{t("tools.fetch.unit")}</InputGroupText>
          </InputGroupAddon>
        </InputGroup>
      </div>
    </Field>
  )
}
