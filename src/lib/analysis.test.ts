import assert from "node:assert/strict"
import { test } from "node:test"
import {
  attemptCost,
  attemptsToCsv,
  charsPerSecond,
  contextUtilization,
  emptyMetrics,
  formatMetric,
  isFailed,
  longestPause,
  modelStats,
  providerLocation,
  quantile,
  summarizeAttempts,
  toAttemptRequest,
  vsMedian,
} from "./analysis.ts"
import { pathToRoot } from "./sessionTree.ts"
import type { CompletionAttempt, CompletionMetrics } from "../types/analysis.ts"
import type { ProviderChatRequest } from "../types/chat.ts"
import type { MessageNode } from "../types/session.ts"

test("formatMetric", () => {
  assert(formatMetric(null) === "Unavailable", "Null must remain unavailable")
  assert(formatMetric(0) === "0", "Numeric zero must remain visible")
  assert(formatMetric(0, "ms") === "0 ms", "Zero timing must retain its unit")
  assert(formatMetric(999, "ms") === "999 ms", "Short timings stay in ms")
  assert(formatMetric(2400, "ms") === "2.4 s", "Long timings read in seconds")
  assert(
    formatMetric(Number.NaN) === "Unavailable",
    "Non-finite values must remain unavailable"
  )
})

test("vsMedian", () => {
  assert(vsMedian(150, [100, 100]) === 50, "Above the median is positive")
  assert(
    vsMedian(50, [100, 300, 50, 100]) === -50,
    "Even counts average the middle"
  )
  assert(vsMedian(100, [100]) === null, "One other value is too few")
  assert(vsMedian(null, [1, 2]) === null, "Unknown values do not compare")
  assert(vsMedian(5, [0, 0]) === null, "A zero median does not divide")
})

test("contextUtilization", () => {
  assert(
    contextUtilization(0, 100) === 0,
    "Zero input uses zero percent of a known context"
  )
  assert(
    contextUtilization(25, 100) === 25,
    "Context uses input divided by the known maximum"
  )
  assert(
    contextUtilization(25, null) === null,
    "Unknown context maximum must remain unavailable"
  )
  assert(
    contextUtilization(null, 100) === null,
    "Unknown input usage must remain unavailable"
  )
  assert(
    contextUtilization(25, 0) === null,
    "Zero context maximum must not divide by zero"
  )
})

const metrics: CompletionMetrics = {
  ...emptyMetrics(0),
  input_tokens: 0,
  output_tokens: 0,
  total_tokens: 0,
  http_status: 200,
  finish_reason: "stop",
}
function attempt(
  id: number,
  status: number | null,
  error: string | null,
  timedOut = false,
  retry = false
): CompletionAttempt {
  return {
    version: 1,
    id,
    started_at: "2026-11-15T00:00:00.000Z",
    retry,
    context_length: null,
    request: {
      base_url: "http://localhost:8000/v1",
      model: "test",
      reasoning_effort: "off",
      system_prompt: "",
      head_message_id: "u1",
    },
    result: {
      error,
      metrics: { ...metrics, http_status: status, timed_out: timedOut },
    },
  }
}

test("summarizeAttempts", () => {
  const empty = summarizeAttempts([])
  assert(
    empty.count === 0 && empty.errors === 0 && empty.retries === 0,
    "Empty history has zero observed counts"
  )
  assert(
    empty.errorRate === null && empty.timeoutRate === null,
    "Empty history has no measurable rates"
  )
  const summary = summarizeAttempts([
    attempt(1, 200, null),
    attempt(2, 429, "Rate limited"),
    attempt(3, 503, null, false, true),
    attempt(4, null, "Timed out", true, true),
  ])
  assert(
    summary.count === 4 && summary.errors === 3,
    "HTTP and network failures count once per attempt"
  )
  assert(
    summary.errorRate === 75 && summary.timeoutRate === 25,
    "Rates include all completed attempts"
  )
  assert(
    summary.timeouts === 1 && summary.retries === 2,
    "Timeout and explicit retry counts are independent"
  )
  assert(
    summary.rateLimited === 1 && summary.serverErrors === 1,
    "429 and 5xx statuses have separate counts"
  )
  assert(
    summarizeAttempts([attempt(1, null, null, true)]).errors === 1,
    "A timeout is an error even without an error string"
  )
  assert(
    summarizeAttempts([attempt(1, 600, "Error")]).serverErrors === 0,
    "Only 500–599 count as 5xx"
  )
})

test("cancelled attempts are neither errors nor counted in rates", () => {
  const cancelled: CompletionAttempt = {
    ...attempt(2, null, "Cancelled"),
    result: {
      ...attempt(2, null, "Cancelled").result,
      error_kind: "cancelled",
    },
  }
  assert(!isFailed(cancelled), "A cancellation is not a failure")
  const summary = summarizeAttempts([attempt(1, 500, "Error"), cancelled])
  assert(
    summary.count === 1 && summary.cancelled === 1 && summary.errorRate === 100,
    "Cancellations are counted apart and left out of rates"
  )
})

test("quantile", () => {
  assert(quantile([], 0.5) === null, "No values have no quantile")
  assert(quantile([3, null, 1, 2], 0.5) === 2, "Nulls are skipped")
  assert(quantile([0, 100], 0.95) === 95, "Quantiles interpolate")
})

