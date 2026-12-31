// How the files, cases, videos, places and object types connect. Everything is worked out from the
// database when asked, so the graph follows the pipeline as it reads more. Every edge says where it
// comes from: the government's index, the pipeline, a person or an agent.

import { q, one } from './db';
import { CATALOG, record, yearOf, type CatalogRecord } from './catalog';
import { similarity, type Features } from './trajectory';

export const EDGE_KINDS = [
  'official', 'related', 'reported_in', 'same_incident', 'similar_case', 'similar_file', 'similar_motion', 'similar_video', 'possible_report', 'place', 'object',
] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];
export type NodeType = 'case' | 'document' | 'video' | 'photo' | 'audio' | 'place' | 'object';

export interface GraphNode {
  id: string; // case:12 | file:4 | place:38.75,-77 | object:disc
  type: NodeType;
  label: string;
  sub?: string;
  year?: number | null;
}
export interface GraphEdge {
  a: string;
  b: string;
  kind: EdgeKind;
  score: number | null;
  reason: string;
  by: string;
}
export interface GraphOpts {
  focus?: string[];
  depth?: number;
  kinds?: EdgeKind[];
  minScore?: number;
  from?: string;
  to?: string;
  limit?: number;
}

const DEFAULT_KINDS: EdgeKind[] = EDGE_KINDS.filter((k) => k !== 'object');

/** Reported shapes, grouped. A case goes to the first that matches. */
export const OBJECTS: Array<{ id: string; label: string; re: string }> = [
  { id: 'triangle', label: 'Triangle', re: 'triang|delta|v-shape|boomerang|chevron' },
  { id: 'cylinder', label: 'Cigar / cylinder', re: 'cigar|cylind|tube|rocket|missile|pencil|torpedo|projectile|carrot' },
  { id: 'disc', label: 'Disc / saucer', re: 'dis[ck]|saucer|hat|plate|dome' },
  { id: 'fireball', label: 'Fireball', re: 'fire ?ball|meteor|comet|flame' },
  { id: 'balloon', label: 'Balloon-like', re: 'balloon|parachute' },
  { id: 'egg', label: 'Egg / oval', re: 'egg|oval|ellip|football' },
  { id: 'diamond', label: 'Diamond', re: 'diamond|kite|rhomb' },
  { id: 'square', label: 'Square / box', re: 'square|rectang|box|cube' },
  { id: 'sphere', label: 'Sphere / orb', re: 'spher|orb|ball|round|circular|globe|globular' },
  { id: 'light', label: 'Light', re: 'light|glow|star|flash|point' },
];

export function objectOf(shape: string | null): string | null {
  if (!shape) return null;
  return OBJECTS.find((o) => new RegExp(o.re, 'i').test(shape))?.id ?? null;
}

const CELL = 4; // quarter degrees, about 25 km
const cell = (x: number) => (Math.sign(x) * Math.round(Math.abs(x) * CELL)) / CELL + 0;
export const placeId = (lat: number, lon: number) => `place:${cell(lat)},${cell(lon)}`;

const num = (id: string) => Number(id.slice(id.indexOf(':') + 1));
export const isNodeId = (s: string): boolean => /^(case|file):\d+$/.test(s) || /^place:-?[\d.]+,-?[\d.]+$/.test(s) || (/^object:/.test(s) && OBJECTS.some((o) => `object:${o.id}` === s));

// ---------- links worked out on the fly (few enough videos to compare directly) ----------

function cached<T>(ms: number, fn: () => Promise<T>): (() => Promise<T>) & { clear: () => void } {
  let at = 0;
  let value: Promise<T> | null = null;
  const get = () => {
    if (!value || Date.now() - at > ms) {
      at = Date.now();
      value = fn();
      value.catch(() => (value = null));
    }
    return value;
  };
  return Object.assign(get, { clear: () => (value = null) });
}

const MOTION_MIN = 0.75;
const VIDEO_MIN = 0.85;
const PER_VIDEO = 4;

