import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useTranslation } from "@/src/i18n"
import type { TFunction } from "i18next"
import { Virtuoso, type Components, type VirtuosoHandle } from "react-virtuoso"
import {
  ArrowDownIcon,
  BoxIcon,
  BrainIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  MessageSquareIcon,
  Pencil,
  PlusIcon,
  RefreshCw,
  ServerIcon,
  SettingsIcon,
} from "lucide-react"
import { Button } from "@/src/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/src/components/ui/empty"
import { Textarea } from "@/src/components/ui/textarea"
import { MarkdownRenderer } from "@/src/components/MarkdownRenderer"
import { ToolSteps } from "@/src/components/ToolSteps"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/src/components/ui/trace"
import { errorHint } from "@/src/lib/errorHint"
import { awaitsReply } from "@/src/lib/retry"
import { children, siblings } from "@/src/lib/sessionTree"
import { isSubmitEnter } from "@/src/lib/utils"
import {
  editMessage as onEdit,
  regenerate as onRegenerate,
  retry as onRetry,
  switchBranch as onSwitch,
  useActiveStream,
  useBusy,
  useChatContext,
  useChatStore,
  useError,
  useErrorCause,
  useMessages,
  useSession,
} from "@/src/stores/chat"
import { useSettingsStore } from "@/src/stores/settings"
import { openSettings } from "@/src/stores/settingsDialog"
import type { StreamMessage } from "@/src/lib/completionStream"
import type { MessageNode } from "@/src/types/session"

/** A stored message, or the reply still streaming in (it has no id yet). */
type Row = MessageNode | StreamMessage

interface ListContext {
  select: (nodeId: string) => void
}

// Rows are padded, not margined: Virtuoso measures each row's own box.
const column = "mx-auto w-full max-w-3xl border-x border-transparent px-4"
// Copy, edit and regenerate appear on hover or keyboard focus; version arrows stay.
const reveal =
  "opacity-0 transition-opacity group-hover/message:opacity-100 focus-visible:opacity-100"

export function ChatUI() {
  // One list per session: it opens at the bottom and keeps no scroll state from another chat.
  const activeId = useSession((s) => s.activeId)
  // A new chat getting its id on the first send is the same conversation:
  // remounting would lose that message's place at the top.
  const firstSend = useChatStore((s) => s.sending && !s.switching)
  const [list, setList] = useState({ id: activeId, generation: 0 })
  if (list.id !== activeId)
    setList({
      id: activeId,
      generation:
        list.id === null && firstSend ? list.generation : list.generation + 1,
    })
  return <Conversation key={list.generation} />
}

