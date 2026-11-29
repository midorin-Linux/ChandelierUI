import { pathToRoot } from "./sessionTree.ts"
import type { SessionData } from "../types/session.ts"

/** The current branch as Markdown; message contents are already Markdown, so they pass through as-is. */
export function chatToMarkdown(title: string, data: SessionData): string {
  const parts = [`# ${title || "Untitled"}`]
  if (data.model) parts.push(`Model: \`${data.model}\``)
  if (data.system_prompt.trim())
    parts.push(`## System\n\n${data.system_prompt}`)
  for (const node of pathToRoot(
    data.messages,
    data.branches[data.current_branch] ?? null
  )) {
    const reasoning = node.reasoning?.trim()
      ? `<details>\n<summary>Reasoning</summary>\n\n${node.reasoning}\n\n</details>\n\n`
      : ""
    parts.push(
      `## ${node.role === "user" ? "User" : "Assistant"}\n\n${reasoning}${node.content}`
    )
  }
  return parts.join("\n\n") + "\n"
}
