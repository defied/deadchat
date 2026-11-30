-- Comments on highlighted text anywhere in a screenplay (script lines,
-- character and prop fields, the pitch, shot boxes...), with replies.
-- `field` names the text box (e.g. "el:<elementId>", "char:<id>:backstory");
-- `quote` is the highlighted text and start/end where it was when commented.
CREATE TABLE IF NOT EXISTS screenplay_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  screenplay_id INTEGER NOT NULL REFERENCES screenplays(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  parent_id INTEGER REFERENCES screenplay_comments(id) ON DELETE CASCADE,
  tab TEXT NOT NULL DEFAULT 'script',
  field TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  quote TEXT NOT NULL DEFAULT '',
  start_at INTEGER,
  end_at INTEGER,
  body TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (datetime('now')),
  edited_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_screenplay_comments_sp ON screenplay_comments(screenplay_id);
