// What each pipeline stage does. A stage takes one thing (a file, page or case), does its work,
// writes the result and queues whatever comes next. Every stage can be re-run safely.

import { createHash } from 'crypto';
import fs from 'fs';
import { fetchError, isTimeout } from '../../httpTimeouts';
import { q, one, vec, tx, ensureVectorIndexes, getSetting, setSetting } from './db';
import { pagesToRead, scorePages, triage } from './relevance';
import { ufoConfig, dataPath } from './config';
import * as files from './files';
import * as gateway from './gateway';
import { GatewayError } from './gateway';
import { enqueue, enqueueMany, type Stage } from './tasks';
import { EXTRACT_SYSTEM, windows, parseJsonReply, incidentsOf, toCase, dedupe, caseText, type CaseDraft, type PageText, type RawIncident } from './extract';
import { checkSky } from './known';
import { matchCatalog, queueCatalog, similarFiles } from './correlate';
import { features, describe, type Track } from './trajectory';

interface SourceRow {
  id: number;
  path: string;
  kind: files.Kind;
  bytes: number;
  sha256: string | null;
  pages: number | null;
}

const source = async (id: number) => {
  const s = await one<SourceRow>('SELECT id::int, path, kind, bytes, sha256, pages FROM sources WHERE id = $1', [id]);
  if (!s) throw new Error(`source ${id} not found`);
  return s;
};

// ---------- scan / register / split ----------

/** Walk the data folder; add new files and re-register changed ones. */
export async function scan(): Promise<{ seen: number; added: number }> {
  let seen = 0;
  let added = 0;
  let batch: files.FoundFile[] = [];
  const flush = async () => {
    if (!batch.length) return;
    const rows = await q<{ id: number; inserted: boolean }>(
      `INSERT INTO sources (path, bytes, mtime, kind, collection)
       SELECT * FROM unnest($1::text[], $2::bigint[], $3::timestamptz[], $4::text[], $5::text[])
       ON CONFLICT (path) DO UPDATE SET bytes = EXCLUDED.bytes, mtime = EXCLUDED.mtime, status = 'new', sha256 = NULL
         WHERE sources.bytes <> EXCLUDED.bytes OR sources.mtime <> EXCLUDED.mtime
       RETURNING id::int, (xmax = 0) AS inserted`,
      [
        batch.map((f) => f.rel),
        batch.map((f) => f.bytes),
        batch.map((f) => f.mtime.toISOString()),
        batch.map((f) => files.kindOf(f.rel)),
        batch.map((f) => files.collectionOf(f.rel)),
      ],
    );
    added += rows.filter((r) => r.inserted).length;
    // Changed files are re-registered from scratch.
    const changed = rows.filter((r) => !r.inserted).map((r) => r.id);
    if (changed.length) await q(`UPDATE tasks SET status = 'queued', attempts = 0, run_after = now() WHERE stage = 'register' AND ref_id = ANY($1)`, [changed]);
    await enqueueMany('register', rows.map((r) => r.id));
    batch = [];
  };
  for await (const f of files.walk()) {
    seen++;
    batch.push(f);
    if (batch.length >= 500) await flush();
  }
  await flush();
  return { seen, added };
}

/** Hash the file; a duplicate of one already registered is skipped, anything else moves on by kind. */
export async function register(id: number): Promise<void> {
  const s = await source(id);
  const sha = await files.sha256(s.path);
  const first = await one<{ id: number }>(
    'SELECT id::int FROM sources WHERE sha256 = $1 AND id <> $2 AND duplicate_of IS NULL ORDER BY id LIMIT 1',
    [sha, id],
  );
  if (first && first.id < id) {
    await q(`UPDATE sources SET sha256 = $2, duplicate_of = $3, status = 'skipped', error = NULL WHERE id = $1`, [id, sha, first.id]);
    return;
  }
  await q('UPDATE sources SET sha256 = $2, duplicate_of = NULL WHERE id = $1', [id, sha]);
  await queueCatalog();
  const next: Partial<Record<files.Kind, Stage>> = { pdf: 'split', image: 'split', text: 'split', video: 'media' };
  const stage = next[s.kind];
  if (stage) await enqueue(stage, id, 0, true);
  else await q(`UPDATE sources SET status = 'skipped', error = $2 WHERE id = $1`, [id, s.kind === 'audio' ? 'audio is not processed yet' : 'unsupported file type']);
}

