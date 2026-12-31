// The UFO files database: its own Postgres with pgvector, separate from deadchat's SQLite.
// Migrations are numbered and applied once, inside a transaction each.

import { Pool, PoolClient, QueryResultRow } from 'pg';
import { ufoConfig } from './config';

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!ufoConfig.databaseUrl) throw new Error('UFO_DATABASE_URL is not set');
  if (!pool) {
    pool = new Pool({ connectionString: ufoConfig.databaseUrl, max: 8 });
    pool.on('error', (e) => console.error('[ufo-db] idle client error:', e.message));
  }
  return pool;
}

export async function q<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await getPool().query<T>(text, params)).rows;
}

export async function one<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<T | null> {
  return (await q<T>(text, params))[0] ?? null;
}

export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** pgvector literal for a number array. */
export const vec = (v: number[]): string => `[${v.map((x) => (Number.isFinite(x) ? x : 0)).join(',')}]`;

const MIGRATIONS: Array<{ id: number; sql: string }> = [
  {
    id: 1,
    sql: `
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- One downloaded file. Identical files (same sha256) are kept once; the others point at it.
CREATE TABLE sources (
  id            bigserial PRIMARY KEY,
  path          text NOT NULL UNIQUE,          -- relative to UFO_DATA_DIR
  bytes         bigint NOT NULL,
  mtime         timestamptz,
  sha256        text,
  kind          text NOT NULL,                 -- pdf | image | video | audio | text | other
  collection    text,                          -- e.g. "war.gov release 9", "NARA RG 615"
  duplicate_of  bigint REFERENCES sources(id),
  pages         int,
  status        text NOT NULL DEFAULT 'new',   -- new | ready | skipped | failed
  error         text,
  meta          jsonb NOT NULL DEFAULT '{}',
  added_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sources_sha ON sources(sha256);
CREATE INDEX sources_kind ON sources(kind);

-- One page of a document (or the single page of an image), with its transcript.
CREATE TABLE pages (
  id          bigserial PRIMARY KEY,
  source_id   bigint NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  page_no     int NOT NULL,
  text        text,
  text_from   text,                            -- text-layer | ocr
  ocr_model   text,
  embedding   vector,
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(text, ''))) STORED,
  UNIQUE (source_id, page_no)
);
CREATE INDEX pages_tsv ON pages USING gin(tsv);

-- One reported incident, as written in a document. The same incident in two agencies'
-- files is two cases joined by a same_incident link.
CREATE TABLE cases (
  id                    bigserial PRIMARY KEY,
  source_id             bigint NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  page_from             int,
  page_to               int,
  title                 text NOT NULL,
  summary               text,
  occurred_at           timestamptz,           -- best date/time, UTC
  occurred_precision    text,                  -- minute | hour | day | month | year
  occurred_text         text,                  -- as written
  location_text         text,
  lat                   double precision,
  lon                   double precision,
  location_estimated    boolean NOT NULL DEFAULT true,
  duration_s            double precision,
  object_count          int,
  shape                 text,
  color                 text,
  size_text             text,
  speed_text            text,
  movement              text,
  sound                 text,
  direction_text        text,                  -- bearing/elevation as written
  azimuth_deg           double precision,
  elevation_deg         double precision,
  witnesses_count       int,
  witness_types         text,
  sensors               text,
  weather               text,
  official_explanation  text,
  agency                text,
  evidence              jsonb NOT NULL DEFAULT '{}',  -- field -> {quote, page, verified}
  unverified_fields     text[] NOT NULL DEFAULT '{}',
  extract_model         text,
  embedding             vector,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cases_source ON cases(source_id);
CREATE INDEX cases_when ON cases(occurred_at);
CREATE INDEX cases_title_trgm ON cases USING gin(title gin_trgm_ops);

CREATE TABLE case_links (
  case_a      bigint NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  case_b      bigint NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind        text NOT NULL,                   -- same_incident | similar
  score       double precision,
  reason      text,
  created_by  text NOT NULL DEFAULT 'pipeline', -- pipeline | user:<name> | mcp
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (case_a, case_b, kind),
  CHECK (case_a < case_b)
);

-- Videos and photos: technical details, a description, and for video the tracked path.
CREATE TABLE media (
  id            bigserial PRIMARY KEY,
  source_id     bigint NOT NULL UNIQUE REFERENCES sources(id) ON DELETE CASCADE,
  case_id       bigint REFERENCES cases(id) ON DELETE SET NULL,
  duration_s    double precision,
  fps           double precision,
  width         int,
  height        int,
  description   text,
  track         jsonb,                          -- tracker output: per-object points
  features      jsonb,                          -- trajectory summary used for comparison
  embedding     vector
);

-- Bright sky objects and the like checked against a case's time and place.
CREATE TABLE known_checks (
  case_id     bigint NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind        text NOT NULL,                    -- astronomy | ...
  result      jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (case_id, kind)
);

-- The pipeline's queue. One row per (stage, thing).
CREATE TABLE tasks (
  id           bigserial PRIMARY KEY,
  stage        text NOT NULL,
  ref_id       bigint NOT NULL DEFAULT 0,
  priority     int NOT NULL DEFAULT 0,
  status       text NOT NULL DEFAULT 'queued',  -- queued | running | done | failed
  attempts     int NOT NULL DEFAULT 0,
  error        text,
  run_after    timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  UNIQUE (stage, ref_id)
);
CREATE INDEX tasks_ready ON tasks(status, priority DESC, id) WHERE status = 'queued';

CREATE TABLE settings (key text PRIMARY KEY, value jsonb NOT NULL);
`,
  },
  {
    id: 2,
    sql: `
-- How much more a page looks like a sighting report than like paperwork (relevance.ts).
-- Its own table: updating pages would rewrite each row's entry in the vector index.
CREATE TABLE page_scores (
  page_id    bigint PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  relevance  real NOT NULL
);

-- Finished parts of a document that's still being read, so a restart picks up where it stopped.
CREATE TABLE extract_parts (
  source_id  bigint NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  part       text NOT NULL,                   -- hash of the model, thinking mode and text
  incidents  jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, part)
);
`,
  },
  {
    id: 3,
    sql: `
-- Which record of the government's own index (catalogData.json) a file is.
ALTER TABLE sources ADD COLUMN catalog_id text;
CREATE INDEX sources_catalog ON sources(catalog_id) WHERE catalog_id IS NOT NULL;

-- Links between files. official: the index pairs them; similar_file: their text is alike;
-- related: a person or an agent says they belong together.
CREATE TABLE source_links (
  source_a    bigint NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  source_b    bigint NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  score       double precision,
  reason      text,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_a, source_b, kind),
  CHECK (source_a < source_b)
);
CREATE INDEX source_links_b ON source_links(source_b);
CREATE INDEX IF NOT EXISTS case_links_b ON case_links(case_b);

-- The average of a file's page vectors.
CREATE TABLE source_vectors (
  source_id  bigint PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  embedding  vector NOT NULL
);
`,
  },
];

