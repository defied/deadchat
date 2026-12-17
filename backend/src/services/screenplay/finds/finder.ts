// The prop finder. It searches free photo libraries for a prop by its name
// and description, has the vision model check each photo, and proposes ten;
// "find more" adds ten more. The writer keeps one as the prop's photo.

import db from '../../../db/connection';
import { asString, llmJson, screenplayModel, withWaitListener } from '../llm';
import { getModelCapabilities } from '../../chatModels';
import { getPhotoKeys } from '../../media/settings';
import { agentPrompt, defineAgent, withAgentPrompts } from '../agents';
import * as store from '../store';
import type { Prop, Screenplay } from '../types';
import { searchOpenverseImages, searchPexels, searchUnsplash, type ImageCandidate, type SearchOpts } from './sources';

export interface FindPlan {
  /** What we're looking for, in the script's own words (and the notes). */
  look: string;
  queries: string[];
  /** The writer typed these searches: used exactly, nothing planned. */
  own?: boolean;
  /** Why each planned search (same order as queries). */
  why?: string[];
  /** Photos the vision check turned down (not checked again). */
  rejected?: string[];
  /** The latest turned-down photos with what the check said, so the writer can see them (and still pick one). */
  turnedDown?: ImageCandidate[];
  /** The vision check couldn't run (no vision model): photos are unchecked. */
  unchecked?: boolean;
  /** The search was made with people optional. */
  peopleOptional?: boolean;
  /** Each checklist item's kind: who, action, object or place. */
  checklistKinds?: string[];
  /** Each planned search's angle: subject, setting, mood or camera. */
  angles?: string[];
  /** What a photo must show, most important first: the vision check goes through it item by item. */
  checklist?: string[];
  /** The adjustment notes the search followed. */
  notes: string[];
}