const videoEdges = cached(60_000, async (): Promise<GraphEdge[]> => {
  const rows = await q<{ source_id: number; features: (Features & { summary: string })[] | null }>(
    `SELECT source_id::int, features FROM media WHERE features IS NOT NULL AND jsonb_array_length(features) > 0`);
  const out: GraphEdge[] = [];
  const add = (pairs: Array<{ a: number; b: number; s: number; reason: string }>, kind: EdgeKind) => {
    const used = new Map<number, number>();
    for (const p of pairs.sort((x, y) => y.s - x.s)) {
      if ((used.get(p.a) ?? 0) >= PER_VIDEO || (used.get(p.b) ?? 0) >= PER_VIDEO) continue;
      used.set(p.a, (used.get(p.a) ?? 0) + 1);
      used.set(p.b, (used.get(p.b) ?? 0) + 1);
      out.push({ a: `file:${p.a}`, b: `file:${p.b}`, kind, score: +p.s.toFixed(3), reason: p.reason, by: 'pipeline' });
    }
  };
  const motion: Array<{ a: number; b: number; s: number; reason: string }> = [];
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length; j++) {
      const s = similarity(rows[i].features![0], rows[j].features![0]);
      if (s >= MOTION_MIN) motion.push({ a: rows[i].source_id, b: rows[j].source_id, s, reason: `tracked objects move alike: ${rows[i].features![0].summary.split(',').slice(0, 2).join(',')}` });
    }
  add(motion, 'similar_motion');
  const look = await q<{ a: number; b: number; s: number }>(
    `SELECT x.source_id::int AS a, y.source_id::int AS b, 1 - (x.embedding <=> y.embedding) AS s
     FROM media x JOIN media y ON x.id < y.id AND vector_dims(x.embedding) = vector_dims(y.embedding)
     WHERE 1 - (x.embedding <=> y.embedding) >= $1 ORDER BY 3 DESC LIMIT 2000`, [VIDEO_MIN]);
  add(look.map((l) => ({ ...l, reason: `AI descriptions of the footage are ${Math.round(l.s * 100)}% alike` })), 'similar_video');
  return out;
});

/** More matches than this means the place is too vague to point at a report ("Middle East, 2023"). */
const TOO_VAGUE = 12;

/**
 * Videos the index pairs with no report: cases from the same year whose place matches the index's
 * place name. A lead, not a pairing.
 */
const possibleReports = cached(120_000, async (): Promise<GraphEdge[]> => {
  const videos = await q<{ id: number; catalog_id: string }>(
    `SELECT s.id::int, s.catalog_id FROM sources s WHERE s.kind = 'video' AND s.catalog_id IS NOT NULL AND s.duplicate_of IS NULL
       AND NOT EXISTS (SELECT 1 FROM source_links l JOIN sources o ON o.id = CASE WHEN l.source_a = s.id THEN l.source_b ELSE l.source_a END
         WHERE (l.source_a = s.id OR l.source_b = s.id) AND l.kind IN ('official', 'related') AND o.kind = 'pdf')`);
  const wanted = videos
    .map((v) => ({ id: v.id, r: record(v.catalog_id) }))
    .filter((v): v is { id: number; r: CatalogRecord } => !!v.r?.location)
    .map((v) => ({ id: v.id, place: v.r.location!, year: yearOf(v.r) }))
    .filter((v) => v.year !== null);
  if (!wanted.length) return [];
  const rows = await q<{ video: number; id: number; s: number; n: number; place: string; year: number }>(
    `SELECT * FROM (
       SELECT w.id::int AS video, w.place, w.year::int, c.id::int, word_similarity(w.place, c.location_text) AS s,
         count(*) OVER (PARTITION BY w.id)::int AS n, row_number() OVER (PARTITION BY w.id ORDER BY word_similarity(w.place, c.location_text) DESC, c.id) AS k
       FROM unnest($1::int[], $2::text[], $3::int[]) AS w(id, place, year)
       JOIN cases c ON extract(year FROM c.occurred_at) = w.year AND c.location_text IS NOT NULL
       WHERE word_similarity(w.place, c.location_text) >= 0.7) x
     WHERE n <= ${TOO_VAGUE} AND k <= 3`,
    [wanted.map((w) => w.id), wanted.map((w) => w.place), wanted.map((w) => w.year)]);
  return rows.map((r) => ({
    a: `file:${r.video}`, b: `case:${r.id}`, kind: 'possible_report' as const, score: +(r.s / 2).toFixed(2), by: 'pipeline',
    reason: `possible: both ${r.year} and “${r.place}”. The official index names no report for this video`,
  }));
});

