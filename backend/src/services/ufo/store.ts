// Reading the UFO database for the UFO Files tab and the MCP tools. Every answer carries where it
// came from (file, page, quote) so a reader can check it.

import fs from 'fs';
import { q, one, vec, getSetting, setSetting } from './db';
import { counts, recentFailures, enqueue, retryFailed, type Stage } from './tasks';
import { embed, GatewayError } from './gateway';
import { similarity, type Features } from './trajectory';
import { countArchives, pageImage, type Kind } from './files';
import { ufoConfig } from './config';
import { checkSky } from './known';
import { fileLabel } from './graph';

export interface CaseSummary {
  id: number;
  title: string;
  summary: string | null;
  occurred_at: string | null;
  occurred_precision: string | null;
  location_text: string | null;
  lat: number | null;
  lon: number | null;
  shape: string | null;
  official_explanation: string | null;
  agency: string | null;
  source_id: number;
  source_path: string;
  page_from: number | null;
  score?: number;
}

const SUMMARY_COLS = `c.id::int, c.title, c.summary, c.occurred_at, c.occurred_precision, c.location_text, c.lat, c.lon, c.shape,
  c.official_explanation, c.agency, c.source_id::int, s.path AS source_path, c.page_from`;

interface ExtractProgress {
  path: string;
  part: number;
  parts: number;
  pages: number;
  started: string;
  partStarted: string;
}
interface ModeResult {
  seconds: number;
  incidents: number;
  verified: number;
}
interface ThinkingCheck {
  at: string;
  passages: number;
  off: ModeResult;
  on: ModeResult;
}

export async function status() {
  const [stages, failures, totals, paused, archives, modelCheck, trackerDown] = await Promise.all([
    counts(),
    recentFailures(10),
    one<{ sources: number; duplicates: number; documents: number; videos: number; pages: number; pages_ocr: number; cases: number; links: number; media: number; bytes: string }>(
      `SELECT
         (SELECT count(*)::int FROM sources) AS sources,
         (SELECT count(*)::int FROM sources WHERE duplicate_of IS NOT NULL) AS duplicates,
         (SELECT count(*)::int FROM sources WHERE kind IN ('pdf','image','text') AND duplicate_of IS NULL) AS documents,
         (SELECT count(*)::int FROM sources WHERE kind = 'video' AND duplicate_of IS NULL) AS videos,
         (SELECT count(*)::int FROM pages) AS pages,
         (SELECT count(*)::int FROM pages WHERE text_from = 'ocr') AS pages_ocr,
         (SELECT count(*)::int FROM cases) AS cases,
         (SELECT count(*) FROM case_links)::int + (SELECT count(*) FROM source_links)::int AS links,
         (SELECT count(*)::int FROM media) AS media,
         (SELECT coalesce(sum(bytes), 0)::text FROM sources WHERE duplicate_of IS NULL) AS bytes`,
    ),
    getSetting('paused', false),
    countArchives().catch(() => 0),
    getSetting<{ at: string; backend: string; ok: boolean; results: Array<{ model: string; ok: boolean; where: string | null; note: string }> } | null>('model_check', null),
    getSetting<{ at: string; error: string } | null>('tracker_down', null),
  ]);
  const running = stages.find((s) => s.stage === 'extract')?.running ? await getSetting<ExtractProgress | null>('extract_progress', null) : null;
  const [thinkingCheck, readAll, skipped] = await Promise.all([
    getSetting<ThinkingCheck | null>('thinking_check', null),
    getSetting('extract_all', false),
    one<{ documents: number; pages: number }>(
      `SELECT count(*)::int AS documents, coalesce(sum((meta->>'extract_skipped')::int), 0)::int AS pages FROM sources WHERE (meta->>'extract_skipped')::int > 0`,
    ),
  ]);
  return {
    extracting: running,
    thinking: ufoConfig.thinking,
    thinkingCheck,
    skipped: { ...skipped!, readAll: readAll || ufoConfig.extractAllPages },
    paused,
    dataDir: ufoConfig.dataDir,
    archivesToExtract: archives,
    models: { ocr: ufoConfig.ocrModel, extract: ufoConfig.extractModel, embed: ufoConfig.embedModel, vision: ufoConfig.visionModel, tracker: ufoConfig.trackerUrl || null },
    backend: ufoConfig.backend,
    modelCheck,
    trackerDown: ufoConfig.trackerUrl ? trackerDown : null,
    totals,
    stages,
    failures,
  };
}

export async function setPaused(paused: boolean): Promise<void> {
  await setSetting('paused', paused);
}

export async function startScan(): Promise<void> {
  await enqueue('scan', 0, 10, true);
}