export interface ShotFind {
  id: number;
  screenplay_id: number;
  /** A shot id, or "prop:<id>" for a prop's reference photos. */
  shot_id: string;
  status: 'queued' | 'planning' | 'searching' | 'done' | 'failed';
  progress: string;
  plan: FindPlan;
  candidates: ImageCandidate[];
  page: number;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

type Row = Omit<ShotFind, 'plan' | 'candidates'> & { plan: string; candidates: string };
const parse = <T>(s: string, d: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};
const toFind = (r: Row): ShotFind => ({ ...r, plan: parse(r.plan, { look: '', queries: [], notes: [] }), candidates: parse(r.candidates, []) });

export function getFind(id: number): ShotFind | null {
  const r = db.prepare('SELECT * FROM screenplay_shot_finds WHERE id = ?').get(id) as Row | undefined;
  return r ? toFind(r) : null;
}

/** Searches running now, or finished in the last 10 minutes (id, target, status, progress, count). */
export function activeFinds(screenplayId: number): Array<Pick<ShotFind, 'id' | 'shot_id' | 'status' | 'progress' | 'error'> & { count: number }> {
  const rows = db
    .prepare(
      "SELECT id, shot_id, status, progress, error, candidates FROM screenplay_shot_finds WHERE screenplay_id = ? AND (status IN ('queued', 'planning', 'searching') OR finished_at > datetime('now', '-10 minutes')) ORDER BY id",
    )
    .all(screenplayId) as Array<Pick<Row, 'id' | 'shot_id' | 'status' | 'progress' | 'error' | 'candidates'>>;
  return rows.map(({ candidates, ...r }) => ({ ...r, count: parse<unknown[]>(candidates, []).length }));
}

/** The newest search for a shot. */
export function latestFind(screenplayId: number, shotId: string): ShotFind | null {
  const r = db.prepare('SELECT * FROM screenplay_shot_finds WHERE screenplay_id = ? AND shot_id = ? ORDER BY id DESC LIMIT 1').get(screenplayId, shotId) as Row | undefined;
  return r ? toFind(r) : null;
}

function save(id: number, patch: Partial<Pick<ShotFind, 'status' | 'progress' | 'plan' | 'candidates' | 'page' | 'error' | 'finished_at'>>): void {
  const keys = Object.keys(patch) as Array<keyof typeof patch>;
  db.prepare(`UPDATE screenplay_shot_finds SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
    ...keys.map((k) => (k === 'plan' || k === 'candidates' ? JSON.stringify(patch[k]) : (patch[k] as unknown))),
    id,
  );
}

// ── what to look for ─────────────────────────────────────────────────────────

/** The writer's own search words, used exactly as typed (cleaned). */
export function ownQueries(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = raw
    .map((q) => String(q ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60))
    .filter((q) => q.length > 1);
  return [...new Set(out)].slice(0, 6);
}

const STOP = new Set(
  'a an the and or but of to in on at by for with from into onto over under up down out off is are was were be been his her their its he she they them him it this that these those as then than very just shot type lens setting moment people film style interior exterior day night'.split(
    ' ',
  ),
);

// ── ranking ──────────────────────────────────────────────────────────────────

const tokens = (s: string) => new Set(s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));

/** Rough stem, so "storm"/"stormy" and "phone"/"phones" match ("lightning"/"lighting" too, which is fine for photos). */
const stem = (w: string) => w.slice(0, Math.min(w.length, w.length > 6 ? 5 : 4));

/** Share of the query's words found in the photo's title and tags. */
export function relevance(c: Pick<ImageCandidate, 'title' | 'tags' | 'query'>): number {
  const want = [...tokens(c.query)].map(stem);
  if (!want.length) return 0;
  const have = new Set([...tokens(`${c.title} ${c.tags.join(' ')}`)].map(stem));
  return want.filter((w) => have.has(w)).length / want.length;
}

/** Real, named public figures don't belong in a storyboard of invented people. */
const PUBLIC_FIGURE = /\b(president|senator|governor|mayor|minister|prime minister|congress(?:man|woman)?|king|queen|prince|princess|pope|celebrity|actor|actress|rapper|singer)\b/i;


export function scoreImage(c: ImageCandidate, plan: FindPlan, ratio: number): number {
  const want = [...tokens(plan.look)].map(stem);
  const have = new Set([...tokens(`${c.title} ${c.tags.join(' ')}`)].map(stem));
  const lookOverlap = want.length ? want.filter((w) => have.has(w)).length / want.length : 0;
  const overlap = 0.7 * relevance(c) + 0.3 * Math.min(1, lookOverlap * 3);
  const aspect = c.width && c.height ? Math.max(0, 1 - Math.abs(Math.log((c.width / c.height) / ratio)) / 1.2) : 0.5;
  const size = c.width ? Math.min(1, c.width / 1600) : 0.5;
  return 0.35 * Math.min(1, overlap * 2) + 0.25 * c.sourceScore + 0.2 * aspect + 0.15 * size + 0.05 * (1 - c.license.rank / 10);
}

const PER_ROUND = 10;

const PROP_PREFIX = 'prop:';
export const propTarget = (propId: string) => `${PROP_PREFIX}${propId}`;
const propIdOf = (target: string) => (target.startsWith(PROP_PREFIX) ? target.slice(PROP_PREFIX.length) : null);

/** Props are searched by what they are: their name, then with their description. */
export function planPropFind(p: Prop): FindPlan {
  const clean = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim();
  const name = clean(p.name);
  const desc = clean(p.description ?? '')
    .split(' ')
    .filter((w) => w.length > 2 && !STOP.has(w))
    .slice(0, 4);
  const queries = [desc.length ? `${desc.slice(0, 2).join(' ')} ${name}` : '', name, desc.length >= 2 ? desc.join(' ') : ''].map((q) => q.trim()).filter((q) => q.length > 2);
  return { look: p.description?.trim() || p.name, queries: [...new Set(queries)].slice(0, 3), notes: [] };
}

// ── running ──────────────────────────────────────────────────────────────────

export function createFind(sp: Screenplay, target: string, queries: string[] = []): ShotFind {
  const propId = propIdOf(target);
  const prop = propId ? (sp.doc.props ?? []).find((p) => p.id === propId) : undefined;
  if (!prop) throw new Error('Save the prop first');
  const plan: FindPlan = queries.length ? { look: prop.description?.trim() || prop.name, queries, notes: [], own: true } : { look: '', queries: [], notes: [] };
  const r = db.prepare('INSERT INTO screenplay_shot_finds (screenplay_id, shot_id, plan) VALUES (?, ?, ?)').run(sp.id, target, JSON.stringify(plan));
  kick();
  return getFind(Number(r.lastInsertRowid))!;
}

/** Ten more from the same plan (the next page of each search). */
export function findMore(f: ShotFind): ShotFind {
  if (f.status !== 'done' && f.status !== 'failed') return f;
  save(f.id, { status: 'queued', progress: 'Looking for more…', error: null });
  kick();
  return getFind(f.id)!;
}

let running = false;
export function kick(): void {
  if (running) return;
  running = true;
  void (async () => {
    try {
      for (;;) {
        const row = db.prepare("SELECT id FROM screenplay_shot_finds WHERE status = 'queued' ORDER BY id LIMIT 1").get() as { id: number } | undefined;
        if (!row) break;
        const owner = store.getScreenplay((getFind(row.id)?.screenplay_id ?? 0))?.doc.agentPrompts;
        await withAgentPrompts(owner, () =>
          withWaitListener(
            (why) => save(row.id, { progress: why }),
            () => run(row.id),
          ),
        ).catch((e) => save(row.id, { status: 'failed', error: (e as Error).message, finished_at: new Date().toISOString() }));
      }
    } finally {
      running = false;
    }
  })();
}

/** After a restart: unfinished searches start again. */
export function resumeFinds(): void {
  db.prepare("UPDATE screenplay_shot_finds SET status = 'queued' WHERE status IN ('planning', 'searching')").run();
  kick();
}

/** Injected in tests. */
export const deps = {
  searchOpenverseImages,
  searchPexels,
  searchUnsplash,
  keys: getPhotoKeys,
  checkImage: (c: ImageCandidate, items: string[]) => checkImage(c, items),
};

async function run(id: number): Promise<void> {
  const f = getFind(id)!;
  const sp = store.getScreenplay(f.screenplay_id);
  if (!sp) throw new Error('The screenplay was deleted');
  const propId = propIdOf(f.shot_id);
  const prop = propId ? (sp.doc.props ?? []).find((p) => p.id === propId) : undefined;
  if (!prop) throw new Error('That prop no longer exists');

  let plan = f.plan;
  if (!plan.queries?.length) {
    save(id, { status: 'planning', progress: 'Reading the prop…' });
    plan = planPropFind(prop);
    if (!plan.queries.length) throw new Error('Name the prop first.');
    save(id, { plan });
  }

  // Any shape: the object matters, not the framing.
  const ratio = 1;
  const opts = (page: number): SearchOpts => ({ page, wide: ratio > 1.2, keys: deps.keys() });
  const seen = new Set([...f.candidates.map((c) => c.key), ...(plan.rejected ?? [])]);
  // The same photo uploaded several times (same title and size) shows once.
  const twin = (c: ImageCandidate) => `${c.sourceName}|${c.title.toLowerCase().replace(/\W+/g, ' ').trim()}|${c.width}x${c.height}`;
  const twins = new Set(f.candidates.map(twin));
  const found = new Map<string, ImageCandidate>();
  const errors: string[] = [];
  let page = f.page;
  // Keep paging until there are ten new photos, or the libraries run dry.
  for (let tries = 0; tries < 3 && found.size < PER_ROUND * 2; tries++) {
    page += 1;
    let any = false;
    for (const q of plan.queries) {
      save(id, { status: 'searching', progress: `Searching for “${q}”…` });
      const results = await Promise.allSettled([deps.searchOpenverseImages(q, opts(page)), deps.searchPexels(q, opts(page)), deps.searchUnsplash(q, opts(page))]);
      results.forEach((r, i) => {
        if (r.status === 'rejected') {
          const msg = `${['Openverse', 'Pexels', 'Unsplash'][i]}: ${(r.reason as Error)?.message ?? 'failed'}`;
          if (!errors.includes(msg)) errors.push(msg);
          return;
        }
        for (const c of r.value) {
          any = true;
          // Off-topic matches (the library matched one word, or the description only) and public figures are dropped.
          const keyed = c.source !== 'openverse' || relevance(c) >= 0.6;
          if (keyed && !PUBLIC_FIGURE.test(c.title) && !seen.has(c.key) && !found.has(c.key) && !twins.has(twin(c))) {
            found.set(c.key, c);
            twins.add(twin(c));
          }
        }
      });
    }
    if (!any) break;
  }
  // Best first by the words; then the vision model looks at each photo and
  // keeps those that really show the shot (no more than four from one search).
  const ranked = [...found.values()].sort((a, b) => scoreImage(b, plan, ratio) - scoreImage(a, plan, ratio));
  if (!plan.checklist?.length) {
    plan.checklist = [prop.name.trim(), ...(prop.description?.trim() ? [prop.description.trim()] : [])].slice(0, 2);
    if (!plan.checklist.length) plan.checklist = plan.queries.slice(0, 3);
    save(id, { plan });
  }
  const wanted = plan.checklist;
  const perQuery = new Map<string, number>();
  const picked: ImageCandidate[] = [];
  const rejected = [...(plan.rejected ?? [])];
  const turnedDown = [...(plan.turnedDown ?? [])];
  let checked = 0;
  let unchecked = !!plan.unchecked;
  const budget = Math.min(ranked.length, MAX_CHECKS);
  for (const c of ranked) {
    if (picked.length >= PER_ROUND || checked >= MAX_CHECKS) break;
    if ((perQuery.get(c.query) ?? 0) >= 4) continue;
    if (!unchecked) {
      checked++;
      save(id, { status: 'searching', progress: `Looking at photo ${checked} of up to ${budget} (${picked.length} match${picked.length === 1 ? 'es' : ''} so far)…` });
      try {
        c.check = await deps.checkImage(c, wanted);
      } catch (e) {
        if ((e as Error).message === NO_VISION) unchecked = true;
        else continue; // photo wouldn't load: skip it
      }
      if (c.check && c.check.score < MIN_SCORE) {
        rejected.push(c.key);
        turnedDown.push(c);
        continue;
      }
    }
    perQuery.set(c.query, (perQuery.get(c.query) ?? 0) + 1);
    picked.push(c);
  }
  if (unchecked) for (const c of ranked) if (picked.length < PER_ROUND && !picked.includes(c) && !rejected.includes(c.key)) picked.push(c);
  if (!unchecked) picked.sort((a, b) => (b.check?.score ?? 0) - (a.check?.score ?? 0));

  const candidates = [...f.candidates, ...picked];
  if (!picked.length && !f.candidates.length && errors.length) throw new Error(errors.join(' · '));
  const matched = unchecked ? `${candidates.length} photos (not checked: the chat model can’t see images)` : `${candidates.length} photo${candidates.length === 1 ? '' : 's'} that match`;
  save(id, {
    status: 'done',
    candidates,
    page,
    plan: {
      ...plan,
      rejected: rejected.slice(-400),
      turnedDown: turnedDown.sort((a, b) => (b.check?.score ?? 0) - (a.check?.score ?? 0)).slice(0, 40),
      unchecked: unchecked || undefined,
    },
    progress: picked.length
      ? `${matched}${checked ? ` · looked at ${checked} this time` : ''}`
      : f.candidates.length
        ? `No more matching photos${checked ? ` (looked at ${checked})` : ''}. Try other search words.`
        : `No matching photos${checked ? ` (looked at ${checked})` : ''}. Try other search words.`,
    error: errors.join(' · ') || null,
    finished_at: new Date().toISOString(),
  });
}

/** Download a photo's thumbnail as base64 (for the vision models). */
async function thumbB64(c: Pick<ImageCandidate, 'thumbUrl'>): Promise<string> {
  const r = await fetch(c.thumbUrl, { headers: { 'User-Agent': 'DeadChat/1.0 (self-hosted screenplay tool)' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`thumbnail ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 8 * 1024 * 1024) throw new Error('thumbnail too large');
  return buf.toString('base64');
}

// ── the vision check ─────────────────────────────────────────────────────────

/** Photos scoring below this (0–10) aren't shown. */
export const MIN_SCORE = 6;
/** Photos looked at per round, at most. */
const MAX_CHECKS = 30;
const NO_VISION = 'no-vision';

export interface ImageCheck {
  /** 0–10: how much of the checklist the photo shows. */
  score: number;
  /** What's in the photo, briefly. */
  sees: string;
  /** Checklist items the photo lacks ('' when none). */
  missing: string;
}

const CHECK_DEFAULT =
  'You look at a photo for a film storyboard. First say briefly what the photo actually shows. Then, for each checklist item, answer ' +
  '"yes" if the photo clearly shows it, "partly" if it shows something close (the same kind of thing or place, or the action about to happen), or "no". Judge only what is visible; any person of the right kind counts. ' +
  'Return {"sees": "under 15 words", "answers": ["yes|partly|no", … one per item, in order]}.';

defineAgent({
  id: 'checker',
  name: 'Photo checker',
  role: 'Looks at each found photo and answers yes, partly or no for every checklist item; the app scores the photo from that.',
  model: 'vision',
  prompt: CHECK_DEFAULT,
});

let visionOk: { model: string; ok: boolean } | null = null;

/** Score from the answers: the first item (who or what) counts double and must be there. */
export function scoreAnswers(items: string[], answers: string[]): { score: number; missing: string } {
  let got = 0;
  let total = 0;
  const missing: string[] = [];
  items.forEach((item, i) => {
    const a = String(answers[i] ?? 'no').toLowerCase();
    const v = a.startsWith('y') ? 1 : a.startsWith('p') ? 0.5 : 0;
    const w = i === 0 ? 2 : 1;
    got += v * w;
    total += w;
    if (v < 1) missing.push(v ? `${item} (partly)` : item);
  });
  let score = total ? Math.round((10 * got) / total) : 0;
  if (items.length && !String(answers[0] ?? '').toLowerCase().match(/^(y|p)/)) score = Math.min(score, 3);
  return { score, missing: missing.join('; ') };
}

/** Ask the vision model which checklist items a photo (its thumbnail) shows. */
export async function checkImage(c: Pick<ImageCandidate, 'thumbUrl'>, items: string[]): Promise<ImageCheck> {
  const model = screenplayModel();
  if (visionOk?.model !== model) visionOk = { model, ok: (await getModelCapabilities(model).catch(() => [] as string[])).includes('vision') };
  if (!visionOk.ok) throw new Error(NO_VISION);
  const out = await llmJson<{ sees?: unknown; answers?: unknown }>(agentPrompt('checker'), `Checklist:\n${items.map((x, i) => `${i + 1}. ${x}`).join('\n')}`, {
    images: [await thumbB64(c)],
    temperature: 0,
  });
  const answers = Array.isArray(out.answers) ? out.answers.map((a) => String(a)) : [];
  if (!answers.length) throw new Error('no answers');
  return { sees: asString(out.sees, 160), ...scoreAnswers(items, answers) };
}

// ── keeping a pick ───────────────────────────────────────────────────────────

const MAX_BYTES = 30 * 1024 * 1024;

/**
 * Download a photo this search found and keep it with the screenplay as an
 * image for the shot ('reference' row, details in meta). Returns the row id.
 */
export async function keepFound(
  sp: Screenplay,
  f: ShotFind,
  key: string,
  saveImage: (bytes: Buffer, mime: string, filename: string) => number,
): Promise<number> {
  const c = f.candidates.find((x) => x.key === key) ?? f.plan.turnedDown?.find((x) => x.key === key);
  if (!c) throw new Error('That photo isn’t in this search');
  const propId = propIdOf(f.shot_id);
  const role = propId ? 'prop' : 'reference';
  const target = propId ?? f.shot_id;
  const existing = store.listMedia(sp.id, role).find((m) => parse<{ found?: { key?: string } }>(m.meta ?? '{}', {}).found?.key === key);
  if (existing) {
    if (existing.target !== target) store.updateMedia(existing.id, { target });
    return existing.id;
  }
  const url = new URL(c.imageUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Unsupported link');
  const r = await fetch(url, { headers: { 'User-Agent': 'DeadChat/1.0 (self-hosted screenplay tool)' }, redirect: 'follow', signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`${url.host} answered ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error('That photo is too large (over 30 MB)');
  const mime = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!/^image\/(jpeg|png|webp|gif)$/.test(mime)) throw new Error('That link isn’t a photo');
  if (c.downloadPing) {
    const keys = deps.keys();
    if (keys.unsplash) void fetch(c.downloadPing, { headers: { Authorization: `Client-ID ${keys.unsplash}` } }).catch(() => undefined);
  }
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg';
  const mediaId = saveImage(buf, mime, `${c.title.replace(/[^\w .-]+/g, '_').slice(0, 80) || 'photo'}.${ext}`);
  const row = store.addMedia(sp.id, role, target, { status: 'ready', media_id: mediaId, label: c.title.slice(0, 200) });
  store.updateMedia(row.id, {
    meta: JSON.stringify({
      found: {
        key,
        source: c.source,
        sourceName: c.sourceName,
        title: c.title,
        creator: c.creator,
        landingUrl: c.landingUrl,
        imageUrl: c.imageUrl,
        license: c.license,
      },
    }),
  });
  return row.id;
}
