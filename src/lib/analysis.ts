import { i18n } from "../i18n/index.ts"
import type {
  AttemptRequest,
  CompletionAttempt,
  CompletionMetrics,
} from "../types/analysis"
import type { ProviderChatRequest } from "../types/chat"

/** Field by field, so message contents and anything secret can never be stored. */
export function toAttemptRequest(
  payload: ProviderChatRequest,
  systemPrompt: string,
  headMessageId: string
): AttemptRequest {
  return {
    base_url: payload.provider.base_url,
    model: payload.request.model,
    reasoning_effort: payload.request.reasoning_effort,
    system_prompt: systemPrompt,
    head_message_id: headMessageId,
  }
}

export function emptyMetrics(e2eMs: number): CompletionMetrics {
  return {
    ttft_ms: null,
    ttfb_ms: null,
    e2e_ms: e2eMs,
    decode_ms: null,
    prefill_ms: null,
    server_decode_ms: null,
    connection_ms: null,
    dns_ms: null,
    tcp_ms: null,
    tls_ms: null,
    output_tps: null,
    tpot_ms: null,
    chunk_interval_mean_ms: null,
    chunk_interval_max_ms: null,
    chunk_interval_stddev_ms: null,
    input_tokens: null,
    output_tokens: null,
    total_tokens: null,
    cached_tokens: null,
    reasoning_tokens: null,
    reasoning_chunks: null,
    http_status: null,
    finish_reason: null,
    timed_out: false,
  }
}

/** Stopped by the user. Attempts stored before `error_kind` existed cannot tell. */
export function isCancelled({ result }: CompletionAttempt): boolean {
  return result.error_kind === "cancelled"
}

/** A provider or network failure; a cancellation is not one. */
export function isFailed(attempt: CompletionAttempt): boolean {
  const { error, metrics } = attempt.result
  if (isCancelled(attempt)) return false
  return (
    error !== null ||
    metrics.timed_out ||
    (metrics.http_status !== null && metrics.http_status >= 400)
  )
}

/** Units `formatMetric` knows, each with its `analysis:units.*` key ("%" is not translated). */
const unitKeys = {
  ms: "ms",
  tps: "tps",
  tokens: "tokens",
  "tokens/s": "tokensPerSecond",
  "characters/s": "charactersPerSecond",
  "ms/token": "msPerToken",
} as const

export type MetricUnit = "" | "%" | keyof typeof unitKeys

const unitLabel = (unit: MetricUnit) =>
  unit === "" || unit === "%"
    ? unit
    : i18n.t(`analysis:units.${unitKeys[unit]}`)

export function formatMetric(
  value: number | null,
  unit: MetricUnit = "",
  digits = 2
): string {
  if (value === null || !Number.isFinite(value)) return i18n.t("unavailable")
  // Long timings read better in seconds.
  if (unit === "ms" && Math.abs(value) >= 1000)
    return `${(value / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${i18n.t("analysis:units.s")}`
  return `${value.toLocaleString(undefined, { maximumFractionDigits: digits })}${unit ? ` ${unitLabel(unit)}` : ""}`
}

export function contextUtilization(
  inputTokens: number | null,
  contextLength: number | null
): number | null {
  return inputTokens !== null && contextLength !== null && contextLength > 0
    ? (inputTokens / contextLength) * 100
    : null
}

export function summarizeAttempts(attempts: readonly CompletionAttempt[]) {
  let errors = 0
  let timeouts = 0
  let retries = 0
  let rateLimited = 0
  let serverErrors = 0
  let cancelled = 0
  for (const attempt of attempts) {
    const { metrics } = attempt.result
    if (isCancelled(attempt)) {
      cancelled++
      continue
    }
    if (isFailed(attempt)) errors++
    if (metrics.timed_out) timeouts++
    if (attempt.retry) retries++
    if (metrics.http_status === 429) rateLimited++
    if (
      metrics.http_status !== null &&
      metrics.http_status >= 500 &&
      metrics.http_status < 600
    )
      serverErrors++
  }
  // Rates leave cancellations out: the provider never got to finish them.
  const count = attempts.length - cancelled
  return {
    count,
    cancelled,
    errors,
    timeouts,
    retries,
    rateLimited,
    serverErrors,
    errorRate: count ? (errors / count) * 100 : null,
    timeoutRate: count ? (timeouts / count) * 100 : null,
  }
}

export function providerLocation(baseUrl: string) {
  try {
    const url = new URL(baseUrl.trim())
    const hostname = url.hostname.toLowerCase()
    const local =
      hostname === "localhost" ||
      hostname.endsWith(".localhost") ||
      /^127\./.test(hostname) ||
      hostname === "[::1]" ||
      hostname === "::1"
    return {
      provider: url.host,
      classification: i18n.t(
        local ? "analysis:location.local" : "analysis:location.external"
      ),
      endpoint: `${url.pathname.replace(/\/+$/, "")}/chat/completions`,
    }
  } catch {
    const unavailable = i18n.t("unavailable")
    return {
      provider: unavailable,
      classification: unavailable,
      endpoint: unavailable,
    }
  }
}

