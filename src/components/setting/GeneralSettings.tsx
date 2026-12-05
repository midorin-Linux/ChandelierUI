import { useEffect, useState } from "react"
import { useTranslation } from "@/src/i18n"
import { getVersion } from "@tauri-apps/api/app"
import { ChevronsUpDownIcon, FolderOpenIcon, RotateCcwIcon } from "lucide-react"
import { EffortPicker } from "@/src/components/EffortPicker"
import { ModelBrowser } from "@/src/components/ModelBrowser"
import { useTheme } from "@/src/components/ThemeProvider"
import {
  baseColorOptions,
  isBaseColor,
  isTheme,
  themeOptions,
} from "@/src/components/themeOptions"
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
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/src/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/src/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/src/components/ui/tabs"
import { Textarea } from "@/src/components/ui/textarea"
import { isLanguagePreference } from "@/src/i18n/language"
import { languages } from "@/src/i18n/resources"
import { desktop, revealThirdPartyLicenses } from "@/src/lib/api"
import { providerModelsView } from "@/src/lib/models"
import { errorMessage } from "@/src/lib/utils"
import { presetLabel } from "@/src/stores/chat"
import { useModelsStore } from "@/src/stores/models"
import {
  DEFAULT_TIMEOUT_SECS,
  isTimeoutSecs,
  MAX_TIMEOUT_SECS,
  setDefaults,
  setLanguage,
  setTimeoutSecs,
  useSettingsStore,
} from "@/src/stores/settings"
import type { ReactNode } from "react"

