import type { ChatMessage, CompletionDelta, ToolCall } from "../types/chat.ts"

/**
 * The reply so far; `reasoning_ms` is set once thinking has ended. `tool_steps`
 * holds the tool calls and results so far; text the model wrote before a call
 * moves there with it.
 */
export type StreamMessage = ChatMessage & {
  reasoning_ms?: number
  tool_steps?: ChatMessage[]
}

export interface CompletionStream {
  attemptId: number
  isPending: boolean
  message: StreamMessage | null
}

type StreamEvent =
  | { type: "start"; attemptId: number }
  | {
      type: "delta"
      attemptId: number
      delta: CompletionDelta
      /** Thinking time, sent with the first content that follows reasoning. */
      reasoningMs?: number
    }
  | { type: "toolCall"; attemptId: number; call: ToolCall }
  | { type: "toolResult"; attemptId: number; id: string; content: string }
  | { type: "finish"; attemptId: number; succeeded: boolean }
  | { type: "reset" }

export function completionStream(
  state: CompletionStream,
  event: StreamEvent
): CompletionStream {
  if (event.type === "reset") {
    return { attemptId: 0, isPending: false, message: null }
  }
  if (event.type === "start") {
    return { attemptId: event.attemptId, isPending: true, message: null }
  }
  if (state.attemptId !== event.attemptId || !state.isPending) return state
  if (event.type === "finish") {
    return {
      ...state,
      isPending: false,
      message: event.succeeded ? null : state.message,
    }
  }
  const message: StreamMessage = state.message ?? {
    role: "assistant",
    content: "",
    reasoning: "",
  }
  if (event.type === "toolCall") {
    // The text so far belongs to this call; the next model call starts afresh.
    const { content, reasoning, tool_steps = [] } = message
    return {
      ...state,
      message: {
        role: "assistant",
        content: "",
        reasoning: "",
        tool_steps: [
          ...tool_steps,
          { role: "assistant", content, reasoning, tool_calls: [event.call] },
        ],
      },
    }
  }
  if (event.type === "toolResult") {
    return {
      ...state,
      message: {
        ...message,
        tool_steps: [
          ...(message.tool_steps ?? []),
          { role: "tool", content: event.content, tool_call_id: event.id },
        ],
      },
    }
  }
  if (!event.delta.content && !event.delta.reasoning) return state
  return {
    ...state,
    message: {
      role: "assistant",
      ...(state.message?.tool_steps && {
        tool_steps: state.message.tool_steps,
      }),
      content: (state.message?.content ?? "") + event.delta.content,
      reasoning: (state.message?.reasoning ?? "") + event.delta.reasoning,
      ...((event.reasoningMs ?? state.message?.reasoning_ms) !== undefined && {
        reasoning_ms: event.reasoningMs ?? state.message?.reasoning_ms,
      }),
    },
  }
}
