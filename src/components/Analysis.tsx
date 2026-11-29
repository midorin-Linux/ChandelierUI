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
  isFailed,
  providerLocation,
  summarizeAttempts,
} from "@/src/lib/analysis"
import type { CompletionMetrics } from "@/src/types/analysis"
import {
  buildPayload,
  useActiveStream,
  useChatContext,
  useMessages,
  useSession,
} from "@/src/stores/chat"

function MetricSection({
  title,
  rows,
}: {
  title: string
  rows: readonly (readonly [string, string])[]
}) {
  return (
    <section className="space-y-2">
      <h3 className="font-medium">{title}</h3>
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
    </section>
  )
}

const WATERFALL_STAGES = [
  ["Waiting for first byte (TTFB)", "bg-sky-500"],
  ["Until first visible content", "bg-amber-500"],
  ["Decode window", "bg-emerald-500"],
] as const

function LatencyWaterfall({ metrics }: { metrics: CompletionMetrics }) {
  const { ttfb_ms, ttft_ms, e2e_ms } = metrics
  // ttfb, ttft and e2e are cumulative from request start (ttfb <= ttft <= e2e).
  const first = ttfb_ms ?? ttft_ms
  const content = ttft_ms ?? first
  const values = [
    first,
    first !== null && content !== null ? Math.max(content - first, 0) : null,
    content !== null && e2e_ms !== null ? Math.max(e2e_ms - content, 0) : null,
  ]
  const total = values.reduce<number>((sum, v) => sum + (v ?? 0), 0)
  if (total <= 0) return null
  return (
    <div className="space-y-2">
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
        {values.map((v, i) =>
          v ? (
            <div
              key={WATERFALL_STAGES[i][0]}
              className={WATERFALL_STAGES[i][1]}
              style={{ width: `${(v / total) * 100}%` }}
              title={`${WATERFALL_STAGES[i][0]}: ${formatMetric(v, "ms")}`}
            />
          ) : null
        )}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {values.map((v, i) => (
          <li
            key={WATERFALL_STAGES[i][0]}
            className="flex items-center gap-1.5"
          >
            <span
              className={`size-2 rounded-full ${WATERFALL_STAGES[i][1]}`}
              aria-hidden
            />
            {WATERFALL_STAGES[i][0]}:{" "}
            <span className="tabular-nums">{formatMetric(v, "ms")}</span>
          </li>
        ))}
      </ul>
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

function Kpi({
  label,
  help,
  value,
}: {
  label: string
  help: string
  value: string
}) {
  const unavailable = value === "Unavailable"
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
        className={`truncate text-2xl font-semibold tabular-nums ${unavailable ? "text-muted-foreground" : ""}`}
      >
        {unavailable ? "—" : value}
      </div>
    </div>
  )
}

/** Local date and time; the raw value if it does not parse. */
function formatTime(iso: string) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString()
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>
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
  const latest = attempts[attempts.length - 1]
  const selected =
    selectedId === null
      ? latest
      : (attempts.find((attempt) => attempt.id === selectedId) ?? latest)
  const summary = summarizeAttempts(attempts)
  const metrics = selected?.result.metrics
  const location = selected ? providerLocation(selected.request.base_url) : null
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
          {!selected || !metrics || !location ? (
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
                        {isFailed(attempt) ? "Failed" : "Succeeded"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Note>
                  Showing the saved snapshot for attempt #{selected.id}. Editing
                  the current request does not change these measurements.
                </Note>
              </div>
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-3">
                  <Kpi
                    label="TTFT"
                    help="Time to first token: from sending the request until the first visible text or reasoning arrives."
                    value={formatMetric(metrics.ttft_ms, "ms")}
                  />
                  <Kpi
                    label="E2E Latency"
                    help="End-to-end latency: from sending the request until the reply finished."
                    value={formatMetric(metrics.e2e_ms, "ms")}
                  />
                  <Kpi
                    label="Output TPS"
                    help="Output tokens per second, counted from the first visible content to the end."
                    value={formatMetric(metrics.output_tps, "tps")}
                  />
                  <Kpi
                    label="Total tokens"
                    help="Input plus output tokens, as reported by the provider."
                    value={formatMetric(metrics.total_tokens, "tokens", 0)}
                  />
                </div>
                {isFailed(selected) && (
                  <p
                    role="status"
                    className="rounded-md border border-destructive/50 px-3 py-2 text-sm text-destructive"
                  >
                    Failed{metrics.timed_out ? " · Timed out" : ""}
                    {selected.result.error ? ` · ${selected.result.error}` : ""}
                  </p>
                )}
              </div>
            </>
          )}
          {selected && metrics && location && (
            <Tabs defaultValue="overview">
              <TabsList className="w-full">
                <TabsTrigger value="overview">Overview</TabsTrigger>
                <TabsTrigger value="latency">Latency</TabsTrigger>
                <TabsTrigger value="throughput">Throughput</TabsTrigger>
                <TabsTrigger value="usage">Usage</TabsTrigger>
                <TabsTrigger value="reliability">Reliability</TabsTrigger>
              </TabsList>
              <TabsContent value="overview" className="space-y-6">
                {selected && metrics && location && (
                  <>
                    <MetricSection
                      title="Request snapshot"
                      rows={[
                        ["Model", selected.request.model],
                        ["Provider", location.provider],
                        ["Base URL", selected.request.base_url],
                        ["Location", location.classification],
                        ["Endpoint path", location.endpoint],
                        ["Started at", formatTime(selected.started_at)],
                        ["Temperature", "Provider default (not sent)"],
                        ["max_tokens", "Provider default (not sent)"],
                        ["Streaming transport", "true (SSE; usage requested)"],
                        ["Reasoning effort", selected.request.reasoning_effort],
                        [
                          "Input tokens (API usage)",
                          formatMetric(metrics.input_tokens, "tokens", 0),
                        ],
                        [
                          "Concurrency at start",
                          formatMetric(selected.concurrency, "", 0),
                        ],
                      ]}
                    />
                    <MetricSection
                      title="Attempt result"
                      rows={[
                        [
                          "HTTP status",
                          formatMetric(metrics.http_status, "", 0),
                        ],
                        [
                          "Finish reason",
                          metrics.finish_reason ?? "Unavailable",
                        ],
                        ["Error", selected.result.error ?? "None"],
                        [
                          "Error detail",
                          selected.result.error_detail ?? "None",
                        ],
                        ["Timed out", metrics.timed_out ? "Yes" : "No"],
                        ["Retry attempt", selected.retry ? "Yes" : "No"],
                      ]}
                    />
                  </>
                )}
              </TabsContent>
              <TabsContent value="latency" className="space-y-6">
                {selected && metrics && location && (
                  <>
                    <LatencyWaterfall metrics={metrics} />
                    <MetricSection
                      title="Latency"
                      rows={[
                        [
                          "Time to first visible content (TTFT)",
                          formatMetric(metrics.ttft_ms, "ms"),
                        ],
                        [
                          "Time to first body bytes (TTFB)",
                          formatMetric(metrics.ttfb_ms, "ms"),
                        ],
                        ["E2E Latency", formatMetric(metrics.e2e_ms, "ms")],
                        [
                          "Observed decode window",
                          formatMetric(metrics.decode_ms, "ms"),
                        ],
                        [
                          "Server prefill",
                          formatMetric(metrics.prefill_ms, "ms"),
                        ],
                        [
                          "Server decode",
                          formatMetric(metrics.server_decode_ms, "ms"),
                        ],
                        [
                          "Connection",
                          formatMetric(metrics.connection_ms, "ms"),
                        ],
                        ["DNS", formatMetric(metrics.dns_ms, "ms")],
                        ["TCP", formatMetric(metrics.tcp_ms, "ms")],
                        ["TLS", formatMetric(metrics.tls_ms, "ms")],
                      ]}
                    />
                    <Note>
                      Timings are backend monotonic measurements. Connection
                      phases and server prefill/decode are unavailable when not
                      exposed; TTFT is not a prefill measurement. The reply is
                      shown as it streams in.
                    </Note>
                  </>
                )}
              </TabsContent>
              <TabsContent value="throughput" className="space-y-6">
                {selected && metrics && location && (
                  <>
                    <MetricSection
                      title="Throughput and token timing"
                      rows={[
                        [
                          "Output throughput",
                          formatMetric(metrics.output_tps, "tokens/s"),
                        ],
                        [
                          "Derived time per output token (TPOT)",
                          formatMetric(metrics.tpot_ms, "ms/token"),
                        ],
                        [
                          "True inter-token latency: mean",
                          formatMetric(metrics.itl_mean_ms, "ms"),
                        ],
                        [
                          "True inter-token latency: maximum",
                          formatMetric(metrics.itl_max_ms, "ms"),
                        ],
                        [
                          "True inter-token latency: standard deviation",
                          formatMetric(metrics.itl_stddev_ms, "ms"),
                        ],
                      ]}
                    />
                    <Note>
                      TPS uses API-reported output tokens (possibly including
                      reasoning) over the observed window after first visible
                      content. TPOT divides that window by output tokens minus
                      one. Neither is an estimate from visible-text
                      tokenization. SSE chunks may contain multiple tokens, so
                      they do not establish true per-token events or ITL.
                    </Note>
                    <MetricSection
                      title="Received content-chunk intervals (not token latency)"
                      rows={[
                        [
                          "Mean interval",
                          formatMetric(metrics.chunk_interval_mean_ms, "ms"),
                        ],
                        [
                          "Maximum interval",
                          formatMetric(metrics.chunk_interval_max_ms, "ms"),
                        ],
                        [
                          "Interval standard deviation",
                          formatMetric(metrics.chunk_interval_stddev_ms, "ms"),
                        ],
                      ]}
                    />
                  </>
                )}
              </TabsContent>
              <TabsContent value="usage" className="space-y-6">
                {selected && metrics && location && (
                  <>
                    <MetricSection
                      title="Usage and context"
                      rows={[
                        [
                          "Input tokens",
                          formatMetric(metrics.input_tokens, "tokens", 0),
                        ],
                        [
                          "Output tokens",
                          formatMetric(metrics.output_tokens, "tokens", 0),
                        ],
                        [
                          "Total tokens",
                          formatMetric(metrics.total_tokens, "tokens", 0),
                        ],
                        [
                          "Cached input tokens",
                          formatMetric(metrics.cached_tokens, "tokens", 0),
                        ],
                        [
                          "Reasoning tokens",
                          formatMetric(metrics.reasoning_tokens, "tokens", 0),
                        ],
                        [
                          "Known model context maximum",
                          formatMetric(selected.context_length, "tokens", 0),
                        ],
                        [
                          "Context utilization (input / known maximum)",
                          formatMetric(
                            contextUtilization(
                              metrics.input_tokens,
                              selected.context_length
                            ),
                            "%"
                          ),
                        ],
                      ]}
                    />
                    <ContextBar
                      percent={contextUtilization(
                        metrics.input_tokens,
                        selected.context_length
                      )}
                    />
                    <Note>
                      Usage is API-reported, not locally estimated. Missing
                      values are unavailable, not zero. Context utilization
                      requires a known model maximum.
                    </Note>
                  </>
                )}
              </TabsContent>
              <TabsContent value="reliability" className="space-y-6">
                <MetricSection
                  title="Reliability — all completed attempts this session"
                  rows={[
                    ["Attempt count", formatMetric(summary.count, "", 0)],
                    ["Errors", formatMetric(summary.errors, "", 0)],
                    ["Error rate", formatMetric(summary.errorRate, "%")],
                    ["Timeouts", formatMetric(summary.timeouts, "", 0)],
                    ["Timeout rate", formatMetric(summary.timeoutRate, "%")],
                    ["Retry count", formatMetric(summary.retries, "", 0)],
                    [
                      "HTTP 429 count",
                      formatMetric(summary.rateLimited, "", 0),
                    ],
                    [
                      "HTTP 5xx count",
                      formatMetric(summary.serverErrors, "", 0),
                    ],
                  ]}
                />
                <Note>
                  Rates use all completed attempts, including failures. Retry
                  counts reflect explicit retry attempts; no automatic retries
                  or fallback are performed.
                </Note>
              </TabsContent>
            </Tabs>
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