test("cost, reading speed and pauses", () => {
  const usage = { input_tokens: 1_000_000, output_tokens: 500_000 }
  assert(attemptCost(usage, { input: 2, output: 8 }) === 6, "USD per 1M")
  assert(attemptCost(usage, undefined) === null, "No price, no cost")
  assert(
    attemptCost({ ...usage, output_tokens: null }, { input: 1, output: 1 }) ===
      null,
    "Missing usage is not zero cost"
  )
  const timed: CompletionAttempt = {
    ...attempt(1, 200, null),
    visible_chars: 300,
    result: {
      error: null,
      metrics: { ...metrics, decode_ms: 2000 },
    },
  }
  assert(charsPerSecond(timed) === 150, "Characters over the decode window")
  assert(
    charsPerSecond(attempt(1, 200, null)) === null,
    "Older attempts without a character count stay unavailable"
  )
  const pause = (max: number, mean: number) =>
    longestPause({ chunk_interval_max_ms: max, chunk_interval_mean_ms: mean })
  assert(pause(3000, 100) === 3000, "A long, unusual gap is a pause")
  assert(pause(1500, 100) === null, "Under 2 s is not a pause")
  assert(pause(3000, 1000) === null, "A uniformly slow stream has no pause")
})

test("modelStats", () => {
  const fast: CompletionAttempt = {
    ...attempt(1, 200, null),
    result: { error: null, metrics: { ...metrics, ttft_ms: 100 } },
  }
  const other: CompletionAttempt = {
    ...fast,
    id: 2,
    request: { ...fast.request, model: "other" },
  }
  const stats = modelStats([fast, attempt(3, 500, "Error"), other], {
    test: { input: 1, output: 1 },
  })
  assert(
    stats.length === 2 && stats[0].model === "test",
    "One row per model, first used first"
  )
  assert(
    stats[0].count === 2 && stats[0].errorRate === 50,
    "Failures count toward the error rate"
  )
  assert(stats[0].ttftMedian === 100, "Latency uses successful attempts only")
  assert(stats[0].cost === 0 && stats[1].cost === null, "Only priced models")
})

test("attemptsToCsv", () => {
  const csv = attemptsToCsv([attempt(1, 500, 'Bad "quote", here')]).split(
    "\r\n"
  )
  assert(csv.length === 2, "A header and one row")
  assert(csv[0].startsWith("id,started_at,status,model"), "Header first")
  assert(
    csv[1].includes('"Bad ""quote"", here"'),
    "Commas and quotes are escaped"
  )
  assert(!csv.join("").includes("system_prompt"), "Prompts are not exported")
})

test("providerLocation", () => {
  for (const base of [
    "http://localhost:8000/v1/",
    "http://127.0.0.2/v1",
    "http://[::1]/v1",
    "http://model.localhost/v1",
  ]) {
    const location = providerLocation(base)
    assert(
      location.classification === "Local (loopback)",
      `Loopback should be local: ${base}`
    )
    assert(
      location.endpoint === "/v1/chat/completions",
      "Endpoint must retain the base path without double slashes"
    )
  }
  assert(
    providerLocation("https://api.example.com/v1").classification ===
      "External",
    "Remote providers are external"
  )
  assert(
    providerLocation("http://localhost.example.com/v1").classification ===
      "External",
    "A hostname containing localhost is not loopback"
  )
  assert(
    providerLocation("not a URL").endpoint === "Unavailable",
    "Invalid URLs must not throw"
  )
  assert(
    providerLocation("https://api.example.com").endpoint ===
      "/chat/completions",
    "Root bases have a valid endpoint path"
  )
})

test("stored attempts keep only the request fields and reproduce the sent history", () => {
  const tree: MessageNode[] = [
    { id: "u1", parent_id: null, role: "user", content: "hi", created_at: 1 },
    {
      id: "a1",
      parent_id: "u1",
      role: "assistant",
      content: "yo",
      created_at: 2,
    },
    { id: "u2", parent_id: "a1", role: "user", content: "more", created_at: 3 },
  ]
  const systemPrompt = "be brief"
  const sent: ProviderChatRequest = {
    provider: { id: "preset-1", base_url: "https://api.example.com/v1" },
    request: {
      model: "test",
      reasoning_effort: "high",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: "hi" },
        { role: "assistant", content: "yo" },
        { role: "user", content: "more" },
      ],
    },
  }
  const stored: CompletionAttempt = {
    ...attempt(1, 200, null),
    request: toAttemptRequest(sent, systemPrompt, "u2"),
  }
  const storedJson = JSON.stringify(stored)
  assert(
    !storedJson.includes("preset-1"),
    "Stored attempts keep only the listed request fields"
  )
  assert(
    !storedJson.includes("more") && !("messages" in stored.request),
    "Stored attempts hold no message contents"
  )
  assert(!("message" in stored.result), "Stored results have no reply message")
  assert(
    JSON.stringify(sent.request.messages.slice(1)) ===
      JSON.stringify(
        pathToRoot(tree, stored.request.head_message_id).map(
          ({ role, content }) => ({ role, content })
        )
      ),
    "head_message_id reproduces the sent history"
  )
})