const finite = (values: readonly (number | null)[]) =>
  values.filter((v): v is number => v !== null && Number.isFinite(v))

/** Linear-interpolated quantile (0..1) of the finite values; null when there are none. */
export function quantile(
  values: readonly (number | null)[],
  q: number
): number | null {
  const sorted = finite(values).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/**
 * How `value` compares with the median of `others`, in percent (+ is larger).
 * Null with fewer than two values to compare against or a zero median.
 */
export function vsMedian(
  value: number | null,
  others: readonly (number | null)[]
): number | null {
  const known = finite(others)
  const median = quantile(known, 0.5)
  if (value === null || known.length < 2 || median === null || median <= 0)
    return null
  return ((value - median) / median) * 100
}

/** USD per million tokens, entered by the user per model. */
export interface ModelPrice {
  input: number
  output: number
}

/** Estimated USD for one attempt; null without a price or token usage. */
export function attemptCost(
  metrics: Pick<CompletionMetrics, "input_tokens" | "output_tokens">,
  price: ModelPrice | undefined
): number | null {
  if (!price || metrics.input_tokens === null || metrics.output_tokens === null)
    return null
  return (
    (metrics.input_tokens * price.input +
      metrics.output_tokens * price.output) /
    1_000_000
  )
}

export function formatCost(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd)) return i18n.t("unavailable")
  return `$${usd.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: usd < 1 ? 4 : 2,
  })}`
}

// ponytail: a fixed ~250 words/min (≈5 tokens/s) reader; per-language rates if it matters.
export const READING_TPS = 5

/** Output speed as a multiple of a typical reader; null without a measured TPS. */
export const readingMultiple = (tps: number | null) =>
  tps === null || !Number.isFinite(tps) ? null : tps / READING_TPS

/** Visible characters (reply + reasoning) per second over the observed decode window. */
export function charsPerSecond(attempt: CompletionAttempt): number | null {
  const { decode_ms } = attempt.result.metrics
  const chars = attempt.visible_chars
  return chars === undefined || decode_ms === null || decode_ms <= 0
    ? null
    : (chars * 1000) / decode_ms
}

/**
 * The longest gap between stream chunks when it stands out: at least 2 s and
 * 5× the mean gap. Null for a steady stream.
 */
export function longestPause(
  metrics: Pick<
    CompletionMetrics,
    "chunk_interval_max_ms" | "chunk_interval_mean_ms"
  >
): number | null {
  const { chunk_interval_max_ms: max, chunk_interval_mean_ms: mean } = metrics
  return max !== null && mean !== null && max >= 2000 && max >= mean * 5
    ? max
    : null
}

/** Per model, in first-use order: error rate over completed attempts, and median/p95 of the successful ones. */
export function modelStats(
  attempts: readonly CompletionAttempt[],
  prices: Readonly<Record<string, ModelPrice>> = {}
) {
  const byModel = new Map<string, CompletionAttempt[]>()
  for (const attempt of attempts) {
    if (isCancelled(attempt)) continue
    const list = byModel.get(attempt.request.model) ?? []
    list.push(attempt)
    byModel.set(attempt.request.model, list)
  }
  return [...byModel].map(([model, list]) => {
    const ok = list.filter((a) => !isFailed(a)).map((a) => a.result.metrics)
    const ttft = ok.map((m) => m.ttft_ms)
    const tps = ok.map((m) => m.output_tps)
    const costs = finite(
      list.map((a) => attemptCost(a.result.metrics, prices[model]))
    )
    return {
      model,
      count: list.length,
      errorRate: ((list.length - ok.length) / list.length) * 100,
      ttftMedian: quantile(ttft, 0.5),
      ttftP95: quantile(ttft, 0.95),
      tpsMedian: quantile(tps, 0.5),
      tpsP95: quantile(tps, 0.95),
      cost: costs.length ? costs.reduce((a, b) => a + b, 0) : null,
    }
  })
}

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? "" : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** One row per attempt: its request snapshot (no prompt or messages) and every metric. */
export function attemptsToCsv(attempts: readonly CompletionAttempt[]): string {
  const metricKeys = Object.keys(emptyMetrics(0)) as (keyof CompletionMetrics)[]
  const header = [
    "id",
    "started_at",
    "status",
    "model",
    "base_url",
    "reasoning_effort",
    "retry",
    "error",
    "visible_chars",
    ...metricKeys,
  ]
  const rows = attempts.map((a) => [
    a.id,
    a.started_at,
    isCancelled(a) ? "cancelled" : isFailed(a) ? "failed" : "succeeded",
    a.request.model,
    a.request.base_url,
    a.request.reasoning_effort,
    a.retry,
    a.result.error,
    a.visible_chars,
    ...metricKeys.map((key) => a.result.metrics[key]),
  ])
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n")
}
