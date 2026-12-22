-- Script breakdown: the model reads each scene for what it needs on the day
-- (extras, stunts, props, vehicles...) and suggests tags. Accepted tags live
-- in the screenplay document; these tables hold the runs, what has been read,
-- and every suggestion with the answer it got, so an answered one is never
-- suggested again for that scene.
CREATE TABLE IF NOT EXISTS screenplay_breakdown_runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  screenplay_id INTEGER NOT NULL REFERENCES screenplays(id) ON DELETE CASCADE,
  every_scene   INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'running', 'done', 'failed')),
  progress      TEXT NOT NULL DEFAULT '',
  error         TEXT,
  created_at    TEXT DEFAULT (datetime('now')),
  finished_at   TEXT
);
CREATE INDEX IF NOT EXISTS ix_screenplay_breakdown_runs ON screenplay_breakdown_runs(screenplay_id, id);

-- Scenes as last read (scene_id is the heading's element id); a scene whose
-- hash still matches is skipped by the next run.
CREATE TABLE IF NOT EXISTS screenplay_breakdown_scenes (
  screenplay_id INTEGER NOT NULL REFERENCES screenplays(id) ON DELETE CASCADE,
  scene_id      TEXT NOT NULL,
  hash          TEXT NOT NULL,
  summary       TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (screenplay_id, scene_id)
);

CREATE TABLE IF NOT EXISTS screenplay_breakdown_suggestions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  screenplay_id INTEGER NOT NULL REFERENCES screenplays(id) ON DELETE CASCADE,
  scene_id      TEXT NOT NULL,
  cat           TEXT NOT NULL,
  name          TEXT NOT NULL,
  quote         TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'accepted', 'dismissed')),
  created_at    TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_screenplay_breakdown_suggestions ON screenplay_breakdown_suggestions(screenplay_id, status);
