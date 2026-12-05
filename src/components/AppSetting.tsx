import {
  MessageSquareIcon,
  ServerIcon,
  SettingsIcon,
  WrenchIcon,
} from "lucide-react"
import type { ComponentType } from "react"
import { useTranslation } from "@/src/i18n"
import { DialogContent, DialogTitle } from "@/src/components/ui/dialog"
import { Button } from "@/src/components/ui/button"
import {
  ChatDefaults,
  GeneralSettings,
} from "@/src/components/setting/GeneralSettings"
import { ProviderSettings } from "@/src/components/setting/ProviderSettings"
import { SaveStatus } from "@/src/components/setting/SaveStatus"
import { ToolSettings } from "@/src/components/setting/ToolSettings"

import type { SettingsTab } from "@/src/stores/settingsDialog"

// In setup order: a provider first, then what new chats start with, then tools.
// Labels are `settings:tabs.<id>`.
const tabs: {
  id: SettingsTab
  icon: ComponentType
  content: ComponentType
}[] = [
  {
    id: "provider",
    icon: ServerIcon,
    content: ProviderSettings,
  },
  {
    id: "defaults",
    icon: MessageSquareIcon,
    content: ChatDefaults,
  },
  {
    id: "tools",
    icon: WrenchIcon,
    content: ToolSettings,
  },
  {
    id: "general",
    icon: SettingsIcon,
    content: GeneralSettings,
  },
]

export function AppSetting({
  tab,
  onTabChange,
}: {
  tab: SettingsTab
  onTabChange: (tab: SettingsTab) => void
}) {
  const { t } = useTranslation(["settings", "common"])
  const current = tabs.find(({ id }) => id === tab)!

  return (
    <DialogContent className="flex h-[min(52rem,calc(100dvh-2rem))] w-[min(76rem,calc(100%-2rem))] flex-col overflow-hidden sm:max-w-none">
      <header className="flex items-center justify-between gap-4 border-b px-4 py-4 pr-14">
        <DialogTitle className="text-lg font-semibold">
          {t("common:settings")}
        </DialogTitle>
        <SaveStatus />
      </header>
      {/* Side navigation on wide windows, a row of tabs above the content on narrow ones. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
        <nav
          aria-label={t("sections")}
          className="flex shrink-0 gap-1 overflow-x-auto border-b pb-2 md:w-48 md:flex-col md:overflow-y-auto md:border-r md:border-b-0 md:py-2 md:pr-4"
        >
          {tabs.map(({ id, icon: Icon }) => (
            <Button
              key={id}
              variant={tab === id ? "secondary" : "ghost"}
              className="justify-start md:w-full"
              aria-current={tab === id ? "page" : undefined}
              onClick={() => onTabChange(id)}
            >
              <Icon />
              {t(`tabs.${id}`)}
            </Button>
          ))}
        </nav>
        <section className="min-h-0 min-w-0 flex-1 overflow-y-auto py-4 md:p-4 md:pl-6">
          <h2 className="mb-4 text-lg font-semibold">
            {t(`tabs.${current.id}`)}
          </h2>
          <current.content />
        </section>
      </div>
    </DialogContent>
  )
}
