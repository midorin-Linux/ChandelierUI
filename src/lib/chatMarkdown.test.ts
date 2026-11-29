import assert from "node:assert/strict"
import { test } from "node:test"
import { chatToMarkdown } from "./chatMarkdown.ts"
import type { MessageNode } from "../types/session.ts"

const node = (
  id: string,
  parent_id: string | null,
  role: MessageNode["role"],
  content: string,
  reasoning?: string
): MessageNode => ({ id, parent_id, role, content, reasoning, created_at: 0 })

test("exports only the current branch, with reasoning folded", () => {
  const md = chatToMarkdown("", {
    model: "m",
    reasoning_effort: "off",
    system_prompt: "Be brief.",
    provider_id: null,
    messages: [
      node("u", null, "user", "Hi"),
      node("a1", "u", "assistant", "Old"),
      node("a2", "u", "assistant", "**New**", "think"),
    ],
    branches: { main: "a1", "branch-2": "a2" },
    current_branch: "branch-2",
  })
  assert.equal(
    md,
    "# Untitled\n\nModel: `m`\n\n## System\n\nBe brief.\n\n## User\n\nHi\n\n" +
      "## Assistant\n\n<details>\n<summary>Reasoning</summary>\n\nthink\n\n</details>\n\n**New**\n"
  )
})
