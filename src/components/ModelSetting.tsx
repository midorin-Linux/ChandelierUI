import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/src/components/ui/field"
import {
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/src/components/ui/dialog"
import { Button } from "@/src/components/ui/button"
import { ScrollArea } from "@/src/components/ui/scroll-area"
import { SettingsIcon } from "lucide-react"
import type { ReactNode } from "react"
import { Trans, useTranslation } from "@/src/i18n"
import { ModelBrowser } from "@/src/components/ModelBrowser"
import { EffortPicker } from "@/src/components/EffortPicker"
import { Textarea } from "@/src/components/ui/textarea"
import { useSettingsStore } from "@/src/stores/settings"
import { openSettings } from "@/src/stores/settingsDialog"
import {
  selectModel,
  setEffort,
  setSystemPrompt,
  useChatContext,
  useSession,
} from "@/src/stores/chat"

/** The "Chat defaults" link inside a translated sentence. */
function DefaultsLink({ children }: { children?: ReactNode }) {
  return (
    <DialogClose asChild>
      <Button
        variant="link"
        className="h-auto p-0 font-normal"
        onClick={() => openSettings("defaults")}
      >
        {children}
      </Button>
    </DialogClose>
  )
}

export function ModelSetting() {
  const { t } = useTranslation(["models", "chat"])
  const {
    providerId,
    providerName,
    models,
    modelsLoading,
    modelsStatus,
    selectedModel,
  } = useChatContext()
  const presets = useSettingsStore((s) => s.presets)
  const selectedEffort = useSession((s) => s.data.reasoning_effort)
  const systemPrompt = useSession((s) => s.data.system_prompt)
  return (
    <DialogContent className="flex h-[min(52rem,calc(100dvh-2rem))] w-[min(76rem,calc(100%-2rem))] flex-col overflow-hidden sm:max-w-none">
      <header className="border-b px-4 py-4 pr-14">
        <DialogTitle className="text-lg font-semibold">
          {t("dialog.title")}
        </DialogTitle>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
        <section
          aria-label={t("dialog.models")}
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 border-b py-3 pr-3 pl-1 md:w-2/5 md:flex-none md:border-r md:border-b-0"
        >
          <ModelBrowser
            className="flex-1"
            presets={presets}
            selected={providerId ? { providerId, model: selectedModel } : null}
            onSelect={selectModel}
            focusSearch
          />
          {(presets.length === 0 || !modelsLoading) && models.length === 0 && (
            <p role="status" className="px-1 text-sm text-muted-foreground">
              {modelsStatus}
            </p>
          )}
          <DialogClose asChild>
            <Button
              variant={presets.length === 0 ? "default" : "outline"}
              size="sm"
              onClick={() => openSettings("provider")}
            >
              <SettingsIcon />
              {t("dialog.manageProviders")}
            </Button>
          </DialogClose>
        </section>
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col justify-between">
            <ScrollArea className="min-h-0 flex-1">
              <Field className="pt-2 pl-4">
                <FieldSet>
                  <FieldLegend className="flex flex-col gap-0.5">
                    <span className="truncate">
                      {selectedModel || t("chat:composer.selectModel")}
                    </span>
                    {providerName && (
                      <span className="text-xs font-normal text-muted-foreground">
                        {providerName}
                      </span>
                    )}
                  </FieldLegend>
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="system-prompt">
                        {t("dialog.systemPrompt")}
                      </FieldLabel>
                      <FieldDescription id="system-prompt-hint">
                        <Trans
                          t={t}
                          i18nKey="dialog.systemPromptHint"
                          components={{ link: <DefaultsLink /> }}
                        />
                      </FieldDescription>
                      <Textarea
                        id="system-prompt"
                        aria-describedby="system-prompt-hint"
                        placeholder={t("dialog.systemPromptPlaceholder")}
                        value={systemPrompt}
                        onChange={(event) =>
                          setSystemPrompt(event.target.value)
                        }
                      />
                    </Field>
                  </FieldGroup>
                </FieldSet>
              </Field>
            </ScrollArea>
            <div className="shrink-0 px-4 py-4 border-t">
              <span
                id="effort-label"
                className="mb-2 block text-sm font-medium"
              >
                {t("dialog.effort")}
              </span>
              <EffortPicker
                value={selectedEffort}
                onChange={setEffort}
                labelledBy="effort-label"
                hintId="effort-hint"
              />
            </div>
          </div>
        </section>
      </div>
    </DialogContent>
  )
}