export function clearGraphCache(): void {
  videoEdges.clear();
  possibleReports.clear();
}

// ---------- edges touching a set of nodes ----------

interface CaseLite {
  id: number;
  source_id: number;
  title: string;
  occurred_at: string | null;
  location_text: string | null;
  lat: number | null;
  lon: number | null;
  shape: string | null;
}
const CASE_COLS = 'id::int, source_id::int, title, occurred_at, location_text, lat, lon, shape';

interface Filter {
  kinds: Set<EdgeKind>;
  min: number;
  from?: string;
  to?: string;
}
/** SQL for the date filter on a case alias; parameters are appended to `params`. */
function dates(f: Filter, alias: string, params: unknown[]): string {
  let s = '';
  if (f.from) { params.push(f.from); s += ` AND ${alias}.occurred_at >= $${params.length}::timestamptz`; }
  if (f.to) { params.push(f.to); s += ` AND ${alias}.occurred_at < ($${params.length}::date + 1)`; }
  return s;
}

/** Edges with at least one end in `ids` (or, with `inside`, both ends). Hubs give up at most `perNode` of a kind. */
async function edgesOf(ids: Set<string>, f: Filter, perNode: number, inside = false): Promise<GraphEdge[]> {
  const list = [...ids];
  const cases = list.filter((i) => i.startsWith('case:')).map(num);
  const files = list.filter((i) => i.startsWith('file:')).map(num);
  const out: GraphEdge[] = [];
  const both = inside ? 'AND' : 'OR';
  const jobs: Promise<void>[] = [];

  if (f.kinds.has('reported_in') && (cases.length || files.length)) {
    const p: unknown[] = [cases, files];
    const d = dates(f, 'c', p);
    jobs.push(q<{ id: number; source_id: number; page_from: number | null }>(
      `SELECT id::int, source_id::int, page_from FROM (
         SELECT c.id, c.source_id, c.page_from, row_number() OVER (PARTITION BY c.source_id ORDER BY (c.id = ANY($1)) DESC, c.id) AS k
         FROM cases c WHERE (c.id = ANY($1) ${both} c.source_id = ANY($2))${d}) x WHERE k <= ${inside ? 100000 : perNode} OR id = ANY($1)`, p)
      .then((r) => void out.push(...r.map((x) => ({ a: `case:${x.id}`, b: `file:${x.source_id}`, kind: 'reported_in' as const, score: null, reason: x.page_from ? `reported on page ${x.page_from}` : 'reported in this file', by: 'pipeline' })))));
  }
  const ck = [...(f.kinds.has('same_incident') ? ['same_incident'] : []), ...(f.kinds.has('similar_case') ? ['similar'] : [])];
  if (ck.length && cases.length) {
    const p: unknown[] = [cases, ck, f.min];
    const d = dates(f, 'x', p) + dates(f, 'y', p);
    jobs.push(q<{ a: number; b: number; kind: string; score: number | null; reason: string | null; created_by: string }>(
      `SELECT l.case_a::int AS a, l.case_b::int AS b, l.kind, l.score, l.reason, l.created_by
       FROM case_links l JOIN cases x ON x.id = l.case_a JOIN cases y ON y.id = l.case_b
       WHERE (l.case_a = ANY($1) ${both} l.case_b = ANY($1)) AND l.kind = ANY($2) AND (l.kind = 'same_incident' OR l.score IS NULL OR l.score >= $3)${d}
       ORDER BY l.kind, l.score DESC NULLS FIRST LIMIT 1500`, p)
      .then((r) => void out.push(...r.map((x) => ({ a: `case:${x.a}`, b: `case:${x.b}`, kind: (x.kind === 'similar' ? 'similar_case' : 'same_incident') as EdgeKind, score: x.score, reason: x.reason ?? '', by: x.created_by })))));
  }
  const fk = ['official', 'related', 'similar_file'].filter((k) => f.kinds.has(k as EdgeKind));
  if (fk.length && files.length) {
    jobs.push(q<{ a: number; b: number; kind: EdgeKind; score: number | null; reason: string | null; created_by: string }>(
      `SELECT source_a::int AS a, source_b::int AS b, kind, score, reason, created_by FROM source_links
       WHERE (source_a = ANY($1) ${both} source_b = ANY($1)) AND kind = ANY($2) AND (kind <> 'similar_file' OR score >= $3)
       ORDER BY kind, score DESC NULLS FIRST LIMIT 1500`, [files, fk, f.min])
      .then((r) => void out.push(...r.map((x) => ({ a: `file:${x.a}`, b: `file:${x.b}`, kind: x.kind, score: x.score, reason: x.reason ?? '', by: x.created_by })))));
  }
  const touches = (e: GraphEdge) => (inside ? ids.has(e.a) && ids.has(e.b) : ids.has(e.a) || ids.has(e.b));
  if (f.kinds.has('similar_motion') || f.kinds.has('similar_video'))
    jobs.push(videoEdges().then((r) => void out.push(...r.filter((e) => f.kinds.has(e.kind) && (e.score ?? 1) >= f.min && touches(e)))));
  if (f.kinds.has('possible_report')) jobs.push(possibleReports().then((r) => void out.push(...r.filter(touches))));

  // Places and object types: from the cases in the set, and from place/object nodes to their cases.
  if (f.kinds.has('place') || f.kinds.has('object')) {
    const wants: Array<Promise<CaseLite[]>> = [];
    if (cases.length) wants.push(q<CaseLite>(`SELECT ${CASE_COLS} FROM cases WHERE id = ANY($1)`, [cases]));
    if (!inside) {
      for (const id of list.filter((i) => i.startsWith('place:')).slice(0, 10)) {
        const [lat, lon] = id.slice(6).split(',').map(Number);
        const p: unknown[] = [lat, lon];
        wants.push(q<CaseLite>(`SELECT ${CASE_COLS} FROM cases c WHERE round((c.lat * ${CELL})::numeric) / ${CELL} = $1::numeric AND round((c.lon * ${CELL})::numeric) / ${CELL} = $2::numeric${dates(f, 'c', p)} ORDER BY occurred_at NULLS LAST LIMIT ${perNode}`, p));
      }
      for (const id of list.filter((i) => i.startsWith('object:')).slice(0, 5)) {
        const o = OBJECTS.find((x) => `object:${x.id}` === id);
        if (!o) continue;
        const p: unknown[] = [o.re];
        wants.push(q<CaseLite>(`SELECT ${CASE_COLS} FROM cases c WHERE c.shape ~* $1${dates(f, 'c', p)} ORDER BY id LIMIT ${perNode * 2}`, p).then((r) => r.filter((c) => objectOf(c.shape) === o.id).slice(0, perNode)));
      }
    }
    jobs.push(Promise.all(wants).then((sets) => {
      const seen = new Set<number>();
      for (const c of sets.flat()) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        if (f.kinds.has('place') && c.lat !== null && c.lon !== null)
          out.push({ a: `case:${c.id}`, b: placeId(c.lat, c.lon), kind: 'place', score: null, reason: `record says “${c.location_text ?? '?'}”; coordinates are estimated`, by: 'pipeline' });
        const o = f.kinds.has('object') ? objectOf(c.shape) : null;
        if (o) out.push({ a: `case:${c.id}`, b: `object:${o}`, kind: 'object', score: null, reason: `record says “${c.shape}”`, by: 'pipeline' });
      }
    }));
  }
  await Promise.all(jobs);
  return dedupe(out);
}

