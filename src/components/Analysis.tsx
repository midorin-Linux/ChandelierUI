import { useState } from "react"
import type { ReactNode } from "react"
import { ChartColumnIcon, InfoIcon } from "lucide-react"
import { Button } from "@/src/components/ui/button"
import { Progress } from "@/src/components/ui/progress"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/src/components/ui/select"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/src/components/ui/sheet"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/src/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/src/components/ui/tooltip"
import {
  contextUtilization,
  formatMetric,
  isCancelled,
  isFailed,
  providerLocation,
  summarizeAttempts,
  vsMedian,
} from "@/src/lib/analysis"
import { errorHint } from "@/src/lib/errorHint"
import type { CompletionAttempt } from "@/src/types/analysis"
import {
  buildPayload,
  useActiveStream,
  useChatContext,
  useMessages,
  useSession,
} from "@/src/stores/chat"

type Row = readonly [string, string]

function Rows({ rows }: { rows: readonly Row[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="break-words whitespace-pre-wrap text-sm tabular-nums">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** Main rows first; technical ones stay folded under "More details". */
function MetricSection({
  title,
  rows,
  advanced = [],
}: {
  title: string
  rows: readonly Row[]
  advanced?: readonly Row[]
}) {
  return (
    <section className="space-y-2">
      <h3 className="font-medium">{title}</h3>
      <Rows rows={rows} />
      {advanced.length > 0 && (
        <details className="rounded-md border px-3 py-2">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            More details
          </summary>
          <div className="pt-2">
            <Rows rows={advanced} />
          </div>
        </details>
      )}
    </section>
  )
}

type Segment = readonly [label: string, value: number | null, color: string]

/** Parts of a whole as one bar, with a legend that lists every part. */
function StackedBar({
  segments,
  unit,
  digits,
}: {
  segments: readonly Segment[]
  unit: string
  digits?: number
}) {
  const total = segments.reduce((sum, [, v]) => sum + (v ?? 0), 0)
  if (total <= 0) return null
  return (
    <div className="space-y-2">
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
        {segments.map(([label, v, color]) =>
          v ? (
            <div
              key={label}
              className={color}
              style={{ width: `${(v / total) * 100}%` }}
              title={`${label}: ${formatMetric(v, unit, digits)}`}
            />
          ) : null
        )}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {segments.map(([label, v, color]) => (
          <li key={label} className="flex items-center gap-1.5">
            <span className={`size-2 rounded-full ${color}`} aria-hidden />
            {label}:{" "}
            <span className="tabular-nums">
              {formatMetric(v, unit, digits)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** `a - b`, or null when either is unknown. */
const minus = (a: number | null, b: number | null) =>
  a !== null && b !== null ? Math.max(a - b, 0) : null

function Kpi({
  label,
  help,
  value,
  unit,
  digits,
  delta = null,
  higherIsBetter = false,
}: {
  label: string
  help: string
  value: number | null
  unit: string
  digits?: number
  /** Percent versus the usual value for this model. */
  delta?: number | null
  higherIsBetter?: boolean
}) {
  let comparison: ReactNode = null
  if (delta !== null) {
    const better = higherIsBetter ? delta > 0 : delta < 0
    const [good, bad] = higherIsBetter
      ? ["higher", "lower"]
      : ["faster", "slower"]
    comparison =
      Math.abs(delta) < 5 ? (
        <span>About usual</span>
      ) : (
        <span
          className={
            better
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-amber-600 dark:text-amber-400"
          }
        >
          {Math.round(Math.abs(delta))}% {better ? good : bad} than usual
        </span>
      )
  }
  return (
    <div className="min-w-0 rounded-lg border p-3">
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        {label}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={`About ${label}`}
              className="rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <InfoIcon className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">{help}</TooltipContent>
        </Tooltip>
      </div>
      <div
        className={`truncate text-2xl font-semibold tabular-nums ${value === null ? "text-muted-foreground" : ""}`}
      >
        {value === null ? "—" : formatMetric(value, unit, digits)}
      </div>
      {comparison && <div className="truncate text-xs">{comparison}</div>}
    </div>
  )
}

function ContextBar({ percent }: { percent: number | null }) {
  if (percent === null) return null
  return (
    <Progress
      value={Math.min(percent, 100)}
      aria-label="Context utilization"
      className={`h-2 ${percent >= 80 ? "[&>div]:bg-destructive" : ""}`}
    />
  )
}

/** Local date and time; the raw value if it does not parse. */
function formatTime(iso: string) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString()
}

function attemptStatus(attempt: CompletionAttempt) {
  if (isCancelled(attempt)) return "Cancelled"
  return isFailed(attempt) ? "Failed" : "Succeeded"
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>
}

function AttemptDetails({
  selected,
  attempts,
}: {
  selected: CompletionAttempt
  attempts: readonly CompletionAttempt[]
}) {
  const metrics = selected.result.metrics
  const location = providerLocation(selected.request.base_url)
  // "Usual" = other successful attempts with the same model.
  const peers = attempts
    .filter(
      (a) =>
        a.id !== selected.id &&
        a.request.model === selected.request.model &&
        !isFailed(a) &&
        !isCancelled(a)
    )
    .map((a) => a.result.metrics)
  const compare = (pick: (m: typeof metrics) => number | null) =>
    isFailed(selected) ? null : vsMedian(pick(metrics), peers.map(pick))
  const failed = isFailed(selected)
  const answerTokens = minus(
    metrics.output_tokens,
    metrics.reasoning_tokens ?? 0
  )
  const freshInput = minus(metrics.input_tokens, metrics.cached_tokens ?? 0)
  const cacheHitRate =
    metrics.cached_tokens !== null &&
    metrics.input_tokens !== null &&
    metrics.input_tokens > 0
      ? (metrics.cached_tokens / metrics.input_tokens) * 100
      : null
  const utilization = contextUtilization(
    metrics.input_tokens,
    selected.context_length
  )
  // Cumulative marks from request start: connected, first byte, first content, end.
  const { connection_ms, ttfb_ms, ttft_ms, e2e_ms } = metrics
  return (
    <>
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-3">
          <Kpi
            label="TTFT"
            help="Time to first token: from sending the request until the first visible text or reasoning arrives."
            value={metrics.ttft_ms}
            unit="ms"
            delta={compare((m) => m.ttft_ms)}
          />
          <Kpi
            label="E2E Latency"
            help="End-to-end latency: from sending the request until the reply finished."
            value={metrics.e2e_ms}
            unit="ms"
            delta={compare((m) => m.e2e_ms)}
          />
          <Kpi
            label="Output TPS"
            help="Output tokens per second, counted from the first visible content to the end."
            value={metrics.output_tps}
            unit="tps"
            delta={compare((m) => m.output_tps)}
            higherIsBetter
          />
          <Kpi
            label="Total tokens"
            help="Input plus output tokens, as reported by the provider."
            value={metrics.total_tokens}
            unit="tokens"
            digits={0}
          />
        </div>
        {peers.length >= 2 && (
          <Note>
            “Usual” is the median of {peers.length} other successful attempts
            with {selected.request.model} in this session.
          </Note>
        )}
        {isCancelled(selected) && (
          <p role="status" className="rounded-md border px-3 py-2 text-sm">
            Cancelled by you · not counted as an error
          </p>
        )}
        {failed && (
          <div
            role="status"
            className="space-y-1 rounded-md border border-destructive/50 px-3 py-2 text-sm"
          >
            <p className="text-destructive">
              Failed{metrics.timed_out ? " · Timed out" : ""}
              {selected.result.error ? ` · ${selected.result.error}` : ""}
            </p>
            <p className="text-muted-foreground">
              {
                errorHint(
                  selected.result.error_kind ?? null,
                  metrics.http_status
                ).hint
              }
            </p>
          </div>
        )}
      </div>
      <Tabs defaultValue="overview">
        <TabsList className="w-full">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="latency">Latency</TabsTrigger>
          <TabsTrigger value="throughput">Throughput</TabsTrigger>
          <TabsTrigger value="usage">Usage</TabsTrigger>
          <TabsTrigger value="reliability">Reliability</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="space-y-6">
          <MetricSection
            title="Request snapshot"
            rows={[
              ["Model", selected.request.model],
              ["Provider", location.provider],
              ["Location", location.classification],
              ["Started at", formatTime(selected.started_at)],
              ["Reasoning effort", selected.request.reasoning_effort],
            ]}
            advanced={[
              ["Base URL", selected.request.base_url],
              ["Endpoint path", location.endpoint],
            ]}
          />
          <MetricSection
            title="Attempt result"
            rows={[
              ["Result", attemptStatus(selected)],
              ["Finish reason", metrics.finish_reason ?? "Unavailable"],
              ["Error", selected.result.error ?? "None"],
              ["Manual retry", selected.retry ? "Yes" : "No"],
            ]}
            advanced={[
              ["HTTP status", formatMetric(metrics.http_status, "", 0)],
              ["Timed out", metrics.timed_out ? "Yes" : "No"],
              ["Error detail", selected.result.error_detail ?? "None"],
            ]}
          />
        </TabsContent>
        <TabsContent value="latency" className="space-y-6">
          <StackedBar
            unit="ms"
            segments={[
              ["Connecting", connection_ms, "bg-violet-500"],
              [
                "Waiting for the server",
                minus(ttfb_ms, connection_ms ?? 0),
                "bg-sky-500",
              ],
              [
                "Until first visible content",
                minus(ttft_ms, ttfb_ms ?? connection_ms ?? 0),
                "bg-amber-500",
              ],
              ["Generating", minus(e2e_ms, ttft_ms), "bg-emerald-500"],
            ]}
          />
          <MetricSection
            title="Latency"
            rows={[
              [
                "Time to first visible content (TTFT)",
                formatMetric(metrics.ttft_ms, "ms"),
              ],
              ["E2E Latency", formatMetric(metrics.e2e_ms, "ms")],
              ["Observed decode window", formatMetric(metrics.decode_ms, "ms")],
              ["Connection", formatMetric(metrics.connection_ms, "ms")],
            ]}
            advanced={[
              [
                "Time to first body bytes (TTFB)",
                formatMetric(metrics.ttfb_ms, "ms"),
              ],
              ["DNS", formatMetric(metrics.dns_ms, "ms")],
              ["TCP", formatMetric(metrics.tcp_ms, "ms")],
              ["TLS", formatMetric(metrics.tls_ms, "ms")],
              // Only llama.cpp-style servers report these.
              ...(metrics.prefill_ms !== null
                ? ([
                    ["Server prefill", formatMetric(metrics.prefill_ms, "ms")],
                  ] as const)
                : []),
              ...(metrics.server_decode_ms !== null
                ? ([
                    [
                      "Server decode",
                      formatMetric(metrics.server_decode_ms, "ms"),
                    ],
                  ] as const)
                : []),
            ]}
          />
          <Note>
            A slow “Connecting” or “Waiting for the server” part points at the
            network or a busy provider; a slow “Generating” part points at the
            model. Timings are backend monotonic measurements; TTFT is not a
            prefill measurement.
          </Note>
        </TabsContent>
        <TabsContent value="throughput" className="space-y-6">
          <MetricSection
            title="Throughput and token timing"
            rows={[
              [
                "Output throughput",
                formatMetric(metrics.output_tps, "tokens/s"),
              ],
            ]}
            advanced={[
              [
                "Derived time per output token (TPOT)",
                formatMetric(metrics.tpot_ms, "ms/token"),
              ],
              [
                "Chunk interval: mean",
                formatMetric(metrics.chunk_interval_mean_ms, "ms"),
              ],
              [
                "Chunk interval: maximum",
                formatMetric(metrics.chunk_interval_max_ms, "ms"),
              ],
              [
                "Chunk interval: standard deviation",
                formatMetric(metrics.chunk_interval_stddev_ms, "ms"),
              ],
            ]}
          />
          <Note>
            TPS uses API-reported output tokens (possibly including reasoning)
            over the observed window after first visible content. TPOT divides
            that window by output tokens minus one. SSE chunks may contain
            multiple tokens, so chunk intervals are not per-token latency.
          </Note>
        </TabsContent>
        <TabsContent value="usage" className="space-y-6">
          <StackedBar
            unit="tokens"
            digits={0}
            segments={[
              ["Input", freshInput, "bg-sky-500"],
              ["Cached input", metrics.cached_tokens, "bg-cyan-300"],
              ["Reasoning", metrics.reasoning_tokens, "bg-amber-500"],
              ["Answer", answerTokens, "bg-emerald-500"],
            ]}
          />
          <MetricSection
            title="Usage and context"
            rows={[
              ["Input tokens", formatMetric(metrics.input_tokens, "tokens", 0)],
              [
                "Output tokens",
                formatMetric(metrics.output_tokens, "tokens", 0),
              ],
              [
                "Reasoning tokens",
                formatMetric(metrics.reasoning_tokens, "tokens", 0),
              ],
              [
                "Answer tokens (output − reasoning)",
                formatMetric(answerTokens, "tokens", 0),
              ],
              ["Total tokens", formatMetric(metrics.total_tokens, "tokens", 0)],
              [
                "Cache hit rate (cached / input)",
                formatMetric(cacheHitRate, "%"),
              ],
              [
                "Context utilization (input / known maximum)",
                formatMetric(utilization, "%"),
              ],
            ]}
            advanced={[
              [
                "Cached input tokens",
                formatMetric(metrics.cached_tokens, "tokens", 0),
              ],
              [
                "Known model context maximum",
                formatMetric(selected.context_length, "tokens", 0),
              ],
            ]}
          />
          <ContextBar percent={utilization} />
          <Note>
            Usage is API-reported, not locally estimated. Missing values are
            unavailable, not zero. Context utilization requires a known model
            maximum.
          </Note>
        </TabsContent>
        <TabsContent value="reliability" className="space-y-6">
          <Reliability attempts={attempts} />
        </TabsContent>
      </Tabs>
    </>
  )
}

function Reliability({ attempts }: { attempts: readonly CompletionAttempt[] }) {
  const summary = summarizeAttempts(attempts)
  return (
    <>
      <MetricSection
        title="Reliability — all completed attempts this session"
        rows={[
          ["Attempt count", formatMetric(summary.count, "", 0)],
          ["Errors", formatMetric(summary.errors, "", 0)],
          ["Error rate", formatMetric(summary.errorRate, "%")],
          ["Cancelled", formatMetric(summary.cancelled, "", 0)],
        ]}
        advanced={[
          ["Timeouts", formatMetric(summary.timeouts, "", 0)],
          ["Timeout rate", formatMetric(summary.timeoutRate, "%")],
          ["Retry count", formatMetric(summary.retries, "", 0)],
          ["HTTP 429 count", formatMetric(summary.rateLimited, "", 0)],
          ["HTTP 5xx count", formatMetric(summary.serverErrors, "", 0)],
        ]}
      />
      <Note>
        Rates use all completed attempts, including failures, but not ones you
        cancelled. Retries are the ones you started; no automatic retries or
        fallback are performed.
      </Note>
    </>
  )
}

export function Analysis() {
  const attempts = useSession((s) => s.attempts)
  const { isPending } = useActiveStream()
  // The request the composer would send now.
  const messages = useMessages()
  const context = useChatContext()
  const data = useSession((s) => s.data)
  const payload = buildPayload(messages, context, data)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const latest = attempts[attempts.length - 1] as CompletionAttempt | undefined
  const selected =
    selectedId === null
      ? latest
      : (attempts.find((attempt) => attempt.id === selectedId) ?? latest)
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Analysis">
          <ChartColumnIcon />
        </Button>
      </SheetTrigger>
      <SheetContent className="min-h-0 data-[side=right]:w-full! data-[side=right]:sm:max-w-3xl!">
        <SheetHeader className="shrink-0">
          <SheetTitle>Analysis</SheetTitle>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 pb-6">
          {isPending && (
            <p role="status" className="rounded-lg border p-3 text-sm">
              Request in progress. Measurements below describe completed
              attempts only, not the pending request.
            </p>
          )}
          {!latest || !selected ? (
            <p className="text-sm text-muted-foreground">
              No measurements yet. Send a message to see latency, throughput and
              usage for each attempt.
            </p>
          ) : (
            <>
              <div className="space-y-2">
                <label
                  htmlFor="analysis-attempt"
                  className="block text-sm font-medium"
                >
                  Attempt history
                </label>
                <Select
                  value={selectedId === null ? "latest" : String(selected.id)}
                  onValueChange={(value) =>
                    setSelectedId(value === "latest" ? null : Number(value))
                  }
                >
                  <SelectTrigger id="analysis-attempt" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="latest">
                      Latest completed attempt (#{latest.id})
                    </SelectItem>
                    {attempts.map((attempt) => (
                      <SelectItem key={attempt.id} value={String(attempt.id)}>
                        #{attempt.id} · {formatTime(attempt.started_at)} ·{" "}
                        {attemptStatus(attempt)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Note>
                  Showing the saved snapshot for attempt #{selected.id}. Editing
                  the current request does not change these measurements.
                </Note>
              </div>
              <AttemptDetails selected={selected} attempts={attempts} />
            </>
          )}
          <details className="border-t py-2">
            <summary className="cursor-pointer text-sm">
              Request JSON (current editor preview only — not the saved attempt)
            </summary>
            <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-muted p-3 text-xs">
              {JSON.stringify(payload, null, 2)}
            </pre>
          </details>
        </div>
      </SheetContent>
    </Sheet>
  )
}