/** Make a row per page; use a PDF's own text where it has enough, OCR the rest. */
export async function split(id: number): Promise<void> {
  const s = await source(id);
  const n = await files.pageCount(s.path, s.kind);
  await q('UPDATE sources SET pages = $2 WHERE id = $1', [id, n]);
  const needOcr: number[] = [];
  for (let p = 1; p <= n; p++) {
    let text: string | null = null;
    let from: string | null = null;
    if (s.kind === 'text') {
      text = await files.textFile(s.path);
      from = 'file';
    } else if (s.kind === 'pdf') {
      const layer = await files.pdfTextLayer(s.path, p).catch(() => '');
      if (layer.replace(/\s+/g, '').length >= ufoConfig.textLayerMinChars) {
        text = layer;
        from = 'text-layer';
      }
    }
    const row = await one<{ id: number }>(
      `INSERT INTO pages (source_id, page_no, text, text_from) VALUES ($1, $2, $3, $4)
       ON CONFLICT (source_id, page_no) DO UPDATE SET text = COALESCE(pages.text, EXCLUDED.text), text_from = COALESCE(pages.text_from, EXCLUDED.text_from)
       RETURNING id::int, (text IS NULL) AS missing`,
      [id, p, text, from],
    );
    if (row && text === null) needOcr.push(row.id);
  }
  await q(`UPDATE sources SET status = 'ready', error = NULL WHERE id = $1`, [id]);
  if (needOcr.length) await enqueueMany('ocr', needOcr);
  else await afterPagesChanged(id);
}

// ---------- ocr ----------

const OCR_PROMPT =
  'Transcribe all text on this page exactly as written, top to bottom, keeping line breaks. Keep spelling and ' +
  'punctuation as they are, including errors. Put handwriting as [handwritten: …], stamps as [stamp: …], and ' +
  'unreadable words as [illegible]. Redacted areas: [redacted]. If the page has no text, reply [no text]. ' +
  'Output only the transcription.';

export async function ocr(pageId: number): Promise<void> {
  const p = await one<{ source_id: number; page_no: number }>('SELECT source_id::int, page_no FROM pages WHERE id = $1', [pageId]);
  if (!p) return;
  const s = await source(p.source_id);
  const img = await files.pageImage(s.id, s.path, s.kind, p.page_no);
  const text = await gateway.chat({ model: ufoConfig.ocrModel, user: OCR_PROMPT, images: [await files.forModel(img)], maxTokens: 6000 });
  await q(`UPDATE pages SET text = $2, text_from = 'ocr', ocr_model = $3 WHERE id = $1`, [pageId, text || '[no text]', ufoConfig.ocrModel]);
  await afterPagesChanged(s.id);
}

/** Once every page of a source has text, queue what reads the whole document. */
async function afterPagesChanged(sourceId: number): Promise<void> {
  const left = await one<{ n: number }>('SELECT count(*)::int AS n FROM pages WHERE source_id = $1 AND text IS NULL', [sourceId]);
  if (left && left.n > 0) return;
  const s = await source(sourceId);
  // A single image with almost no text is a photo, not a document.
  if (s.kind === 'image' && (s.pages ?? 1) === 1) {
    const t = await one<{ text: string }>('SELECT text FROM pages WHERE source_id = $1', [sourceId]);
    if (!t || t.text.replace(/\[[^\]]*\]|\s+/g, '').length < 40) {
      await enqueue('media', sourceId, 0, true);
      return;
    }
  }
  await enqueue('extract', sourceId, 0, true);
  if (ufoConfig.embedPages) await enqueue('embed_pages', sourceId, -1, true);
}

// ---------- extract ----------

const CASE_COLS = [
  'page_from', 'page_to', 'title', 'summary', 'occurred_at', 'occurred_precision', 'occurred_text', 'location_text', 'lat', 'lon',
  'duration_s', 'object_count', 'shape', 'color', 'size_text', 'speed_text', 'movement', 'sound', 'direction_text', 'azimuth_deg',
  'elevation_deg', 'witnesses_count', 'witness_types', 'sensors', 'weather', 'official_explanation', 'agency', 'evidence', 'unverified_fields',
] as const;

/** What the model found in one stretch of a document. */
async function readWindow(s: { path: string; pages: number | null }, w: { from: number; to: number; text: string }, thinking = ufoConfig.thinking): Promise<RawIncident[]> {
  const reply = await gateway.chat({
    model: ufoConfig.extractModel,
    system: EXTRACT_SYSTEM,
    user: `Record: ${s.path}\nPages ${w.from}-${w.to} of ${s.pages ?? '?'}.\n\nTranscript:\n${w.text}`,
    maxTokens: 8000,
    thinking,
  });
  try {
    return incidentsOf(parseJsonReply(reply));
  } catch (e) {
    throw new Error(`could not read the model's JSON for pages ${w.from}-${w.to}: ${(e as Error).message}`);
  }
}

