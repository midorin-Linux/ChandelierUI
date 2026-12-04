-- One agent run: the model calls, tool calls and approvals behind one reply.
CREATE TABLE runs (
    id         TEXT PRIMARY KEY,           -- UUIDv7, sortable by creation time
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,           -- Unix ms
    ended_at   INTEGER NOT NULL,           -- Unix ms
    active_ms  INTEGER NOT NULL,           -- ended_at - started_at without approval waits
    status     TEXT NOT NULL CHECK (status IN ('completed', 'failed', 'cancelled', 'step_limit'))
) STRICT;
CREATE INDEX runs_by_session ON runs (session_id, started_at);

CREATE TABLE steps (
    run_id     TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    seq        INTEGER NOT NULL,           -- order within the run, from 0
    kind       TEXT NOT NULL CHECK (kind IN ('model_call', 'tool_call', 'approval')),
    started_at INTEGER NOT NULL,           -- Unix ms
    ended_at   INTEGER NOT NULL,           -- Unix ms
    data       TEXT NOT NULL CHECK (json_valid(data)),
    PRIMARY KEY (run_id, seq)
) STRICT, WITHOUT ROWID;
