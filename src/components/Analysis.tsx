import { useState } from "react"
import type { ReactNode } from "react"
import { ChartColumnIcon, DownloadIcon, InfoIcon } from "lucide-react"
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
import { toast } from "sonner"
import { Input } from "@/src/components/ui/input"
import {
  attemptCost,
  attemptsToCsv,
  charsPerSecond,
  contextUtilization,
  formatCost,
  formatMetric,
  isCancelled,
  isFailed,
  longestPause,
  modelStats,
  providerLocation,
  readingMultiple,
  summarizeAttempts,
  vsMedian,
  type ModelPrice,
} from "@/src/lib/analysis"
import { setModelPrice, useSettingsStore } from "@/src/stores/settings"
import { exportAnalysis, type ExportFormat } from "@/src/lib/api"
import { errorHint } from "@/src/lib/errorHint"
import { errorMessage } from "@/src/lib/utils"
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
  caption,
}: {
  label: string
  help: string
  value: number | null
  unit: string
  digits?: number
  /** Percent versus the usual value for this model. */
  delta?: number | null
  higherIsBetter?: boolean
  caption?: string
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
      {caption && (
        <div className="truncate text-xs text-muted-foreground">{caption}</div>
      )}
    </div>
  )
}

/** One measure across this model's successful attempts; a point selects its attempt. */
function TrendChart({
  title,
  points,
  unit,
  selectedId,
  onSelect,
}: {
  title: string
  points: readonly { id: number; value: number }[]
  unit: string
  selectedId: number
  onSelect: (id: number) => void
}) {
  if (points.length < 2)
    return (
      <section className="space-y-1">
        <h3 className="font-medium">{title}</h3>
        <Note>Needs at least two successful attempts with this model.</Note>
      </section>
    )
  const [w, h, left, top, bottom] = [600, 150, 64, 10, 22]
  const max = Math.max(...points.map((p) => p.value)) * 1.1 || 1
  const x = (i: number) => left + (i / (points.length - 1)) * (w - left - 12)
  const y = (v: number) => top + (1 - v / max) * (h - top - bottom)
  return (
    <section className="space-y-1">
      <h3 className="font-medium">{title}</h3>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-auto w-full overflow-visible"
        role="group"
        aria-label={title}
      >
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line
              x1={left}
              x2={w - 12}
              y1={y(max * t)}
              y2={y(max * t)}
              className="stroke-border"
              strokeWidth={1}
            />
            <text
              x={left - 8}
              y={y(max * t)}
              textAnchor="end"
              dominantBaseline="middle"
              className="fill-muted-foreground text-[11px] tabular-nums"
            >
              {formatMetric(max * t, unit, 0)}
            </text>
          </g>
        ))}
        {[0, points.length - 1].map((i) => (
          <text
            key={i}
            x={x(i)}
            y={h - 4}
            textAnchor={i === 0 ? "start" : "end"}
            className="fill-muted-foreground text-[11px]"
          >
            #{points[i].id}
          </text>
        ))}
        <polyline
          points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")}
          fill="none"
          className="stroke-sky-600 dark:stroke-sky-400"
          strokeWidth={2}
          strokeLinejoin="round"
        />
        {points.map((p, i) => {
          const label = `#${p.id}: ${formatMetric(p.value, unit)}`
          const selected = p.id === selectedId
          return (
            <g
              key={p.id}
              role="button"
              tabIndex={0}
              aria-label={`Show attempt ${label}`}
              aria-pressed={selected}
              className="cursor-pointer outline-none [&:focus-visible>circle:last-child]:stroke-ring"
              onClick={() => onSelect(p.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault()
                  onSelect(p.id)
                }
              }}
            >
              <title>{label}</title>
              <circle cx={x(i)} cy={y(p.value)} r={12} fill="transparent" />
              <circle
                cx={x(i)}
                cy={y(p.value)}
                r={selected ? 6 : 4}
                className={`fill-sky-600 dark:fill-sky-400 ${selected ? "stroke-foreground" : "stroke-background"}`}
                strokeWidth={2}
              />
            </g>
          )
        })}
      </svg>
    </section>
  )
}