function Conversation() {
  const { t } = useTranslation("chat")
  const messages = useMessages()
  // Every node in the session, to find siblings.
  const allMessages = useSession((s) => s.data.messages)
  // Sending, switching or restoring: disables edits and branch switches.
  const busy = useBusy()
  const error = useError()
  const { canSend } = useChatContext()
  // Subscribed here, not in the parent, so only the conversation re-renders per delta.
  const { message: partialMessage, isPending } = useActiveStream()
  const list = useRef<VirtuosoHandle>(null)
  const scroller = useRef<HTMLElement | null>(null)
  // Cleared only by scrolling up, so content growing below the view keeps it set.
  const stuck = useRef(true)
  const lastTop = useRef(0)
  const lastHeight = useRef(0)
  const scrollTarget = useRef<string | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  // The user message just sent: it is scrolled to the top and the reply fills
  // the screen below it. Null when the chat was opened rather than sent to.
  const anchorId = useRef<string | null>(null)
  const lastUserId = useRef<string | null | undefined>(undefined)
  const rowsRef = useRef<Row[]>([])
  const context = useMemo<ListContext>(
    () => ({
      select: (id) => {
        scrollTarget.current = id
        // The target is scrolled to below; don't let sticking pull it to the bottom.
        stuck.current = false
        onSwitch(id)
      },
    }),
    []
  )
  useEffect(() => {
    const id = scrollTarget.current
    scrollTarget.current = null
    const index = id ? messages.findIndex((message) => message.id === id) : -1
    if (index >= 0)
      list.current?.scrollToIndex({ index, align: "start", offset: -16 })
  }, [messages])
  const rows = useMemo<Row[]>(
    () => (partialMessage ? [...messages, partialMessage] : messages),
    [messages, partialMessage]
  )
  // Runs before the sticking effect below, in the same commit.
  useLayoutEffect(() => {
    rowsRef.current = rows
    // A new last user message (send, edit or regenerate) becomes the anchor.
    const tail = messages[messages.length - 1]
    const tailUserId = tail?.role === "user" ? tail.id : null
    if (lastUserId.current === tailUserId) return
    // The first render is opening the chat, not sending.
    if (lastUserId.current !== undefined && tail?.role === "user") {
      anchorId.current = tail.id
      // Scrolling to the bottom now puts the anchor at the top (see updateSpacer).
      stuck.current = true
    }
    lastUserId.current = tailUserId
  }, [rows, messages])
  /**
   * Pads the footer so the anchor can sit at the top while its reply is shorter
   * than the screen; shrinks to nothing once the reply fills it. Also exposes
   * the list and anchor heights, which size the thinking window.
   */
  const updateSpacer = useCallback(() => {
    const element = scroller.current
    if (!element) return
    element.style.setProperty("--list-height", `${element.clientHeight}px`)
    const index = anchorId.current
      ? rowsRef.current.findIndex(
          (row) => "id" in row && row.id === anchorId.current
        )
      : -1
    const row =
      index >= 0 ? element.querySelector(`[data-index="${index}"]`) : null
    const footer = element.querySelector("[data-slot=list-footer]")
    // Anchored but not in the DOM this instant (Virtuoso re-rendering): keep the
    // last measurement rather than collapse the spacer.
    if (index >= 0 && (!row || !footer)) return
    let spacer = 0
    let anchorHeight = 0
    if (row && footer) {
      const current =
        parseFloat(element.style.getPropertyValue("--turn-spacer")) || 0
      const rect = row.getBoundingClientRect()
      // From the anchor's top to the end of the list, without the spacer.
      // (scrollHeight can't be used: it never drops below the viewport.)
      const below = footer.getBoundingClientRect().bottom - rect.top - current
      // 16px: the same gap above the anchor as the list's header.
      spacer = Math.max(0, element.clientHeight - 16 - below)
      anchorHeight = rect.height
    }
    element.style.setProperty("--turn-spacer", `${spacer}px`)
    element.style.setProperty("--anchor-height", `${anchorHeight}px`)
  }, [])
  // Keeps the bottom in view as the reply grows, unless the user scrolled up.
  // With an anchor, the bottom is the anchor at the top until the reply overflows.
  const stick = useCallback(() => {
    updateSpacer()
    const element = scroller.current
    if (element && stuck.current) element.scrollTop = element.scrollHeight
  }, [updateSpacer])
  // Before paint, for the DOM React just wrote; rows Virtuoso sizes afterwards are
  // caught by `totalListHeightChanged`.
  useLayoutEffect(stick, [stick, rows, isPending, error])
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const observer = new ResizeObserver(stick)
    observer.observe(element)
    return () => observer.disconnect()
  }, [stick])
  return (
    <>
      <Virtuoso
        ref={list}
        className="min-h-0 w-full flex-1 text-[0.9rem]"
        // No live region: rows remount while scrolling and would be re-announced.
        // The footer's status line announces progress.
        role="region"
        aria-label={t("conversation.label")}
        data={rows}
        context={context}
        components={components}
        computeItemKey={(_, row) => ("id" in row ? row.id : "stream")}
        initialTopMostItemIndex={{ index: "LAST", align: "end" }}
        scrollerRef={(element) => {
          scroller.current = element instanceof HTMLElement ? element : null
        }}
        onScroll={(event) => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
          if (scrollHeight - scrollTop - clientHeight < 32) stuck.current = true
          // Moving up while the content shrank is the browser clamping (e.g. the
          // spacer got smaller), not the user scrolling away.
          else if (
            scrollTop < lastTop.current &&
            scrollHeight >= lastHeight.current
          )
            stuck.current = false
          lastTop.current = scrollTop
          lastHeight.current = scrollHeight
        }}
        // Growth outside a delta: late highlighting, the finished reply's buttons.
        totalListHeightChanged={stick}
        atBottomStateChange={setAtBottom}
        atBottomThreshold={32}
        // Rows render before they scroll in, so tall replies don't pop in.
        increaseViewportBy={{ top: 800, bottom: 400 }}
        itemContent={(_, row) =>
          "id" in row ? (
            <MessageRow
              message={row}
              allMessages={allMessages}
              busy={busy}
              canSend={canSend}
              onSelect={context.select}
            />
          ) : (
            <div className={`${column} pb-4`}>
              <AssistantMessage
                message={row}
                isPending={isPending}
                failed={error !== null}
              />
            </div>
          )
        }
      />
      {!atBottom && (
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={t("conversation.scrollToLatest")}
          className="absolute bottom-[calc(var(--composer-height,0px)+0.5rem)] left-1/2 z-10 -translate-x-1/2 rounded-full shadow-md"
          onClick={() => {
            stuck.current = true
            // The scroller, not the last row: the footer below it holds status and errors.
            const element = scroller.current
            element?.scrollTo({ top: element.scrollHeight, behavior: "smooth" })
          }}
        >
          <ArrowDownIcon />
        </Button>
      )}
    </>
  )
}

