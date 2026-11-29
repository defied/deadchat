-- Screenplays shared with other members. viewer: read and play everything;
-- editor: also write, set up shots, search and render. Only the owner (or an
-- admin) deletes the screenplay or changes who it's shared with.
CREATE TABLE IF NOT EXISTS screenplay_shares (
  screenplay_id INTEGER NOT NULL REFERENCES screenplays(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'viewer' CHECK(role IN ('viewer', 'editor')),
  shared_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (screenplay_id, user_id)
);
CREATE INDEX IF NOT EXISTS ix_screenplay_shares_user ON screenplay_shares(user_id);
