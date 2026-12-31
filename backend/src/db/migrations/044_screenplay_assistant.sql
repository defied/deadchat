-- The screenplay assistant: each member's private chat about a screenplay,
-- the improvement ideas it collects, when it last asked for one, and the
-- text of the professional sources it quotes.
CREATE TABLE IF NOT EXISTS screenplay_assistant_messages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  screenplay_id INTEGER NOT NULL REFERENCES screenplays(id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role          TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  -- advice | none (no source found) | media (asked to make media) | idea (sounds like an improvement idea) | other
  kind          TEXT NOT NULL DEFAULT 'other',
  body          TEXT NOT NULL DEFAULT '',
  -- JSON: [{advice, quote, source: {title, url, who, publisher, readAt}}]
  points        TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'done' CHECK(status IN ('queued', 'running', 'done', 'failed')),
  progress      TEXT NOT NULL DEFAULT '',
  created_at    TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_screenplay_assistant_messages ON screenplay_assistant_messages(screenplay_id, user_id, id);

-- Improvement ideas outlive the screenplay and the account they came from.
CREATE TABLE IF NOT EXISTS screenplay_feedback (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  screenplay_id INTEGER REFERENCES screenplays(id) ON DELETE SET NULL,
  -- The screenplay tab they were on.
  tab           TEXT NOT NULL DEFAULT '',
  -- What the assistant asked ('' when they offered it).
  question      TEXT NOT NULL DEFAULT '',
  body          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new', 'planned', 'done', 'declined')),
  note          TEXT NOT NULL DEFAULT '',
  created_at    TEXT DEFAULT (datetime('now')),
  updated_at    TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_screenplay_feedback ON screenplay_feedback(status, id);

CREATE TABLE IF NOT EXISTS screenplay_assistant_asks (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  turn    INTEGER NOT NULL DEFAULT 0,
  next_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS screenplay_source_pages (
  url        TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT '',
  text       TEXT NOT NULL DEFAULT '',
  error      TEXT,
  read_at    TEXT,
  checked_at TEXT NOT NULL DEFAULT (datetime('now'))
);