const components: Components<Row, ListContext> = {
  Header: () => <div className="h-4" />,
  Footer: ListFooter,
}

/** What a chat with no messages shows above the centered composer: the next step towards a first message. */
export function EmptyConversation() {
  const { t } = useTranslation("chat")
  const hasProvider = useSettingsStore((s) => s.presets.length > 0)
  const { selectedModel, modelsLoading } = useChatContext()
  const [Icon, title, description] = !hasProvider
    ? [
        ServerIcon,
        t("empty.addProviderTitle"),
        t("empty.addProviderDescription"),
      ]
    : !selectedModel && !modelsLoading
      ? [
          BoxIcon,
          t("empty.chooseModelTitle"),
          t("empty.chooseModelDescription"),
        ]
      : [MessageSquareIcon, t("empty.startTitle"), t("empty.startDescription")]
  return (
    <Empty className="p-0 pb-8">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {!hasProvider && (
        <EmptyContent>
          <Button onClick={() => openSettings("provider")}>
            <PlusIcon />
            {t("empty.addProvider")}
          </Button>
        </EmptyContent>
      )}
    </Empty>
  )
}

/** Status, error and retry below the messages, then room for the composer that overlays the list. */
function ListFooter({ context }: { context?: ListContext }) {
  const { t } = useTranslation(["chat", "common"])
  const messages = useMessages()
  const allMessages = useSession((s) => s.data.messages)
  // Sending, switching or restoring: hides the missing-reply notice.
  const busy = useBusy()
  const error = useError()
  const { canSend } = useChatContext()
  const { message: partialMessage, isPending } = useActiveStream()
  const awaitingApproval = useChatStore(
    (s) => Object.keys(s.approvals).length > 0
  )
  // The last step is a call still waiting for its result.
  const steps = partialMessage?.tool_steps ?? []
  const lastStep = steps[steps.length - 1]
  const runningTool = lastStep?.role === "assistant" && !partialMessage?.content
  const canRetry = canSend && awaitsReply(messages, busy)
  const cause = useErrorCause()
  const hint = errorHint(cause?.kind ?? null, cause?.status ?? null)
  const settingsTab = hint.settings ?? (canSend ? null : "provider")
  // A user message that already has replies (e.g. a failed regenerate): let the user go back to them.
  const last = messages[messages.length - 1]
  const replies = last?.role === "user" ? children(allMessages, last.id) : []
  const strandedNav = context && (
    <SiblingNav
      nodes={replies}
      currentId={null}
      disabled={busy}
      onSelect={context.select}
    />
  )
  return (
    <div
      data-slot="list-footer"
      className={`${column} pb-[calc(var(--composer-height,0px)+1rem+var(--turn-spacer,0px))]`}
    >
      {isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          {t(
            awaitingApproval
              ? "status.awaitingApproval"
              : runningTool
                ? "status.runningTool"
                : partialMessage
                  ? "status.receiving"
                  : "status.waiting"
          )}
        </p>
      )}
      {error !== null && (
        <div className="space-y-2 rounded-lg border border-destructive p-3">
          <p
            role="alert"
            className="whitespace-pre-wrap wrap-break-word text-sm"
          >
            {error}
          </p>
          <p className="text-sm text-muted-foreground">
            {t("status.messagesKept", { hint: hint.hint })}
          </p>
          {cause?.detail && (
            <details className="text-sm text-muted-foreground">
              <summary className="cursor-pointer">
                {t("common:details")}
              </summary>
              <pre className="mt-2 max-h-60 overflow-y-auto font-mono text-xs wrap-break-word whitespace-pre-wrap">
                {cause.detail}
              </pre>
            </details>
          )}
          {!canSend && (
            <p role="status" className="text-sm text-muted-foreground">
              {t("status.retryNeedsModel")}
            </p>
          )}
          <div className="flex items-center gap-2">
            <Button variant="outline" disabled={!canRetry} onClick={onRetry}>
              {t("common:retry")}
            </Button>
            {settingsTab && (
              <Button variant="ghost" onClick={() => openSettings(settingsTab)}>
                <SettingsIcon />
                {t(
                  settingsTab === "general"
                    ? "status.generalSettings"
                    : "status.providerSettings"
                )}
              </Button>
            )}
            {strandedNav}
          </div>
        </div>
      )}
      {error === null && awaitsReply(messages, busy) && (
        <div className="space-y-2 rounded-lg border p-3">
          <p role="status" className="text-sm text-muted-foreground">
            {t(canSend ? "status.noResponse" : "status.noResponseNeedsModel")}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="outline" disabled={!canRetry} onClick={onRetry}>
              {t("common:retry")}
            </Button>
            {strandedNav}
          </div>
        </div>
      )}
    </div>
  )
}