/** Read the pages that were skipped as unlikely to hold a sighting: re-read their documents in full, after everything else. */
export async function readSkipped(): Promise<number> {
  await setSetting('extract_all', true);
  const r = await q(
    `UPDATE tasks SET status = 'queued', attempts = 0, error = NULL, run_after = now(), priority = -200
     WHERE stage = 'extract' AND status = 'done' AND ref_id IN (SELECT id FROM sources WHERE (meta->>'extract_skipped')::int > 0) RETURNING id`,
  );
  return r.length;
}

export { retryFailed };

export interface CaseQuery {
  text?: string;
  /** Meaning-based search with the embedding model instead of keywords. */
  semantic?: boolean;
  from?: string;
  to?: string;
  shape?: string;
  agency?: string;
  near?: { lat: number; lon: number; km: number };
  explained?: 'explained' | 'unexplained';
  limit?: number;
  offset?: number;
}

/** A search's embedding, or null while the GPU box is paused: the search then matches words instead. */
async function queryVector(text: string): Promise<number[] | null> {
  try {
    return (await embed([text], true))[0];
  } catch (e) {
    if (e instanceof GatewayError && e.code === 'gpu_paused') return null;
    throw e;
  }
}

export async function searchCases(o: CaseQuery): Promise<{ total: number; cases: CaseSummary[] }> {
  const where: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (o.from) where.push(`c.occurred_at >= ${p(o.from)}::timestamptz`);
  if (o.to) where.push(`c.occurred_at < (${p(o.to)}::date + 1)`);
  if (o.shape) where.push(`c.shape ILIKE ${p(`%${o.shape}%`)}`);
  if (o.agency) where.push(`c.agency ILIKE ${p(`%${o.agency}%`)}`);
  if (o.explained === 'explained') where.push(`c.official_explanation IS NOT NULL AND c.official_explanation !~* '(unknown|unidentified|insufficient|unexplained)'`);
  if (o.explained === 'unexplained') where.push(`(c.official_explanation IS NULL OR c.official_explanation ~* '(unknown|unidentified|insufficient|unexplained)')`);
  if (o.near) {
    // Bounding box first (index-friendly), exact distance after.
    const dLat = o.near.km / 111;
    const dLon = o.near.km / (111 * Math.max(0.1, Math.cos((o.near.lat * Math.PI) / 180)));
    where.push(`c.lat BETWEEN ${p(o.near.lat - dLat)} AND ${p(o.near.lat + dLat)} AND c.lon BETWEEN ${p(o.near.lon - dLon)} AND ${p(o.near.lon + dLon)}`);
  }
  const limit = Math.min(Math.max(o.limit ?? 25, 1), 200);
  const offset = Math.max(o.offset ?? 0, 0);
  let order = 'c.occurred_at NULLS LAST, c.id';
  let score = 'NULL::float';
  const text = o.text?.trim();
  let vectorParam: string | null = null;
  const v = text && o.semantic ? await queryVector(text) : null;
  if (text && v) {
    const dim = v.length;
    where.push(`vector_dims(c.embedding) = ${dim}`);
    vectorParam = vec(v);
    // Bound after the filters, so the count query can use the filters' parameters alone.
    const ref = `$${params.length + 1}`;
    score = `1 - (c.embedding::vector(${dim}) <=> ${ref}::vector(${dim}))`;
    order = `c.embedding::vector(${dim}) <=> ${ref}::vector(${dim})`;
  } else if (text) {
    const t = p(text);
    where.push(
      `(c.title ILIKE '%' || ${t} || '%' OR c.summary ILIKE '%' || ${t} || '%' OR c.location_text ILIKE '%' || ${t} || '%'
        OR c.shape ILIKE '%' || ${t} || '%' OR c.movement ILIKE '%' || ${t} || '%' OR s.path ILIKE '%' || ${t} || '%')`,
    );
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [total, rows] = await Promise.all([
    one<{ n: number }>(`SELECT count(*)::int AS n FROM cases c JOIN sources s ON s.id = c.source_id ${w}`, params),
    q<CaseSummary>(
      `SELECT ${SUMMARY_COLS}, ${score} AS score FROM cases c JOIN sources s ON s.id = c.source_id ${w} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`,
      vectorParam ? [...params, vectorParam] : params,
    ),
  ]);
  let cases = rows;
  if (o.near) {
    const { lat, lon, km: maxKm } = o.near;
    cases = cases.filter((c) => c.lat !== null && c.lon !== null && distanceKm(lat, lon, c.lat, c.lon) <= maxKm);
  }
  return { total: total?.n ?? 0, cases };
}

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

export async function getCase(id: number) {
  const c = await one<Record<string, unknown>>(
    `SELECT c.*, c.id::int, c.source_id::int, s.path AS source_path, s.collection, s.pages AS source_pages, s.kind AS source_kind
     FROM cases c JOIN sources s ON s.id = c.source_id WHERE c.id = $1`,
    [id],
  );
  if (!c) return null;
  delete c.embedding;
  const [links, checks] = await Promise.all([
    q(
      `SELECT l.kind, l.score, l.reason, l.created_by, o.id::int, o.title, o.occurred_at, o.location_text, s.path AS source_path
       FROM case_links l JOIN cases o ON o.id = CASE WHEN l.case_a = $1 THEN l.case_b ELSE l.case_a END
       JOIN sources s ON s.id = o.source_id
       WHERE l.case_a = $1 OR l.case_b = $1 ORDER BY l.kind DESC, l.score DESC NULLS LAST`,
      [id],
    ),
    q(`SELECT kind, result, created_at FROM known_checks WHERE case_id = $1`, [id]),
  ]);
  return { ...c, links, knownChecks: checks };
}

/** Cases whose descriptions are closest to this one's (any document but its own). */
export async function similarCases(id: number, limit = 10): Promise<CaseSummary[]> {
  const me = await one<{ dim: number; source_id: number }>('SELECT vector_dims(embedding) AS dim, source_id::int FROM cases WHERE id = $1 AND embedding IS NOT NULL', [id]);
  if (!me) return [];
  return q<CaseSummary>(
    `SELECT ${SUMMARY_COLS}, 1 - (c.embedding::vector(${me.dim}) <=> me.e) AS score
     FROM cases c JOIN sources s ON s.id = c.source_id, (SELECT embedding::vector(${me.dim}) AS e FROM cases WHERE id = $1) me
     WHERE c.id <> $1 AND c.source_id <> $2 AND vector_dims(c.embedding) = ${me.dim}
     ORDER BY c.embedding::vector(${me.dim}) <=> me.e LIMIT $3`,
    [id, me.source_id, Math.min(Math.max(limit, 1), 50)],
  );
}

export interface PageHit {
  source_id: number;
  source_path: string;
  page_no: number;
  snippet: string;
  score: number | null;
}

/** Search transcripts: keyword (Postgres full text) or meaning (page embeddings). */
export async function searchPages(text: string, semantic: boolean, limit = 20): Promise<PageHit[]> {
  const n = Math.min(Math.max(limit, 1), 100);
  const v = semantic ? await queryVector(text) : null;
  if (v) {
    const dim = v.length;
    return q<PageHit>(
      `SELECT p.source_id::int, s.path AS source_path, p.page_no, left(p.text, 400) AS snippet,
              1 - (p.embedding::vector(${dim}) <=> $1::vector(${dim})) AS score
       FROM pages p JOIN sources s ON s.id = p.source_id
       WHERE vector_dims(p.embedding) = ${dim}
       ORDER BY p.embedding::vector(${dim}) <=> $1::vector(${dim}) LIMIT ${n}`,
      [vec(v)],
    );
  }
  return q<PageHit>(
    `SELECT p.source_id::int, s.path AS source_path, p.page_no,
            ts_headline('english', p.text, websearch_to_tsquery('english', $1), 'MaxWords=60, MinWords=20, StartSel=«, StopSel=»') AS snippet,
            ts_rank(p.tsv, websearch_to_tsquery('english', $1)) AS score
     FROM pages p JOIN sources s ON s.id = p.source_id
     WHERE p.tsv @@ websearch_to_tsquery('english', $1)
     ORDER BY score DESC LIMIT ${n}`,
    [text],
  );
}

export async function getPage(sourceId: number, pageNo: number) {
  return one<{ source_id: number; source_path: string; page_no: number; pages: number | null; text: string | null; text_from: string | null; ocr_model: string | null }>(
    `SELECT p.source_id::int, s.path AS source_path, p.page_no, s.pages, p.text, p.text_from, p.ocr_model
     FROM pages p JOIN sources s ON s.id = p.source_id WHERE p.source_id = $1 AND p.page_no = $2`,
    [sourceId, pageNo],
  );
}

/** A rendered page image (cached PNG path), for showing the original next to the transcript. */
export async function pageImagePath(sourceId: number, pageNo: number): Promise<string | null> {
  const s = await one<{ path: string; kind: Kind }>('SELECT path, kind FROM sources WHERE id = $1', [sourceId]);
  if (!s || (s.kind !== 'pdf' && s.kind !== 'image')) return null;
  const f = await pageImage(sourceId, s.path, s.kind, pageNo);
  return fs.existsSync(f) ? f : null;
}

export async function getSource(id: number) {
  return one<{ id: number; path: string; kind: string; bytes: string; pages: number | null; collection: string | null; status: string; error: string | null; duplicate_of: number | null }>(
    'SELECT id::int, path, kind, bytes::text, pages, collection, status, error, duplicate_of::int FROM sources WHERE id = $1',
    [id],
  );
}

export async function listMedia(limit = 100, offset = 0) {
  const rows = await q<{ source_path: string; catalog_id: string | null }>(
    `SELECT m.id::int, m.source_id::int, s.path AS source_path, s.kind, s.catalog_id, m.duration_s, m.width, m.height, m.description, m.features,
       (SELECT count(*)::int FROM source_links l JOIN sources o ON o.id = CASE WHEN l.source_a = s.id THEN l.source_b ELSE l.source_a END
        WHERE (l.source_a = s.id OR l.source_b = s.id) AND l.kind IN ('official', 'related') AND o.kind = 'pdf') AS reports
     FROM media m JOIN sources s ON s.id = m.source_id ORDER BY s.path LIMIT $1 OFFSET $2`,
    [Math.min(limit, 500), offset],
  );
  return rows.map((r) => ({ ...r, title: r.catalog_id ? fileLabel(r.source_path, r.catalog_id) : null }));
}

export async function getMedia(id: number) {
  return one(
    `SELECT m.id::int, m.source_id::int, m.case_id::int, s.path AS source_path, s.kind, m.duration_s, m.fps, m.width, m.height,
            m.description, m.track, m.features
     FROM media m JOIN sources s ON s.id = m.source_id WHERE m.id = $1`,
    [id],
  );
}

type FeatureRow = Features & { id: number; summary: string };

/** Videos whose tracked motion is most like this one's main tracked object. */
export async function compareTrajectories(mediaId: number, limit = 10) {
  const me = await one<{ features: FeatureRow[] | null; source_path: string }>(
    'SELECT m.features, s.path AS source_path FROM media m JOIN sources s ON s.id = m.source_id WHERE m.id = $1',
    [mediaId],
  );
  if (!me?.features?.length) return { error: 'This video has no tracked paths yet (is the tracker set up?).', matches: [] };
  const mine = me.features[0];
  const others = await q<{ id: number; source_path: string; features: FeatureRow[] }>(
    `SELECT m.id::int, s.path AS source_path, m.features FROM media m JOIN sources s ON s.id = m.source_id
     WHERE m.id <> $1 AND m.features IS NOT NULL AND jsonb_array_length(m.features) > 0`,
    [mediaId],
  );
  const matches = others
    .map((o) => {
      const best = o.features.map((f) => ({ f, s: similarity(mine, f) })).sort((a, b) => b.s - a.s)[0];
      return { media_id: o.id, source_path: o.source_path, similarity: +best.s.toFixed(3), motion: best.f.summary };
    })
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, Math.min(limit, 50));
  return { media_id: mediaId, source_path: me.source_path, motion: mine.summary, matches };
}

