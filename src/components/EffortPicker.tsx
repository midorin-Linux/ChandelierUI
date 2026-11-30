import { useTranslation } from "@/src/i18n"
import { Tabs, TabsList, TabsTrigger } from "@/src/components/ui/tabs"
import { efforts, type Effort } from "@/src/types/chat"

/**
 * The six efforts side by side, used both for a chat and for new-chat defaults.
 * `labelledBy` names the visible label; the hint is linked with `hintId`.
 */
export function EffortPicker({
  value,
  onChange,
  labelledBy,
  hintId,
}: {
  value: Effort
  onChange: (effort: Effort) => void
  labelledBy: string
  hintId: string
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-1.5">
      <Tabs
        value={value}
        onValueChange={(next) => {
          const effort = efforts.find((e) => e === next)
          if (effort) onChange(effort)
        }}
      >
        <TabsList
          aria-labelledby={labelledBy}
          aria-describedby={hintId}
          className="w-full"
        >
          {efforts.map((effort) => (
            <TabsTrigger key={effort} value={effort}>
              {t(`effort.${effort}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <p id={hintId} className="text-xs text-muted-foreground">
        {/* How each effort is sent, so the mapping is never a surprise. */}
        {t(`effortHint.${value}`)}
      </p>
    </div>
  )
}