/** Memoized: during a stream none of its props change, so finished messages skip rendering. */
const MessageRow = memo(function MessageRow({
  message,
  allMessages,
  busy,
  canSend,
  onSelect,
}: {
  message: MessageNode
  allMessages: readonly MessageNode[]
  busy: boolean
  canSend: boolean
  onSelect: (nodeId: string) => void
}) {
  const { t } = useTranslation("chat")
  const nav = (
    <SiblingNav
      nodes={siblings(allMessages, message)}
      currentId={message.id}
      disabled={busy}
      onSelect={onSelect}
    />
  )
  return (
    <div className={`${column} group/message pb-4`}>
      {message.role === "assistant" ? (
        <AssistantMessage
          message={message}
          actions={
            <>
              {nav}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("conversation.regenerate")}
                className={reveal}
                disabled={busy || !canSend}
                onClick={() => onRegenerate(message)}
              >
                <RefreshCw size={16} />
              </Button>
            </>
          }
        />
      ) : (
        <UserMessage
          message={message}
          nav={nav}
          disabled={busy}
          canEdit={canSend}
          onEdit={onEdit}
        />
      )}
    </div>
  )
})

/** `◀ n/m ▶` over sibling nodes; renders nothing for fewer than two. A null `currentId` shows `–`. */
function SiblingNav({
  nodes,
  currentId,
  disabled,
  onSelect,
}: {
  nodes: readonly MessageNode[]
  currentId: string | null
  disabled: boolean
  onSelect: (nodeId: string) => void
}) {
  const { t } = useTranslation("chat")
  if (nodes.length < 2) return null
  const index = nodes.findIndex((node) => node.id === currentId)
  // With no current node (index -1), previous goes to the last and next to the first.
  const go = (target: number) =>
    onSelect(nodes[(target + nodes.length) % nodes.length].id)
  return (
    <div className="flex items-center text-xs text-muted-foreground">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("conversation.previousVersion")}
        disabled={disabled || index === 0}
        onClick={() => go(index - 1)}
      >
        <ChevronLeft size={16} />
      </Button>
      <span>
        {index < 0 ? "–" : index + 1}/{nodes.length}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("conversation.nextVersion")}
        disabled={disabled || index === nodes.length - 1}
        onClick={() => go(index + 1)}
      >
        <ChevronRight size={16} />
      </Button>
    </div>
  )
}

function UserMessage({
  message,
  nav,
  disabled,
  canEdit,
  onEdit,
}: {
  message: MessageNode
  nav: ReactNode
  disabled: boolean
  canEdit: boolean
  onEdit: (message: MessageNode, content: string) => void
}) {
  const { t } = useTranslation(["chat", "common"])
  const [draft, setDraft] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const editing = draft !== null
  useEffect(() => {
    if (editing) field.current?.focus()
  }, [editing])
  const submit = () => {
    if (draft === null || !draft.trim()) return
    onEdit(message, draft)
    setDraft(null)
  }
  return (
    <div className="flex flex-col gap-2">
      {draft === null ? (
        <article className="ml-auto max-w-[85%] rounded-xl bg-muted p-3">
          <h2 className="mb-1 text-xs font-medium text-muted-foreground">
            {t("conversation.you")}
          </h2>
          <p className="whitespace-pre-wrap wrap-break-word">
            {message.content}
          </p>
        </article>
      ) : (
        <div className="flex flex-col gap-2">
          <Textarea
            ref={field}
            aria-label={t("conversation.editMessage")}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setDraft(null)
              else if (isSubmitEnter(event) && !event.shiftKey) {
                event.preventDefault()
                submit()
              }
            }}
          />
          <div className="flex items-center justify-end gap-2">
            <p className="mr-auto text-xs text-muted-foreground">
              {t("conversation.editHint")}
            </p>
            <Button variant="outline" onClick={() => setDraft(null)}>
              {t("common:cancel")}
            </Button>
            <Button disabled={!draft.trim() || disabled} onClick={submit}>
              {t("conversation.saveAndSubmit")}
            </Button>
          </div>
        </div>
      )}
      <div className="flex items-center justify-end gap-1">
        {nav}
        <CopyButton text={message.content} className={reveal} />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("conversation.editMessage")}
          className={reveal}
          disabled={disabled || !canEdit || draft !== null}
          onClick={() => setDraft(message.content)}
        >
          <Pencil size={16} />
        </Button>
      </div>
    </div>
  )
}