function dedupe(edges: GraphEdge[]): GraphEdge[] {
  const seen = new Set<string>();
  return edges.filter((e) => {
    const k = `${e.a < e.b ? `${e.a}|${e.b}` : `${e.b}|${e.a}`}|${e.kind}`;
    return !seen.has(k) && !!seen.add(k);
  });
}

/** Most telling first: stated by the government or a person, then same event, then resemblance. */
const RANK: Record<EdgeKind, number> = {
  official: 10, related: 9, same_incident: 8, possible_report: 5, similar_case: 4, similar_motion: 3, similar_file: 3, similar_video: 2, reported_in: 6, place: 1, object: 0,
};
const strength = (e: GraphEdge) => RANK[e.kind] + (e.score ?? 0.5);

// ---------- nodes ----------

const TYPE: Record<string, NodeType> = { pdf: 'document', text: 'document', image: 'photo', video: 'video', audio: 'audio' };

export function fileLabel(p: string, catalogId: string | null): string {
  const r = record(catalogId);
  return r ? r.title.replace(/^[A-Z]{3,4}-UAP-[A-Z]*\d+, /, '') : (p.split('/').pop() ?? p).replace(/\.[^.]+$/, '');
}

export async function describeNodes(ids: string[]): Promise<GraphNode[]> {
  const of = (t: string) => ids.filter((i) => i.startsWith(`${t}:`));
  const places = of('place').map((i) => i.slice(6).split(',').map(Number));
  const [cases, files, spots] = await Promise.all([
    q<CaseLite>(`SELECT ${CASE_COLS} FROM cases WHERE id = ANY($1)`, [of('case').map(num)]),
    q<{ id: number; path: string; kind: string; catalog_id: string | null }>('SELECT id::int, path, kind, catalog_id FROM sources WHERE id = ANY($1)', [of('file').map(num)]),
    places.length
      ? q<{ lat: number; lon: number; label: string; n: number }>(
          `SELECT w.lat, w.lon, mode() WITHIN GROUP (ORDER BY c.location_text) AS label, count(*)::int AS n
           FROM unnest($1::float8[], $2::float8[]) AS w(lat, lon)
           JOIN cases c ON c.lat BETWEEN w.lat - 0.126 AND w.lat + 0.126 AND c.lon BETWEEN w.lon - 0.126 AND w.lon + 0.126 GROUP BY 1, 2`,
          [places.map((p) => p[0]), places.map((p) => p[1])])
      : Promise.resolve([]),
  ]);
  return [
    ...cases.map((c): GraphNode => {
      const year = c.occurred_at ? new Date(c.occurred_at).getUTCFullYear() : null;
      return { id: `case:${c.id}`, type: 'case', label: c.title, year, sub: [year, c.location_text].filter(Boolean).join(' · ') || undefined };
    }),
    ...files.map((s): GraphNode => {
      const r = record(s.catalog_id);
      return { id: `file:${s.id}`, type: TYPE[s.kind] ?? 'document', label: fileLabel(s.path, s.catalog_id), sub: s.catalog_id && /UAP-/.test(s.catalog_id) ? s.catalog_id : s.path, year: r ? yearOf(r) : null };
    }),
    ...spots.map((p): GraphNode => ({ id: `place:${p.lat + 0},${p.lon + 0}`, type: 'place', label: p.label ?? 'Unnamed place', sub: `${p.n} case${p.n === 1 ? '' : 's'} near here` })),
    ...of('object').flatMap((i): GraphNode[] => {
      const o = OBJECTS.find((x) => `object:${x.id}` === i);
      return o ? [{ id: i, type: 'object', label: o.label, sub: 'reported shape' }] : [];
    }),
  ];
}