export function Section({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h3 className="text-base font-semibold">{title}</h3>
        {description && (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {children}
    </section>
  )
}

export function GeneralSettings() {
  const { t } = useTranslation(["settings", "common"])
  const { theme, setTheme, baseColor, setBaseColor } = useTheme()

  return (
    <div className="flex flex-col gap-8">
      <Section title={t("appearance")}>
        <LanguageField />
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle id="theme-label">{t("common:theme.label")}</FieldTitle>
            <FieldDescription>{t("theme.description")}</FieldDescription>
          </FieldContent>
          <Tabs
            value={theme}
            onValueChange={(value) => isTheme(value) && setTheme(value)}
          >
            <TabsList aria-labelledby="theme-label">
              {themeOptions.map(({ value, icon: Icon }) => (
                <TabsTrigger key={value} value={value}>
                  <Icon />
                  {t(`common:theme.${value}`)}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle id="base-color-label">
              {t("baseColor.title")}
            </FieldTitle>
            <FieldDescription>{t("baseColor.description")}</FieldDescription>
          </FieldContent>
          <Tabs
            value={baseColor}
            onValueChange={(value) => isBaseColor(value) && setBaseColor(value)}
          >
            <TabsList aria-labelledby="base-color-label">
              {baseColorOptions.map(({ value }) => (
                <TabsTrigger key={value} value={value}>
                  {t(`common:baseColor.${value}`)}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </Field>
      </Section>

      <Section title={t("advanced")}>
        <TimeoutField />
      </Section>

      <AboutSection />
    </div>
  )
}

function LanguageField() {
  const { t } = useTranslation("settings")
  const language = useSettingsStore((s) => s.language)
  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldTitle id="language-label">{t("language.title")}</FieldTitle>
        <FieldDescription>{t("language.description")}</FieldDescription>
      </FieldContent>
      <Select
        value={language}
        onValueChange={(value) =>
          isLanguagePreference(value) && setLanguage(value)
        }
      >
        <SelectTrigger aria-labelledby="language-label" className="w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="system">{t("language.system")}</SelectItem>
          {languages.map(({ code, name }) => (
            <SelectItem key={code} value={code} lang={code}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}

function AboutSection() {
  const { t } = useTranslation("settings")
  const [version, setVersion] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!desktop) return
    let active = true
    void getVersion()
      .then((value) => {
        if (active) setVersion(value)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  async function showLicenses() {
    setError(null)
    setBusy(true)
    try {
      await revealThirdPartyLicenses()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title={t("about.title")}>
      <Field orientation="horizontal">
        <FieldContent>
          <FieldTitle>Chandelier UI</FieldTitle>
          <FieldDescription>
            {version
              ? t("about.versionAndLicense", { version })
              : t("about.license")}
          </FieldDescription>
        </FieldContent>
      </Field>
      <Field
        orientation="horizontal"
        data-invalid={error !== null || undefined}
      >
        <FieldContent>
          <FieldTitle>{t("about.licensesTitle")}</FieldTitle>
          <FieldDescription>{t("about.licensesDescription")}</FieldDescription>
          {error && <FieldError>{error}</FieldError>}
        </FieldContent>
        <Button
          variant="outline"
          disabled={!desktop || busy}
          onClick={() => void showLicenses()}
        >
          <FolderOpenIcon />
          {t("about.showFile")}
        </Button>
      </Field>
    </Section>
  )
}

/** What a new chat starts with. */
export function ChatDefaults() {
  const { t } = useTranslation("settings")
  const defaults = useSettingsStore((s) => s.defaults)

  return (
    <div className="flex flex-col gap-8">
      <Section
        title={t("newChat.title")}
        description={t("newChat.description")}
      >
        <DefaultModel />
        <FieldSeparator />
        <Field>
          <FieldTitle id="default-effort-label">
            {t("newChat.effort")}
          </FieldTitle>
          <EffortPicker
            value={defaults.effort}
            onChange={(effort) => setDefaults({ effort })}
            labelledBy="default-effort-label"
            hintId="default-effort-hint"
          />
        </Field>
        <FieldSeparator />
        <Field>
          <FieldLabel htmlFor="default-system-prompt">
            {t("newChat.systemPrompt")}
          </FieldLabel>
          <Textarea
            id="default-system-prompt"
            placeholder={t("newChat.systemPromptPlaceholder")}
            value={defaults.systemPrompt}
            onChange={(e) => setDefaults({ systemPrompt: e.target.value })}
          />
        </Field>
      </Section>
    </div>
  )
}

/** Saved only when valid; an invalid entry is explained, and dropped on blur. */
function TimeoutField() {
  const { t } = useTranslation("settings")
  const timeoutSecs = useSettingsStore((s) => s.timeoutSecs)
  // Text, so the field can be empty while typing.
  const [draft, setDraft] = useState(String(timeoutSecs))
  const value = Number(draft)
  const invalid = !isTimeoutSecs(value)

  return (
    <Field orientation="horizontal" data-invalid={invalid || undefined}>
      <FieldContent>
        <FieldLabel htmlFor="response-timeout">{t("timeout.label")}</FieldLabel>
        <FieldDescription id="response-timeout-hint">
          {t("timeout.description")}
        </FieldDescription>
        {invalid && (
          <FieldError id="response-timeout-error">
            {t("timeout.invalid", { max: MAX_TIMEOUT_SECS })}
          </FieldError>
        )}
      </FieldContent>
      <div className="flex shrink-0 items-center gap-1">
        {timeoutSecs !== DEFAULT_TIMEOUT_SECS && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("timeout.reset", { seconds: DEFAULT_TIMEOUT_SECS })}
            title={t("timeout.reset", { seconds: DEFAULT_TIMEOUT_SECS })}
            onClick={() => {
              setTimeoutSecs(DEFAULT_TIMEOUT_SECS)
              setDraft(String(DEFAULT_TIMEOUT_SECS))
            }}
          >
            <RotateCcwIcon />
          </Button>
        )}
        <InputGroup className="w-32">
          <InputGroupInput
            id="response-timeout"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_TIMEOUT_SECS}
            aria-invalid={invalid || undefined}
            aria-describedby={
              invalid
                ? "response-timeout-hint response-timeout-error"
                : "response-timeout-hint"
            }
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              const next = Number(e.target.value)
              if (e.target.value.trim() && isTimeoutSecs(next))
                setTimeoutSecs(next)
            }}
            onBlur={() =>
              setDraft(String(useSettingsStore.getState().timeoutSecs))
            }
          />
          <InputGroupAddon align="inline-end">
            <InputGroupText>{t("timeout.unit")}</InputGroupText>
          </InputGroupAddon>
        </InputGroup>
      </div>
    </Field>
  )
}

/** The default model is a provider and one of its models, picked together. */
function DefaultModel() {
  const { t } = useTranslation("settings")
  const defaults = useSettingsStore((s) => s.defaults)
  const presets = useSettingsStore((s) => s.presets)
  const lists = useModelsStore()
  const [open, setOpen] = useState(false)
  const preset = defaults.model
    ? presets.find((p) => p.id === defaults.providerId)
    : undefined
  const view = preset ? providerModelsView(lists, preset) : null
  // Kept while the list is loading or lacks it; the provider may list it again.
  const missing =
    view !== null &&
    !view.loading &&
    !view.models.some((model) => model.id === defaults.model)

  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldTitle id="default-model-label">
          {t("defaultModel.title")}
        </FieldTitle>
        <FieldDescription>
          {t(missing ? "defaultModel.missing" : "defaultModel.unsetHint")}
        </FieldDescription>
      </FieldContent>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            aria-labelledby="default-model-label default-model-value"
            className="h-auto max-w-72 min-w-48 justify-between py-1.5 text-left"
          >
            <span id="default-model-value" className="flex min-w-0 flex-col">
              <span className="truncate">
                {defaults.model || t("defaultModel.current")}
              </span>
              {defaults.model && (
                <span className="truncate text-xs font-normal text-muted-foreground">
                  {preset
                    ? presetLabel(preset)
                    : t("defaultModel.unknownProvider")}
                </span>
              )}
            </span>
            <ChevronsUpDownIcon className="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="flex w-96 flex-col gap-1 p-2">
          <Button
            variant={defaults.model ? "ghost" : "secondary"}
            size="sm"
            className="justify-start"
            onClick={() => {
              setDefaults({ model: "" })
              setOpen(false)
            }}
          >
            {t("defaultModel.keepCurrent")}
          </Button>
          <ModelBrowser
            className="max-h-80"
            presets={presets}
            selected={
              defaults.model
                ? { providerId: defaults.providerId, model: defaults.model }
                : null
            }
            onSelect={(providerId, model) => {
              setDefaults({ providerId, model })
              setOpen(false)
            }}
            focusSearch
          />
        </PopoverContent>
      </Popover>
    </Field>
  )
}
