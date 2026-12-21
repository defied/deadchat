-- Script review: an LLM reads the whole script for errors and
-- inconsistencies (continuity, timeline, characters, props, logic, typos).
-- Each run is a background job; each thing it calls out is a note pinned to
-- the exact words in one script element ("el:<elementId>").
--
-- When the writer accepts a note they're telling the reviewer they aren't
-- worried about it: accepted notes are kept and given to every later review,
-- so the reviewer doesn't raise the same thing again.
CREATE TABLE IF NOT EXISTS screenplay_reviews (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  screenplay_id INTEGER NOT NULL REFERENCES screenplays(id) ON DELETE CASCADE,
  requested_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'running', 'done', 'failed')),
  progress      TEXT NOT NULL DEFAULT '',
  error         TEXT,
  created_at    TEXT DEFAULT (datetime('now')),
  finished_at   TEXT
);
CREATE INDEX IF NOT EXISTS ix_screenplay_reviews ON screenplay_reviews(screenplay_id, id);

CREATE TABLE IF NOT EXISTS screenplay_review_notes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  screenplay_id INTEGER NOT NULL REFERENCES screenplays(id) ON DELETE CASCADE,
  review_id     INTEGER REFERENCES screenplay_reviews(id) ON DELETE SET NULL,
  element_id    TEXT NOT NULL,
  quote         TEXT NOT NULL DEFAULT '',
  start_at      INTEGER,
  -- Other lines the note is about (JSON array of element ids), e.g. where a fact was first set up.
  related       TEXT NOT NULL DEFAULT '[]',
  kind          TEXT NOT NULL DEFAULT 'other',
  severity      TEXT NOT NULL DEFAULT 'medium',
  problem       TEXT NOT NULL,
  suggestion    TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'accepted')),
  accepted_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  accepted_at   TEXT,
  created_at    TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_screenplay_review_notes ON screenplay_review_notes(screenplay_id, status);