// ---------- the graph ----------

/** The strongest connections anywhere, when nothing is in focus. */
async function overview(f: Filter, limit: number): Promise<Set<string>> {
  const p: unknown[] = [f.min];
  const d = dates(f, 'x', p) + dates(f, 'y', p);
  const [files, cases, videos, possible] = await Promise.all([
    f.from || f.to ? Promise.resolve([]) : q<{ a: number; b: number; kind: EdgeKind; score: number | null }>(
      `SELECT source_a::int AS a, source_b::int AS b, kind, score FROM source_links WHERE kind <> 'similar_file' OR score >= $1
       ORDER BY CASE kind WHEN 'related' THEN 0 WHEN 'official' THEN 1 ELSE 2 END, score DESC NULLS FIRST LIMIT 600`, [f.min]),
    q<{ a: number; b: number; kind: string; score: number | null }>(
      `SELECT l.case_a::int AS a, l.case_b::int AS b, l.kind, l.score FROM case_links l JOIN cases x ON x.id = l.case_a JOIN cases y ON y.id = l.case_b
       WHERE (l.kind = 'same_incident' OR l.score IS NULL OR l.score >= $1)${d}
       ORDER BY (l.created_by <> 'pipeline') DESC, l.kind, l.score DESC NULLS LAST LIMIT 600`, p),
    f.from || f.to ? Promise.resolve([]) : videoEdges(),
    f.from || f.to ? Promise.resolve([]) : possibleReports(),
  ]);
  // Take turns between kinds, so 500 look-alike files don't push out the few same-incident links.
  const groups = new Map<EdgeKind, GraphEdge[]>();
  const add = (e: GraphEdge) => f.kinds.has(e.kind) && groups.set(e.kind, [...(groups.get(e.kind) ?? []), e]);
  const blank = { reason: '', by: '' };
  for (const x of files) add({ a: `file:${x.a}`, b: `file:${x.b}`, kind: x.kind, score: x.score, ...blank });
  for (const x of cases) add({ a: `case:${x.a}`, b: `case:${x.b}`, kind: x.kind === 'similar' ? 'similar_case' : 'same_incident', score: x.score, ...blank });
  for (const e of [...videos, ...possible]) if ((e.score ?? 1) >= f.min || e.kind === 'possible_report') add(e);
  const nodes = new Set<string>();
  const queues = [...groups.entries()].sort((x, y) => RANK[y[0]] - RANK[x[0]]).map(([, v]) => v);
  for (let i = 0; nodes.size < limit && queues.some((g) => i < g.length); i++)
    for (const g of queues) {
      if (i >= g.length || nodes.size >= limit) continue;
      nodes.add(g[i].a);
      nodes.add(g[i].b);
    }
  // A video's report is only useful with the cases in it.
  const reports = (groups.get('official') ?? []).concat(groups.get('related') ?? []).flatMap((e) => [e.a, e.b]).filter((i) => nodes.has(i)).map(num);
  if (reports.length && f.kinds.has('reported_in'))
    for (const c of await q<{ id: number }>(
      `SELECT id::int FROM (SELECT id, row_number() OVER (PARTITION BY source_id ORDER BY id) AS k FROM cases WHERE source_id = ANY($1)) x WHERE k <= 3 ORDER BY id LIMIT 60`, [reports])) nodes.add(`case:${c.id}`);
  if (!nodes.size) {
    const pp: unknown[] = [];
    for (const c of await q<{ id: number }>(`SELECT id::int FROM cases c WHERE true${dates(f, 'c', pp)} ORDER BY id DESC LIMIT 60`, pp)) nodes.add(`case:${c.id}`);
  }
  return nodes;
}