function CopyButton({ text, className }: { text: string; className?: string }) {
  const { t } = useTranslation("chat")
  const [copied, setCopied] = useState(false)
  const timer = useRef<number>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      return
    }
    setCopied(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), 2000)
  }
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={t(
        copied ? "conversation.copied" : "conversation.copyMessage"
      )}
      className={copied ? undefined : className}
      onClick={() => void copy()}
    >
      {copied ? <Check size={16} /> : <Copy size={16} />}
    </Button>
  )
}

/** "Thought for 12s" when the reply recorded its thinking time. */
function thoughtFor(message: Row, t: TFunction<"chat">) {
  const ms = "reasoning_ms" in message ? message.reasoning_ms : undefined
  if (ms == null) return t("conversation.thinking")
  const secs = Math.max(1, Math.round(ms / 1000))
  return secs < 60
    ? t("conversation.thoughtForSeconds", { seconds: secs })
    : t("conversation.thoughtForMinutes", {
        minutes: Math.floor(secs / 60),
        seconds: secs % 60,
      })
}

function AssistantMessage({
  message,
  isPending = false,
  failed = false,
  actions,
}: {
  message: Row
  isPending?: boolean
  failed?: boolean
  actions?: ReactNode
}) {
  const { t } = useTranslation("chat")
  // Open while the model is thinking; collapse once the answer starts or the stream ends.
  const thinking = isPending && !message.content.trim()
  const [open, setOpen] = useState(thinking)
  const [wasThinking, setWasThinking] = useState(thinking)
  if (thinking !== wasThinking) {
    setWasThinking(thinking)
    if (!thinking) setOpen(false)
  }
  const reasoningBox = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = reasoningBox.current
    if (thinking && box) box.scrollTop = box.scrollHeight
  }, [thinking, message.reasoning])
  return (
    <article
      aria-label={t(
        failed
          ? "conversation.incompleteResponse"
          : "conversation.assistantResponse"
      )}
      className="flex flex-col gap-3"
    >
      {message.tool_steps && message.tool_steps.length > 0 && (
        <ToolSteps steps={message.tool_steps} isPending={isPending} />
      )}
      {message.reasoning && (
        <Trace>
          <TraceCollapsible open={open} onOpenChange={setOpen}>
            <TraceCollapsibleTrigger>
              <TraceLine
                status={failed ? "error" : thinking ? "running" : undefined}
              >
                <TraceIcon>
                  <BrainIcon />
                </TraceIcon>
                <TraceTitle>
                  {failed
                    ? t("conversation.thinkingInterrupted")
                    : thinking
                      ? t("conversation.thinkingNow")
                      : thoughtFor(message, t)}
                </TraceTitle>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent>
              {/* While thinking, a window filling the screen below the sent message
                  that follows the newest text, so the "Thinking…" line stays in view. */}
              <div
                ref={reasoningBox}
                className={
                  thinking
                    ? "max-h-[max(12rem,calc(var(--list-height,100dvh)-var(--composer-height,0px)-var(--anchor-height,0px)-7rem))] overflow-y-auto"
                    : undefined
                }
              >
                <p className="whitespace-pre-wrap wrap-break-word">
                  {message.reasoning}
                </p>
              </div>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        </Trace>
      )}
      {message.content && (
        <MarkdownRenderer content={message.content} streaming={isPending} />
      )}
      {message.content && !isPending && (
        <div className="flex items-center gap-1">
          <CopyButton text={message.content} className={reveal} />
          {actions}
        </div>
      )}
      {failed && (
        <p className="text-sm text-muted-foreground">
          {t("conversation.incompleteNotice")}
        </p>
      )}
    </article>
  )
}
