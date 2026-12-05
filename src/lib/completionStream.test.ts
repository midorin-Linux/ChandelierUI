import assert from "node:assert/strict"
import { test } from "node:test"
import { completionStream, type CompletionStream } from "./completionStream.ts"

test("attempts accumulate, finish and ignore stale events", () => {
  let state: CompletionStream = {
    attemptId: 0,
    isPending: false,
    message: null,
  }
  state = completionStream(state, { type: "start", attemptId: 1 })
  const delta = { content: "", reasoning: "Checking " }
  state = completionStream(state, { type: "delta", attemptId: 1, delta })
  state = completionStream(state, {
    type: "delta",
    attemptId: 1,
    delta: { content: "Answer", reasoning: "the source" },
  })
  assert(
    state.message?.content === "Answer" &&
      state.message.reasoning === "Checking the source",
    "Content and reasoning accumulate independently"
  )
  state = completionStream(state, {
    type: "finish",
    attemptId: 1,
    succeeded: false,
  })
  assert(
    !state.isPending && state.message?.content === "Answer",
    "Failure preserves partial output separately from history"
  )
  assert(
    completionStream(state, { type: "delta", attemptId: 1, delta }) === state,
    "Late data after failure cannot rewrite partial output"
  )
  state = completionStream(state, { type: "start", attemptId: 2 })
  assert(
    state.isPending && state.message === null,
    "Retry clears old partial output"
  )
  assert(
    completionStream(state, { type: "delta", attemptId: 1, delta }) === state,
    "Old attempt deltas cannot modify a new attempt"
  )
  assert(
    completionStream(state, {
      type: "finish",
      attemptId: 1,
      succeeded: true,
    }) === state,
    "Old attempt completion cannot finish a new attempt"
  )
  assert(
    completionStream(state, {
      type: "delta",
      attemptId: 2,
      delta: { content: "", reasoning: "" },
    }) === state,
    "Empty deltas do not create empty messages"
  )
  state = completionStream(state, { type: "delta", attemptId: 2, delta })
  state = completionStream(state, {
    type: "finish",
    attemptId: 2,
    succeeded: true,
  })
  assert(
    !state.isPending && state.message === null,
    "Success removes the partial when the final message replaces it"
  )
  assert(
    completionStream(state, { type: "delta", attemptId: 2, delta }) === state,
    "Late data after success cannot resurrect a duplicate message"
  )
})

test("reset drops a failed partial message", () => {
  assert(
    completionStream(
      {
        attemptId: 4,
        isPending: false,
        message: { role: "assistant", content: "x" },
      },
      { type: "reset" }
    ).message === null,
    "Reset must drop a failed partial message when switching sessions"
  )
})

test("the thinking time is kept once set", () => {
  let state = completionStream(
    { attemptId: 0, isPending: false, message: null },
    { type: "start", attemptId: 1 }
  )
  const delta = (content: string, reasoning: string, reasoningMs?: number) =>
    (state = completionStream(state, {
      type: "delta",
      attemptId: 1,
      delta: { content, reasoning },
      reasoningMs,
    }))
  delta("", "Hmm")
  assert.equal(state.message?.reasoning_ms, undefined, "Still thinking")
  delta("A", "", 1200)
  delta("B", "")
  assert.equal(state.message?.reasoning_ms, 1200)
  assert.equal(state.message?.content, "AB")
})

test("tool calls take the text before them and results follow", () => {
  let state: CompletionStream = completionStream(
    { attemptId: 0, isPending: false, message: null },
    { type: "start", attemptId: 1 }
  )
  state = completionStream(state, {
    type: "delta",
    attemptId: 1,
    delta: { content: "Let me check.", reasoning: "" },
  })
  const call = { id: "a", name: "web_fetch", arguments: "{}" }
  state = completionStream(state, { type: "toolCall", attemptId: 1, call })
  state = completionStream(state, {
    type: "toolResult",
    attemptId: 1,
    id: "a",
    content: "page",
  })
  state = completionStream(state, {
    type: "delta",
    attemptId: 1,
    delta: { content: "Done", reasoning: "" },
  })
  assert.deepEqual(state.message, {
    role: "assistant",
    content: "Done",
    reasoning: "",
    tool_steps: [
      {
        role: "assistant",
        content: "Let me check.",
        reasoning: "",
        tool_calls: [call],
      },
      { role: "tool", content: "page", tool_call_id: "a" },
    ],
  })
  const finished = completionStream(state, {
    type: "finish",
    attemptId: 1,
    succeeded: true,
  })
  assert.equal(
    completionStream(finished, { type: "toolCall", attemptId: 1, call }),
    finished,
    "Late tool events after the end are ignored"
  )
})