export async function addLink(a: number, b: number, kind: 'same_incident' | 'similar', reason: string, by: string): Promise<void> {
  if (a === b) throw new Error('a case cannot be linked to itself');
  const [x, y] = a < b ? [a, b] : [b, a];
  await q(
    `INSERT INTO case_links (case_a, case_b, kind, reason, created_by) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (case_a, case_b, kind) DO UPDATE SET reason = EXCLUDED.reason, created_by = EXCLUDED.created_by`,
    [x, y, kind, reason.slice(0, 1000), by],
  );
}

/** Ad-hoc sky check for any time and place (also used by MCP). */
export function skyAt(at: string, lat: number, lon: number, azimuth?: number, elevation?: number) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) throw new Error('at must be an ISO 8601 date-time, e.g. 1952-07-19T23:40:00-04:00');
  return checkSky(d, lat, lon, { azimuth: azimuth ?? null, elevation: elevation ?? null });
}

/** Cases per year, for the timeline. */
export async function timeline() {
  return q<{ year: number; n: number }>(
    `SELECT extract(year FROM occurred_at)::int AS year, count(*)::int AS n FROM cases WHERE occurred_at IS NOT NULL GROUP BY 1 ORDER BY 1`,
  );
}

/** Points for the map: cases with coordinates. */
export async function mapPoints(limit = 5000) {
  return q<{ id: number; lat: number; lon: number; title: string; year: number | null }>(
    `SELECT id::int, lat, lon, title, extract(year FROM occurred_at)::int AS year FROM cases WHERE lat IS NOT NULL AND lon IS NOT NULL LIMIT $1`,
    [limit],
  );
}

export async function requeue(stage: Stage, ref: number): Promise<void> {
  await enqueue(stage, ref, 5, true);
}
