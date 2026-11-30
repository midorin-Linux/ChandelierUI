import { i18n } from "../i18n/index.ts"
import type { SessionSummary } from "../types/session.ts"

export type SessionGroupId =
  "today" | "yesterday" | "previous7Days" | "previous30Days" | "older"

export interface SessionGroup {
  /** Also the `chat:groups.*` key of its heading. */
  id: SessionGroupId
  sessions: SessionSummary[]
}

const DAY = 24 * 60 * 60 * 1000

/**
 * Sessions matching `query` (case-insensitive, on the title), grouped by when
 * they were last updated. Keeps the given order inside each group; empty groups
 * are left out.
 */
export function groupSessions(
  sessions: readonly SessionSummary[],
  query: string,
  now = Date.now()
): SessionGroup[] {
  const midnight = new Date(now).setHours(0, 0, 0, 0)
  const bounds: [SessionGroupId, number][] = [
    ["today", midnight],
    ["yesterday", midnight - DAY],
    ["previous7Days", midnight - 7 * DAY],
    ["previous30Days", midnight - 30 * DAY],
    ["older", -Infinity],
  ]
  const needle = query.trim().toLowerCase()
  // An untitled chat is found by the name it is shown with.
  const untitled = i18n.t("untitled")
  const groups = bounds.map(([id]) => ({
    id,
    sessions: [] as SessionSummary[],
  }))
  for (const session of sessions) {
    const title = session.title || untitled
    if (needle && !title.toLowerCase().includes(needle)) continue
    const index = bounds.findIndex(([, from]) => session.updated_at >= from)
    groups[index].sessions.push(session)
  }
  return groups.filter((group) => group.sessions.length > 0)
}