let migrated: Promise<void> | null = null;

/** Apply pending migrations (once per process). */
export function migrate(): Promise<void> {
  if (!migrated) {
    migrated = (async () => {
      await getPool().query('CREATE TABLE IF NOT EXISTS ufo_migrations (id int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
      const done = new Set((await q<{ id: number }>('SELECT id FROM ufo_migrations')).map((r) => r.id));
      for (const m of MIGRATIONS) {
        if (done.has(m.id)) continue;
        await tx(async (c) => {
          await c.query(m.sql);
          await c.query('INSERT INTO ufo_migrations (id) VALUES ($1)', [m.id]);
        });
        console.log(`[ufo-db] applied migration ${m.id}`);
      }
    })().catch((e) => {
      migrated = null;
      throw e;
    });
  }
  return migrated;
}

/**
 * HNSW indexes need a fixed dimension, which depends on the embedding model. Create them once the
 * first vectors exist (and again if the model changes to one of another size).
 */
export async function ensureVectorIndexes(): Promise<void> {
  for (const table of ['cases', 'pages', 'media']) {
    const r = await one<{ dim: number }>(`SELECT vector_dims(embedding) AS dim FROM ${table} WHERE embedding IS NOT NULL LIMIT 1`);
    if (!r) continue;
    const name = `${table}_embedding_${r.dim}`;
    const exists = await one('SELECT 1 FROM pg_indexes WHERE indexname = $1', [name]);
    if (exists) continue;
    console.log(`[ufo-db] creating ${name}`);
    await getPool().query(
      `CREATE INDEX IF NOT EXISTS ${name} ON ${table} USING hnsw ((embedding::vector(${r.dim})) vector_cosine_ops) WHERE vector_dims(embedding) = ${r.dim}`,
    );
  }
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const r = await one<{ value: T }>('SELECT value FROM settings WHERE key = $1', [key]);
  return r ? r.value : fallback;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await q('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)]);
}

export async function closePool(): Promise<void> {
  if (pool) await pool.end();
  pool = null;
  migrated = null;
}
