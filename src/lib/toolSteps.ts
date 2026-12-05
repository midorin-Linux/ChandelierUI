import type { ChatMessage, ToolCall } from "../types/chat.ts"

/** One tool call and, once it has run, what it returned. */
export interface ToolActivity {
  call: ToolCall
  /** Absent while the call runs or waits for approval, or when it was cut short. */
  result?: { content: string; isError: boolean }
}

// The agent reports a failed call to the model as "Error: <reason>" (see `run_agent`).
const isErrorResult = (content: string) => content.startsWith("Error: ")

/** The tool calls in `steps`, each with its result, in the order they were made. */
export function toolActivity(steps: readonly ChatMessage[]): ToolActivity[] {
  const results = new Map<string, string>()
  for (const step of steps)
    if (step.role === "tool" && step.tool_call_id)
      results.set(step.tool_call_id, step.content)
  return steps.flatMap((step) =>
    (step.tool_calls ?? []).map((call) => {
      const content = results.get(call.id)
      return content === undefined
        ? { call }
        : { call, result: { content, isError: isErrorResult(content) } }
    })
  )
}

/**
 * Splits the messages of a finished run into its final reply and the tool
 * steps before it. Null when the run stopped before the model answered.
 */
export function splitRun(
  messages: readonly ChatMessage[]
): { reply: ChatMessage; steps: ChatMessage[] } | null {
  const reply = messages[messages.length - 1]
  if (!reply || reply.role !== "assistant" || reply.tool_calls?.length)
    return null
  return { reply, steps: messages.slice(0, -1) }
}

/** The part of a message the model needs again: no reasoning. */
const forModel = ({
  role,
  content,
  tool_calls,
  tool_call_id,
}: ChatMessage) => ({
  role,
  content,
  ...(tool_calls?.length && { tool_calls }),
  ...(tool_call_id && { tool_call_id }),
})

/**
 * The conversation as sent to the model: each reply preceded by the tool calls
 * and results that led to it, so the model sees what it already looked up.
 */
export function historyMessages(
  nodes: readonly {
    role: "user" | "assistant"
    content: string
    tool_steps?: ChatMessage[]
  }[]
) {
  return nodes.flatMap(({ role, content, tool_steps }) => [
    ...(tool_steps ?? []).map(forModel),
    { role, content },
  ])
}

/** The argument shown next to a call's name: the URL or query, if it has one. */
export function callSummary(call: ToolCall): string {
  try {
    const args: unknown = JSON.parse(call.arguments)
    if (typeof args === "object" && args !== null) {
      const { url, query } = args as { url?: unknown; query?: unknown }
      if (typeof url === "string") return url
      if (typeof query === "string") return query
    }
  } catch {
    // Shown as written below; the model may send arguments that do not parse.
  }
  return ""
}