/** The pages of a document to send to the extraction model. */
async function pagesForExtract(sourceId: number): Promise<{ all: number; send: PageText[] }> {
  const read = () => q<PageText & { relevance: number | null; embedded: boolean }>(
    'SELECT p.page_no, p.text, s.relevance, p.embedding IS NOT NULL AS embedded FROM pages p LEFT JOIN page_scores s ON s.page_id = p.id WHERE p.source_id = $1 ORDER BY p.page_no', [sourceId]);
  let pages = await read();
  if (ufoConfig.extractAllPages || !ufoConfig.embedPages || (await getSetting('extract_all', false))) return { all: pages.length, send: pages };
  if (pages.some((p) => !p.embedded || p.relevance === null)) {
    await embedPages(sourceId);
    await scorePages(sourceId);
    pages = await read();
  }
  const keep = pagesToRead(pages, ufoConfig.relevanceMargin);
  return { all: pages.length, send: pages.filter((p) => keep.has(p.page_no)) };
}

export async function extract(sourceId: number): Promise<number> {
  const s = await source(sourceId);
  const { all, send: pages } = await pagesForExtract(sourceId);
  const drafts: CaseDraft[] = [];
  const parts = windows(pages, ufoConfig.extractWindowChars);
  const started = new Date().toISOString();
  for (const [i, w] of parts.entries()) {
    await setSetting('extract_progress', { path: s.path, part: i + 1, parts: parts.length, pages: pages.length, started, partStarted: new Date().toISOString() });
    const part = createHash('sha256').update(`${ufoConfig.extractModel}|${ufoConfig.thinking}|${w.text}`).digest('hex').slice(0, 32);
    const saved = await one<{ incidents: RawIncident[] }>('SELECT incidents FROM extract_parts WHERE source_id = $1 AND part = $2', [sourceId, part]);
    const incidents = saved?.incidents ?? (await readWindow(s, w));
    if (!saved) {
      await q('INSERT INTO extract_parts (source_id, part, incidents) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [sourceId, part, JSON.stringify(incidents)]);
    }
    const inWindow = pages.filter((p) => p.page_no >= w.from && p.page_no <= w.to);
    for (const raw of incidents) {
      const d = toCase(raw, inWindow);
      if (d) drafts.push(d);
    }
  }
  const cases = dedupe(drafts);
  const ids = await tx(async (c) => {
    await c.query('DELETE FROM cases WHERE source_id = $1', [sourceId]);
    const out: number[] = [];
    for (const d of cases) {
      const vals = CASE_COLS.map((k) => (k === 'evidence' ? JSON.stringify(d.evidence) : (d as unknown as Record<string, unknown>)[k]));
      const r = await c.query<{ id: number }>(
        `INSERT INTO cases (source_id, extract_model, location_estimated, ${CASE_COLS.join(', ')})
         VALUES ($1, $2, true, ${CASE_COLS.map((_, i) => `$${i + 3}`).join(', ')}) RETURNING id::int`,
        [sourceId, ufoConfig.extractModel, ...vals],
      );
      out.push(r.rows[0].id);
    }
    await c.query('DELETE FROM extract_parts WHERE source_id = $1', [sourceId]);
    await c.query(`UPDATE sources SET meta = meta || jsonb_build_object('extract_pages', $2::int, 'extract_skipped', $3::int) WHERE id = $1`, [sourceId, pages.length, all - pages.length]);
    return out;
  });
  await enqueueMany('embed_case', ids);
  await enqueueMany('known', ids);
  return ids.length;
}

/**
 * One-off check that turning thinking off doesn't lose incidents: read a few passages that already
 * gave cases both ways and record the time and what was found. Changes no cases.
 */
export async function compareThinking(): Promise<void> {
  const picks = await q<{ source_id: number; page_from: number }>(
    'SELECT DISTINCT ON (source_id) source_id::int, page_from FROM cases WHERE page_from IS NOT NULL ORDER BY source_id, id LIMIT 5');
  const total = { off: { seconds: 0, incidents: 0, verified: 0 }, on: { seconds: 0, incidents: 0, verified: 0 } };
  for (const c of picks) {
    const s = await source(c.source_id);
    const pages = await q<PageText>('SELECT page_no, text FROM pages WHERE source_id = $1 ORDER BY page_no', [c.source_id]);
    const w = windows(pages, ufoConfig.extractWindowChars).find((x) => c.page_from >= x.from && c.page_from <= x.to);
    if (!w) continue;
    for (const mode of ['off', 'on'] as const) {
      const t = Date.now();
      // A reply that can't be read (thinking used up the space) counts as finding nothing.
      const found = await readWindow(s, w, mode === 'on').catch((e) => {
        if (e instanceof gateway.GatewayError) throw e;
        return [] as RawIncident[];
      });
      const cases = dedupe(found.map((r) => toCase(r, pages)).filter((d): d is CaseDraft => !!d));
      total[mode].seconds += (Date.now() - t) / 1000;
      total[mode].incidents += cases.length;
      total[mode].verified += cases.reduce((n, d) => n + Object.values(d.evidence).filter((e) => e.verified).length, 0);
    }
  }
  if (picks.length) await setSetting('thinking_check', { at: new Date().toISOString(), passages: picks.length, ...total });
}

// ---------- embeddings and links ----------

export async function embedPages(sourceId: number): Promise<void> {
  const pages = await q<{ id: number; text: string }>(
    `SELECT id::int, text FROM pages WHERE source_id = $1 AND text IS NOT NULL AND embedding IS NULL ORDER BY page_no`,
    [sourceId],
  );
  for (let i = 0; i < pages.length; i += 16) {
    const chunk = pages.slice(i, i + 16).filter((p) => p.text.replace(/\[[^\]]*\]|\s+/g, '').length > 20);
    if (!chunk.length) continue;
    const vecs = await gateway.embed(chunk.map((p) => p.text));
    for (let j = 0; j < chunk.length; j++) await q('UPDATE pages SET embedding = $2::vector WHERE id = $1', [chunk[j].id, vec(vecs[j])]);
  }
  await ensureVectorIndexes();
  if (pages.length) await enqueue('similar', sourceId, 0, true);
}

