import { useState } from "react"
import { useTranslation } from "@/src/i18n"
import { ShieldQuestionIcon, WrenchIcon } from "lucide-react"
import { Button } from "@/src/components/ui/button"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/src/components/ui/trace"
import {
  callSummary,
  toolActivity,
  type ToolActivity,
} from "@/src/lib/toolSteps"
import { answerApproval, useApprovals } from "@/src/stores/chat"
import type { ChatMessage } from "@/src/types/chat"

const knownTools = ["get_current_time", "web_fetch", "web_search"] as const
const isKnownTool = (name: string): name is (typeof knownTools)[number] =>
  (knownTools as readonly string[]).includes(name)

/** A tool's display name; a tool the app does not know shows as the model named it. */
function useToolName() {
  const { t } = useTranslation("chat")
  return (name: string) => (isKnownTool(name) ? t(`tools.name.${name}`) : name)
}

/**
 * The tool calls behind a reply, each with its result, and any text the model
 * wrote before a call. `isPending`: the reply is still running, so a call
 * without a result is running or waiting rather than cut short.
 */
export function ToolSteps({
  steps,
  isPending,
}: {
  steps: readonly ChatMessage[]
  isPending: boolean
}) {
  const { t } = useTranslation("chat")
  const approvals = useApprovals()
  const activity = toolActivity(steps)
  const earlierText = steps
    .filter((step) => step.role === "assistant" && step.content.trim())
    .map((step) => step.content)
  return (
    <Trace>
      {earlierText.map((text, index) => (
        <p
          key={index}
          aria-label={t("tools.earlierText")}
          className="whitespace-pre-wrap wrap-break-word text-sm text-muted-foreground"
        >
          {text}
        </p>
      ))}
      {activity.map((item) => (
        <ToolLine
          key={item.call.id}
          item={item}
          isPending={isPending}
          awaitingApproval={item.call.id in approvals}
        />
      ))}
    </Trace>
  )
}

function ToolLine({
  item: { call, result },
  isPending,
  awaitingApproval,
}: {
  item: ToolActivity
  isPending: boolean
  awaitingApproval: boolean
}) {
  const { t } = useTranslation("chat")
  const toolName = useToolName()
  const [open, setOpen] = useState(false)
  const summary = callSummary(call)
  const status = result?.isError
    ? "error"
    : result
      ? undefined
      : isPending
        ? awaitingApproval
          ? "pending"
          : "running"
        : "error"
  const state = result?.isError
    ? t("tools.failed")
    : result
      ? null
      : isPending
        ? awaitingApproval
          ? null
          : t("tools.running")
        : t("tools.cutShort")
  return (
    <div className="flex flex-col gap-2">
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine status={status}>
            <TraceIcon>
              <WrenchIcon />
            </TraceIcon>
            <TraceTitle>
              {toolName(call.name)}
              {summary && ` · ${summary}`}
              {state && ` (${state})`}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <p className="text-xs font-medium">{t("tools.arguments")}</p>
          <pre className="mb-2 max-h-40 overflow-y-auto font-mono text-xs wrap-break-word whitespace-pre-wrap">
            {call.arguments}
          </pre>
          <p className="text-xs font-medium">{t("tools.result")}</p>
          <pre className="max-h-80 overflow-y-auto font-mono text-xs wrap-break-word whitespace-pre-wrap">
            {result?.content ?? t("tools.noResult")}
          </pre>
        </TraceCollapsibleContent>
      </TraceCollapsible>
      {awaitingApproval && isPending && (
        <ApprovalPrompt
          callId={call.id}
          title={t("tools.approvalTitle", { tool: toolName(call.name) })}
          detail={summary || call.arguments}
          isFetch={call.name === "web_fetch"}
        />
      )}
    </div>
  )
}

/** Asks whether a tool call may run; the agent waits until it is answered. */
function ApprovalPrompt({
  callId,
  title,
  detail,
  isFetch,
}: {
  callId: string
  title: string
  detail: string
  isFetch: boolean
}) {
  const { t } = useTranslation("chat")
  return (
    <div
      role="group"
      aria-label={title}
      className="flex flex-col gap-2 rounded-lg border p-3 text-sm"
    >
      <p className="flex items-center gap-2 font-medium">
        <ShieldQuestionIcon className="size-4 shrink-0" aria-hidden="true" />
        {title}
      </p>
      <pre className="max-h-32 overflow-y-auto rounded bg-muted px-2 py-1 font-mono text-xs break-all whitespace-pre-wrap">
        {detail}
      </pre>
      {isFetch && (
        <p className="text-xs text-muted-foreground">
          {t("tools.approvalUrlHint")}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => void answerApproval(callId, "once")}>
          {t("tools.allowOnce")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void answerApproval(callId, "session")}
        >
          {t("tools.allowSession")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive hover:text-destructive"
          onClick={() => void answerApproval(callId, "deny")}
        >
          {t("tools.deny")}
        </Button>
      </div>
    </div>
  )
}