export async function graph(o: GraphOpts = {}): Promise<{ nodes: GraphNode[]; edges: GraphEdge[]; focus: string[]; more: number }> {
  const f: Filter = { kinds: new Set(o.kinds?.length ? o.kinds : DEFAULT_KINDS), min: Math.min(Math.max(o.minScore ?? 0, 0), 1), from: o.from, to: o.to };
  const limit = Math.min(Math.max(o.limit ?? 150, 10), 400);
  const focus = [...new Set((o.focus ?? []).filter(isNodeId))].slice(0, 40);
  let ids: Set<string>;
  let more = 0;
  if (focus.length) {
    ids = new Set(focus);
    let frontier = new Set(focus);
    for (let d = 0; d < Math.min(Math.max(o.depth ?? 1, 1), 3) && frontier.size && ids.size < limit; d++) {
      const found = (await edgesOf(frontier, f, 40)).sort((x, y) => strength(y) - strength(x));
      const next = new Set<string>();
      for (const e of found)
        for (const n of [e.a, e.b]) {
          if (ids.has(n)) continue;
          if (ids.size >= limit) { more++; continue; }
          ids.add(n);
          next.add(n);
        }
      frontier = next;
    }
  } else {
    ids = await overview(f, limit);
  }
  let edges = await edgesOf(ids, f, 40, true);
  // Places and object types join the picture when they connect two or more cases in it (or are in focus).
  const hubs = new Map<string, number>();
  for (const e of edges) if (e.kind === 'place' || e.kind === 'object') hubs.set(e.b, (hubs.get(e.b) ?? 0) + 1);
  edges = edges.filter((e) => (e.kind !== 'place' && e.kind !== 'object') || (hubs.get(e.b) ?? 0) >= 2 || focus.length > 0);
  for (const e of edges) { ids.add(e.a); ids.add(e.b); }
  const nodes = await describeNodes([...ids]);
  const known = new Set(nodes.map((n) => n.id));
  return { nodes, edges: edges.filter((e) => known.has(e.a) && known.has(e.b)), focus: focus.filter((i) => known.has(i)), more };
}