export async function embedCase(caseId: number): Promise<void> {
  const c = await one<CaseDraft & { title: string }>('SELECT * FROM cases WHERE id = $1', [caseId]);
  if (!c) return;
  const [v] = await gateway.embed([caseText(c)]);
  await q('UPDATE cases SET embedding = $2::vector WHERE id = $1', [caseId, vec(v)]);
  await ensureVectorIndexes();
  await enqueue('link', caseId, 0, true);
}

/** Distance between two points on Earth, km. */
export function km(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

interface Neighbor {
  id: number;
  source_id: number;
  sim: number;
  occurred_at: Date | null;
  occurred_precision: string | null;
  lat: number | null;
  lon: number | null;
}

const SAME_INCIDENT_MIN_SIM = parseFloat(process.env.UFO_SAME_INCIDENT_MIN_SIM || '0.45');
const SIMILAR_MIN_SIM = parseFloat(process.env.UFO_SIMILAR_MIN_SIM || '0.8');
const SAME_INCIDENT_KM = parseFloat(process.env.UFO_SAME_INCIDENT_KM || '150');

/**
 * Link a case to cases in other documents. "same_incident": dated to the same day or closer,
 * within SAME_INCIDENT_KM, and descriptions at least loosely alike (many reports of one event
 * word it differently). "similar": descriptions closely alike, whenever and wherever.
 */
export async function link(caseId: number): Promise<void> {
  const c = await one<{ source_id: number; dim: number; occurred_at: Date | null; occurred_precision: string | null; lat: number | null; lon: number | null }>(
    'SELECT source_id::int, vector_dims(embedding) AS dim, occurred_at, occurred_precision, lat, lon FROM cases WHERE id = $1 AND embedding IS NOT NULL',
    [caseId],
  );
  if (!c) return;
  const cols = `o.id::int, o.source_id::int, 1 - (o.embedding::vector(${c.dim}) <=> me.e) AS sim, o.occurred_at, o.occurred_precision, o.lat, o.lon`;
  const from = `FROM cases o, (SELECT embedding::vector(${c.dim}) AS e FROM cases WHERE id = $1) me
     WHERE o.id <> $1 AND o.source_id <> $2 AND vector_dims(o.embedding) = ${c.dim}`;
  const dated = (p: string | null) => p === 'day' || p === 'hour' || p === 'minute';
  const candidates = new Map<number, Neighbor>();
  // Closest descriptions anywhere…
  for (const n of await q<Neighbor>(`SELECT ${cols} ${from} ORDER BY o.embedding::vector(${c.dim}) <=> me.e LIMIT 25`, [caseId, c.source_id])) candidates.set(n.id, n);
  // …and everything reported nearby around the same time, however it's worded.
  if (c.occurred_at && dated(c.occurred_precision) && c.lat !== null && c.lon !== null) {
    const dLat = SAME_INCIDENT_KM / 111;
    const dLon = SAME_INCIDENT_KM / (111 * Math.max(0.1, Math.cos((c.lat * Math.PI) / 180)));
    const near = await q<Neighbor>(
      `SELECT ${cols} ${from}
         AND o.occurred_at BETWEEN $3::timestamptz - interval '36 hours' AND $3::timestamptz + interval '36 hours'
         AND o.lat BETWEEN $4 AND $5 AND o.lon BETWEEN $6 AND $7 LIMIT 200`,
      [caseId, c.source_id, c.occurred_at, c.lat - dLat, c.lat + dLat, c.lon - dLon, c.lon + dLon],
    );
    for (const n of near) candidates.set(n.id, n);
  }
  await q(`DELETE FROM case_links WHERE created_by = 'pipeline' AND (case_a = $1 OR case_b = $1)`, [caseId]);
  for (const n of candidates.values()) {
    const sameDay =
      c.occurred_at && n.occurred_at && dated(c.occurred_precision) && dated(n.occurred_precision) &&
      Math.abs(new Date(c.occurred_at).getTime() - new Date(n.occurred_at).getTime()) <= 36 * 3600_000;
    const dist = c.lat !== null && c.lon !== null && n.lat !== null && n.lon !== null ? km(c.lat, c.lon, n.lat, n.lon) : null;
    let kind: string | null = null;
    let reason = '';
    if (sameDay && dist !== null && dist <= SAME_INCIDENT_KM && n.sim >= SAME_INCIDENT_MIN_SIM) {
      kind = 'same_incident';
      reason = `same day, ${dist.toFixed(0)} km apart, description similarity ${(n.sim * 100).toFixed(0)}%`;
    } else if (n.sim >= SIMILAR_MIN_SIM) {
      kind = 'similar';
      reason = `description similarity ${(n.sim * 100).toFixed(0)}%`;
    }
    if (!kind) continue;
    const [a, b] = caseId < n.id ? [caseId, n.id] : [n.id, caseId];
    await q(
      `INSERT INTO case_links (case_a, case_b, kind, score, reason) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (case_a, case_b, kind) DO UPDATE SET score = EXCLUDED.score, reason = EXCLUDED.reason`,
      [a, b, kind, n.sim, reason],
    );
  }
}

// ---------- known objects ----------

export async function known(caseId: number): Promise<void> {
  const c = await one<{ occurred_at: Date | null; occurred_precision: string | null; lat: number | null; lon: number | null; azimuth_deg: number | null; elevation_deg: number | null }>(
    'SELECT occurred_at, occurred_precision, lat, lon, azimuth_deg, elevation_deg FROM cases WHERE id = $1',
    [caseId],
  );
  if (!c) return;
  if (!c.occurred_at || !(c.occurred_precision === 'minute' || c.occurred_precision === 'hour') || c.lat === null || c.lon === null) {
    await q(
      `INSERT INTO known_checks (case_id, kind, result) VALUES ($1, 'astronomy', $2) ON CONFLICT (case_id, kind) DO UPDATE SET result = EXCLUDED.result, created_at = now()`,
      [caseId, JSON.stringify({ skipped: true, note: 'Needs a time of day and a place to check the sky.' })],
    );
    return;
  }
  const r = checkSky(new Date(c.occurred_at), c.lat, c.lon, { azimuth: c.azimuth_deg, elevation: c.elevation_deg });
  await q(
    `INSERT INTO known_checks (case_id, kind, result) VALUES ($1, 'astronomy', $2) ON CONFLICT (case_id, kind) DO UPDATE SET result = EXCLUDED.result, created_at = now()`,
    [caseId, JSON.stringify(r)],
  );
}

// ---------- media ----------

const DESCRIBE_PROMPT =
  'These are frames from a video (or a single photo) in a government UAP/UFO records release. Describe objectively ' +
  'what is visible: the scene, the camera type if evident (infrared, gun camera, phone, telescope), any on-screen ' +
  'text or overlays, and each object of interest (shape, brightness, size in frame, position, apparent motion ' +
  'between frames). Note things that commonly explain such footage when you see signs of them (lens flare, ' +
  'glare, birds, balloons, aircraft lights, stars, focus artifacts) without concluding. 120-220 words, plain text.';

export async function media(sourceId: number): Promise<void> {
  const s = await source(sourceId);
  let images: string[];
  let info: files.VideoInfo | null = null;
  if (s.kind === 'video') {
    info = await files.probe(s.path);
    if (!info.hasVideo) throw new Error('no video stream');
    images = await Promise.all((await files.videoFrames(s.id, s.path, info.durationS ?? 0, 4)).map((f) => files.forModel(f, 1024)));
  } else {
    images = [await files.forModel(await files.pageImage(s.id, s.path, s.kind, 1), 1280)];
  }
  const description = await gateway.chat({
    model: ufoConfig.visionModel,
    user: `${DESCRIBE_PROMPT}\nFile: ${s.path}${info?.durationS ? ` (${info.durationS.toFixed(1)} s)` : ''}`,
    images,
    maxTokens: 1200,
  });
  const [v] = await gateway.embed([description]);
  await q(
    `INSERT INTO media (source_id, duration_s, fps, width, height, description, embedding) VALUES ($1, $2, $3, $4, $5, $6, $7::vector)
     ON CONFLICT (source_id) DO UPDATE SET duration_s = EXCLUDED.duration_s, fps = EXCLUDED.fps, width = EXCLUDED.width,
       height = EXCLUDED.height, description = EXCLUDED.description, embedding = EXCLUDED.embedding`,
    [sourceId, info?.durationS ?? null, info?.fps ?? null, info?.width ?? null, info?.height ?? null, description, vec(v)],
  );
  await q(`UPDATE sources SET status = 'ready', error = NULL WHERE id = $1`, [sourceId]);
  await ensureVectorIndexes();
  if (s.kind === 'video' && ufoConfig.trackerUrl) await enqueue('track', sourceId, 0, true);
}

interface TrackerReply {
  width: number;
  height: number;
  fps: number;
  stabilized: boolean;
  tracks: Track[];
}

/** Ask the tracking service on the GPU box for object paths, then summarize the main ones. */
export async function track(sourceId: number): Promise<void> {
  const s = await source(sourceId);
  if (!fs.existsSync(dataPath(s.path))) throw new Error('file is gone');
  let r: Response;
  try {
    r = await fetch(`${ufoConfig.trackerUrl}/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: s.path }),
      signal: AbortSignal.timeout(60 * 60_000),
    });
  } catch (e) {
    if (isTimeout(e)) throw new Error('tracking this video took more than an hour');
    // The tracker isn't running: wait for it, don't fail.
    throw new GatewayError(`tracker ${ufoConfig.trackerUrl} unreachable: ${fetchError(e)}`, 503, 'tracker_unreachable');
  }
  if (r.status >= 502) throw new GatewayError(`tracker HTTP ${r.status}`, 503, 'tracker_unreachable');
  if (!r.ok) throw new Error(`tracker HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const reply = (await r.json()) as TrackerReply;
  const main = reply.tracks
    .map((t) => ({ t, f: features(t, reply.width) }))
    .filter((x): x is { t: Track; f: NonNullable<ReturnType<typeof features>> } => x.f !== null)
    .sort((a, b) => b.f.duration - a.f.duration)
    .slice(0, 5)
    .map((x) => ({ id: x.t.id, ...x.f, summary: describe(x.f) }));
  await q('UPDATE media SET track = $2, features = $3 WHERE source_id = $1', [
    sourceId,
    JSON.stringify({ width: reply.width, height: reply.height, fps: reply.fps, stabilized: reply.stabilized, tracks: reply.tracks.slice(0, 20) }),
    JSON.stringify(main),
  ]);
}

/** Run one task's stage. */
export async function runStage(stage: Stage, ref: number): Promise<void> {
  switch (stage) {
    case 'scan':
      await scan();
      return;
    case 'register':
      return register(ref);
    case 'split':
      return split(ref);
    case 'ocr':
      return ocr(ref);
    case 'triage':
      return triage();
    case 'compare':
      return compareThinking();
    case 'extract':
      await extract(ref);
      return;
    case 'embed_pages':
      return embedPages(ref);
    case 'embed_case':
      return embedCase(ref);
    case 'link':
      return link(ref);
    case 'known':
      return known(ref);
    case 'media':
      return media(ref);
    case 'catalog':
      await matchCatalog();
      return;
    case 'similar':
      return similarFiles(ref);
    case 'track':
      return track(ref);
  }
}