function ModelTable({ rows }: { rows: ReturnType<typeof modelStats> }) {
  const range = (median: number | null, p95: number | null, unit: string) =>
    median === null
      ? "—"
      : `${formatMetric(median, unit)} / ${formatMetric(p95, unit)}`
  return (
    <section className="space-y-2">
      <h3 className="font-medium">Models in this session</h3>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm tabular-nums">
          <thead className="text-left text-xs text-muted-foreground">
            <tr className="border-b">
              <th className="px-3 py-2 font-normal">Model</th>
              <th className="px-3 py-2 font-normal">Attempts</th>
              <th className="px-3 py-2 font-normal">Error rate</th>
              <th className="px-3 py-2 font-normal">TTFT median / p95</th>
              <th className="px-3 py-2 font-normal">TPS median / p95</th>
              <th className="px-3 py-2 font-normal">Est. cost</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.model} className="border-b last:border-0">
                <td className="max-w-48 truncate px-3 py-2" title={row.model}>
                  {row.model}
                </td>
                <td className="px-3 py-2">{row.count}</td>
                <td className="px-3 py-2">
                  {formatMetric(row.errorRate, "%", 0)}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {range(row.ttftMedian, row.ttftP95, "ms")}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {range(row.tpsMedian, row.tpsP95, "tps")}
                </td>
                <td className="px-3 py-2">
                  {row.cost === null ? "—" : formatCost(row.cost)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/** Empty fields mean "no price"; one field alone counts the other as free. */
function PriceInputs({ model }: { model: string }) {
  const price = useSettingsStore((s) => s.modelPrices[model])
  const change = (field: keyof ModelPrice, text: string) => {
    const other = field === "input" ? "output" : "input"
    if (text === "" && !price?.[other]) return setModelPrice(model, null)
    const value = text === "" ? 0 : Number(text)
    if (!Number.isFinite(value) || value < 0) return
    setModelPrice(model, {
      input: price?.input ?? 0,
      output: price?.output ?? 0,
      [field]: value,
    })
  }
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {(["input", "output"] as const).map((field) => (
        <label key={field} className="space-y-1 text-xs text-muted-foreground">
          <span>
            {field === "input" ? "Input" : "Output"} price, USD per 1M tokens
          </span>
          <Input
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            placeholder="Not set"
            value={price?.[field] ?? ""}
            onChange={(e) => change(field, e.target.value)}
          />
        </label>
      ))}
    </div>
  )
}

async function runExport(
  format: ExportFormat,
  attempts: readonly CompletionAttempt[]
) {
  try {
    const path = await exportAnalysis(
      format,
      format === "csv"
        ? attemptsToCsv(attempts)
        : JSON.stringify(attempts, null, 2)
    )
    toast.success(`Exported ${format.toUpperCase()}`, { description: path })
  } catch (cause) {
    toast.error(`Could not export ${format.toUpperCase()}`, {
      description: errorMessage(cause),
    })
  }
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
  onSelect,
}: {
  selected: CompletionAttempt
  attempts: readonly CompletionAttempt[]
  onSelect: (id: number) => void
}) {
  const metrics = selected.result.metrics
  const model = selected.request.model
  const prices = useSettingsStore((s) => s.modelPrices)
  const stats = modelStats(attempts, prices)
  const cost = attemptCost(metrics, prices[model])
  const sessionCost = stats.find((row) => row.model === model)?.cost ?? null
  const reading = readingMultiple(metrics.output_tps)
  const pause = longestPause(metrics)
  // This model's successful attempts, oldest first, for the trend charts.
  const trend = attempts.filter(
    (a) => a.request.model === model && !isFailed(a) && !isCancelled(a)
  )
  const points = (pick: (a: CompletionAttempt) => number | null) =>
    trend.flatMap((a) => {
      const value = pick(a)
      return value === null ? [] : [{ id: a.id, value }]
    })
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
  // Providers that do not report reasoning tokens get a lower bound from the
  // stream: each chunk with reasoning holds at least one token. Older attempts lack it.
  const reasoningEstimated =
    metrics.reasoning_tokens === null && metrics.reasoning_chunks != null
  const reasoningTokens =
    metrics.reasoning_tokens ?? metrics.reasoning_chunks ?? null
  const answerTokens = minus(metrics.output_tokens, reasoningTokens ?? 0)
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
            caption={
              reading === null
                ? undefined
                : `≈ ${reading.toFixed(1)}× reading speed`
            }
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
          <TabsTrigger value="history">History</TabsTrigger>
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
          {pause !== null && (
            <p
              role="status"
              className="rounded-md border border-amber-500/50 px-3 py-2 text-sm"
            >
              ⚠ The stream stalled: its longest pause was{" "}
              {formatMetric(pause, "ms")}, against a usual gap of{" "}
              {formatMetric(metrics.chunk_interval_mean_ms, "ms")}. A busy
              provider or a slow network is the usual cause.
            </p>
          )}
          <MetricSection
            title="Throughput and token timing"
            rows={[
              [
                "Output throughput",
                formatMetric(metrics.output_tps, "tokens/s"),
              ],
              [
                "Visible text speed",
                formatMetric(charsPerSecond(selected), "characters/s", 0),
              ],
              [
                "Compared with reading speed",
                reading === null
                  ? "Unavailable"
                  : `≈ ${reading.toFixed(1)}× a typical reader`,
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
            Reading speed assumes about 250 words a minute (≈ 5 tokens/s).
          </Note>
        </TabsContent>
        <TabsContent value="usage" className="space-y-6">
          <StackedBar
            unit="tokens"
            digits={0}
            segments={[
              ["Input", freshInput, "bg-sky-500"],
              ["Cached input", metrics.cached_tokens, "bg-cyan-300"],
              ["Reasoning", reasoningTokens, "bg-amber-500"],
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
                reasoningEstimated
                  ? `≥ ${formatMetric(reasoningTokens, "tokens", 0)}`
                  : formatMetric(reasoningTokens, "tokens", 0),
              ],
              [
                "Answer tokens (output − reasoning)",
                reasoningEstimated
                  ? `≤ ${formatMetric(answerTokens, "tokens", 0)}`
                  : formatMetric(answerTokens, "tokens", 0),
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
            unavailable, not zero. When the provider does not report reasoning
            tokens, “≥” marks a lower bound counted from the stream. Context
            utilization requires a known model maximum.
          </Note>
          <MetricSection
            title="Estimated cost"
            rows={[
              ["This attempt", formatCost(cost)],
              [`This session with ${model}`, formatCost(sessionCost)],
            ]}
          />
          <PriceInputs model={model} />
          <Note>
            Enter this model’s prices to estimate cost; they are saved on this
            device for {model}. Cached input is priced as regular input, so
            providers with cache discounts cost less than shown.
          </Note>
        </TabsContent>
        <TabsContent value="reliability" className="space-y-6">
          <Reliability attempts={attempts} />
        </TabsContent>
        <TabsContent value="history" className="space-y-6">
          <TrendChart
            title={`TTFT over time · ${model}`}
            points={points((a) => a.result.metrics.ttft_ms)}
            unit="ms"
            selectedId={selected.id}
            onSelect={onSelect}
          />
          <TrendChart
            title={`Output TPS over time · ${model}`}
            points={points((a) => a.result.metrics.output_tps)}
            unit="tps"
            selectedId={selected.id}
            onSelect={onSelect}
          />
          <Note>
            Each point is a successful attempt; select one to show its details.
          </Note>
          <ModelTable rows={stats} />
          <Note>
            Medians and p95 use successful attempts; error rates use every
            completed attempt except cancelled ones.
          </Note>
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
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void runExport("csv", attempts)}
                  >
                    <DownloadIcon />
                    Export CSV
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void runExport("json", attempts)}
                  >
                    <DownloadIcon />
                    Export JSON
                  </Button>
                </div>
              </div>
              <AttemptDetails
                selected={selected}
                attempts={attempts}
                onSelect={setSelectedId}
              />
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