/** Find things to put in focus. */
export async function searchNodes(text: string, limit = 20): Promise<GraphNode[]> {
  const t = text.trim();
  if (!t) return [];
  const like = `%${t.replace(/[\\%_]/g, '\\$&')}%`;
  // Index titles aren't in the database, so match those here.
  const titled = Object.entries(CATALOG).filter(([id, r]) => `${id} ${r.title}`.toLowerCase().includes(t.toLowerCase())).map(([id]) => id);
  const [cases, files] = await Promise.all([
    q<{ id: number }>(`SELECT id::int FROM cases WHERE title ILIKE $1 OR location_text ILIKE $1 OR shape ILIKE $1 ORDER BY (title ILIKE $1) DESC, id LIMIT $2`, [like, limit]),
    q<{ id: number }>(`SELECT id::int FROM sources WHERE duplicate_of IS NULL AND (path ILIKE $1 OR catalog_id = ANY($3)) ORDER BY (catalog_id IS NULL), id LIMIT $2`, [like, limit, titled]),
  ]);
  const objects = OBJECTS.filter((o) => o.label.toLowerCase().includes(t.toLowerCase())).map((o) => `object:${o.id}`);
  const half = Math.ceil(limit / 2);
  const ids = [...objects, ...cases.slice(0, Math.max(half, limit - files.length)).map((c) => `case:${c.id}`), ...files.map((s) => `file:${s.id}`)].slice(0, limit);
  const nodes = await describeNodes(ids);
  return ids.map((i) => nodes.find((n) => n.id === i)).filter((n): n is GraphNode => !!n);
}

/** What a node connects to, as a list: for the side panel and the agents. */
export async function connections(id: string, kinds?: EdgeKind[], limit = 60): Promise<{ node: GraphNode; connections: Array<{ node: GraphNode; kind: EdgeKind; score: number | null; reason: string; by: string }> } | null> {
  if (!isNodeId(id)) return null;
  const [node] = await describeNodes([id]);
  if (!node) return null;
  const f: Filter = { kinds: new Set(kinds?.length ? kinds : EDGE_KINDS), min: 0 };
  const edges = (await edgesOf(new Set([id]), f, 40)).sort((x, y) => strength(y) - strength(x)).slice(0, limit);
  const others = await describeNodes([...new Set(edges.map((e) => (e.a === id ? e.b : e.a)))]);
  return {
    node,
    connections: edges.flatMap((e) => {
      const n = others.find((o) => o.id === (e.a === id ? e.b : e.a));
      return n ? [{ node: n, kind: e.kind, score: e.score, reason: e.reason, by: e.by }] : [];
    }),
  };
}

/** What the index says about a file, the cases read from it and everything it's linked to. */
export async function fileInfo(sourceId: number) {
  const s = await one<{ id: number; path: string; kind: string; pages: number | null; catalog_id: string | null; media_id: number | null }>(
    `SELECT s.id::int, s.path, s.kind, s.pages, s.catalog_id, m.id::int AS media_id FROM sources s LEFT JOIN media m ON m.source_id = s.id WHERE s.id = $1`, [sourceId]);
  if (!s) return null;
  const c = await connections(`file:${sourceId}`);
  const r = record(s.catalog_id);
  return {
    ...s, title: fileLabel(s.path, s.catalog_id),
    index: r && { id: s.catalog_id, title: r.title, date: r.date ?? null, location: r.location ?? null, agency: r.agency ?? null, description: r.blurb ?? null,
      url: r.dvids ? `https://www.dvidshub.net/${r.type === 'AUD' ? 'audio' : 'video'}/${r.dvids}` : null, pairedWith: r.pairs ?? [] },
    connections: c?.connections ?? [],
  };
}

/** Videos and photos that go with a case: paired with its file by the index, or possibly showing it. */
export async function caseMedia(caseId: number) {
  const c = await one<{ source_id: number }>('SELECT source_id::int FROM cases WHERE id = $1', [caseId]);
  if (!c) return [];
  const [file, own] = await Promise.all([connections(`file:${c.source_id}`, ['official', 'related']), connections(`case:${caseId}`, ['possible_report'])]);
  return [...(file?.connections ?? []), ...(own?.connections ?? [])].filter((x) => x.node.type === 'video' || x.node.type === 'photo');
}
