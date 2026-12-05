import assert from "node:assert/strict"
import { test } from "node:test"
import {
  callSummary,
  historyMessages,
  splitRun,
  toolActivity,
} from "./toolSteps.ts"
import type { ChatMessage } from "../types/chat.ts"

const call = (id: string, name: string, args = "{}") => ({
  id,
  name,
  arguments: args,
})
const steps: ChatMessage[] = [
  {
    role: "assistant",
    content: "",
    tool_calls: [
      call("a", "web_fetch", '{"url":"https://example.com"}'),
      call("b", "web_search", '{"query":"x"}'),
    ],
  },
  { role: "tool", content: "page", tool_call_id: "a" },
  { role: "tool", content: "Error: HTTP 404", tool_call_id: "b" },
  { role: "assistant", content: "", tool_calls: [call("c", "web_fetch")] },
]

test("tool activity pairs each call with its result", () => {
  const activity = toolActivity(steps)
  assert.deepEqual(
    activity.map(({ call, result }) => [call.id, result]),
    [
      ["a", { content: "page", isError: false }],
      ["b", { content: "Error: HTTP 404", isError: true }],
      ["c", undefined],
    ]
  )
})

test("a run splits into its reply and the steps before it", () => {
  const reply: ChatMessage = { role: "assistant", content: "Done" }
  assert.deepEqual(splitRun([...steps, reply]), { reply, steps })
  assert.equal(splitRun(steps), null, "a run that ended on a tool call")
  assert.equal(splitRun([]), null)
})

test("history puts each reply after its tool steps, without reasoning", () => {
  const messages = historyMessages([
    { role: "user", content: "Look it up" },
    {
      role: "assistant",
      content: "Found it",
      tool_steps: [{ ...steps[0], reasoning: "hmm" }, steps[1]],
    },
  ])
  assert.deepEqual(messages, [
    { role: "user", content: "Look it up" },
    { role: "assistant", content: "", tool_calls: steps[0].tool_calls },
    { role: "tool", content: "page", tool_call_id: "a" },
    { role: "assistant", content: "Found it" },
  ])
})

test("a call is summarized by its URL or query", () => {
  assert.equal(
    callSummary(call("a", "web_fetch", '{"url":"https://a"}')),
    "https://a"
  )
  assert.equal(callSummary(call("a", "web_search", '{"query":"q"}')), "q")
  assert.equal(callSummary(call("a", "get_current_time")), "")
  assert.equal(callSummary(call("a", "web_fetch", "{")), "")
})
