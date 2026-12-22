// Script breakdown: the screenplay model reads each scene for what it needs
// on the shoot day (extras, stunts, props, vehicles, wardrobe...) and writes a
// one-line summary. Cast and known props don't need it: the page reads those
// from the script itself.
//
// Everything it finds is a suggestion, tied to words that are really in the
// script. The page adds accepted ones to the screenplay; an answered
// suggestion is never made again for that scene. A scene that hasn't changed
// since it was last read is skipped.

import db from '../../db/connection';
import { notifyScreenplay } from '../../ws/screenplayRooms';
import { agentPrompt, defineAgent, withAgentPrompts } from './agents';
import { asString, llmJson, withWaitListener } from './llm';
import { hashOf } from './prompts';
import { clipText, findQuote, lines, parts, type Line } from './review';
import * as store from './store';
import { TAG_CATEGORIES, type Screenplay, type ScreenplayDoc, type TagCategory } from './types';

/** What the model may suggest: cast comes from the script, and notes are the writer's. */
export const SUGGESTED: TagCategory[] = TAG_CATEGORIES.filter((c) => c !== 'cast' && c !== 'notes');

defineAgent({
  id: 'breakdown',
  name: 'Script breakdown',
  role: 'Reads each scene for what the shoot needs: extras, stunts, props, vehicles, animals, wardrobe, makeup, set dressing, effects, sound and equipment. You accept or dismiss each suggestion.',
  model: 'screenplay',
  prompt:
    'You are a first assistant director breaking down a screenplay for the shoot. For every scene, list what production has to bring or arrange, beyond the named characters. Categories: ' +
    'extras (background people: a crowd, waiters, passers-by); stunts (fights, falls, driving stunts); props (things a character handles); vehicles (seen or driven on screen); ' +
    'animals; wardrobe (a costume the script calls for); makeup (wounds, blood, ageing, special hair); dressing (furniture and set items the scene needs that nobody handles); ' +
    'effects (practical: rain, smoke, fire, breakaway glass, gunfire); vfx (done in post); sound (music or sound that must play on set); equipment (a crane, underwater housing, a drone). ' +
    'List only what the text says or clearly requires. Do not list named characters, or things only talked about in dialogue that are not in the scene. ' +
    'Each script line starts with its id (L12) and its element type. For each item give the line it is in and the exact words from that line, copied character for character, ' +
    'and a short general name (Kitchen knife, not "the knife she grabs"). Use the same name for the same thing in every scene. List each thing once per scene. ' +
    'Also summarise each scene in one plain sentence under 15 words, in the present tense, giving the id of its SCENE line. ' +
    'Return {"items": [{"line": "L13", "quote": "exact words from that line", "category": "extras|stunts|props|vehicles|animals|wardrobe|makeup|dressing|effects|vfx|sound|equipment", "name": "short name"}], ' +
    '"summaries": [{"line": "L12", "summary": "one short sentence"}]}. Use an empty items list when a scene needs nothing.',
});

/** The model call (swapped out in tests). */
export const breakdownDeps = { llmJson };

export interface Suggestion {
  id: number;
  sceneId: string;
  cat: TagCategory;
  name: string;
  quote: string;
}

export interface BreakdownRun {
  id: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  progress: string;
  error: string | null;
}

interface RunRow extends BreakdownRun {
  screenplay_id: number;
  every_scene: number;
}

interface SuggestionRow {
  id: number;
  scene_id: string;
  cat: TagCategory;
  name: string;
  quote: string;
  status: 'open' | 'accepted' | 'dismissed';
}

const changed = (screenplayId: number) => notifyScreenplay(screenplayId, { type: 'sp:breakdown' });
const norm = (s: string) => s.toLowerCase().replace(/^(?:an?|the)\s+/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// ── the script by scene ──────────────────────────────────────────────────────

export interface SceneText {
  /** The heading's element id. */
  id: string;
  lines: Line[];
  hash: string;
}

/** Scenes with a heading, in order. What comes before the first heading isn't shot. */
export function scenesOf(doc: ScreenplayDoc): SceneText[] {
  const out: SceneText[] = [];
  let open: SceneText | null = null;
  const byId = new Map(lines(doc).map((l) => [l.el.id, l]));
  for (const el of doc.elements) {
    const l = byId.get(el.id);
    // An untitled heading still ends the scene before it.
    if (el.type === 'scene') open = l ? { id: el.id, lines: [], hash: '' } : null;
    if (el.type === 'scene' && open) out.push(open);
    if (l && open) open.lines.push(l);
  }
  for (const s of out) s.hash = hashOf(s.lines.map((l) => [l.el.type, l.el.text.trim()]));
  return out;
}

// ── state ────────────────────────────────────────────────────────────────────

const latestRun = (screenplayId: number) =>
  db.prepare('SELECT * FROM screenplay_breakdown_runs WHERE screenplay_id = ? ORDER BY id DESC LIMIT 1').get(screenplayId) as RunRow | undefined;

const suggestionRows = (screenplayId: number) =>
  db.prepare('SELECT * FROM screenplay_breakdown_suggestions WHERE screenplay_id = ? ORDER BY id').all(screenplayId) as SuggestionRow[];

const readScenes = (screenplayId: number) =>
  new Map(
    (db.prepare('SELECT scene_id, hash, summary FROM screenplay_breakdown_scenes WHERE screenplay_id = ?').all(screenplayId) as Array<{ scene_id: string; hash: string; summary: string }>).map(
      (r) => [r.scene_id, r],
    ),
  );

export function breakdownState(sp: Pick<Screenplay, 'id' | 'doc'>) {
  const run = latestRun(sp.id);
  const scenes = scenesOf(sp.doc);
  const live = new Set(scenes.map((s) => s.id));
  const read = readScenes(sp.id);
  return {
    run: run ? ({ id: run.id, status: run.status, progress: run.progress, error: run.error } satisfies BreakdownRun) : null,
    scenes: scenes.flatMap((s) => {
      const r = read.get(s.id);
      return r ? [{ sceneId: s.id, summary: r.summary, stale: r.hash !== s.hash }] : [];
    }),
    suggestions: suggestionRows(sp.id)
      .filter((r) => r.status === 'open' && live.has(r.scene_id))
      .map((r): Suggestion => ({ id: r.id, sceneId: r.scene_id, cat: r.cat, name: r.name, quote: r.quote })),
  };
}

/** Accept suggestions (the page has added them to the screenplay) or dismiss them. */
export function answerSuggestions(screenplayId: number, ids: number[], accepted: boolean): void {
  const q = db.prepare("UPDATE screenplay_breakdown_suggestions SET status = ? WHERE id = ? AND screenplay_id = ? AND status = 'open'");
  db.transaction(() => {
    for (const id of ids) q.run(accepted ? 'accepted' : 'dismissed', id, screenplayId);
  })();
  changed(screenplayId);
}

function save(run: Pick<RunRow, 'id' | 'screenplay_id'>, patch: Partial<Pick<RunRow, 'status' | 'progress' | 'error'>>): void {
  const done = patch.status === 'done' || patch.status === 'failed';
  const keys = Object.keys(patch) as Array<keyof typeof patch>;
  db.prepare(`UPDATE screenplay_breakdown_runs SET ${keys.map((k) => `${k} = ?`).join(', ')}${done ? ", finished_at = datetime('now')" : ''} WHERE id = ?`).run(
    ...keys.map((k) => patch[k] ?? null),
    run.id,
  );
  changed(run.screenplay_id);
}

/** Read the scenes that are new or changed (`all`: every scene). Joins a run already going. */
export function startBreakdown(sp: Screenplay, all = false): void {
  const last = latestRun(sp.id);
  if (last && (last.status === 'queued' || last.status === 'running')) return;
  if (!scenesOf(sp.doc).length) throw new Error('Add a scene heading first (INT. or EXT.)');
  db.prepare("INSERT INTO screenplay_breakdown_runs (screenplay_id, every_scene, progress) VALUES (?, ?, 'Waiting to start…')").run(sp.id, all ? 1 : 0);
  changed(sp.id);
  kick();
}

// ── checking the answer ──────────────────────────────────────────────────────

export type Found = Omit<Suggestion, 'id'>;

/** Keep items whose words are in the script, once per scene, and nothing the scene already has or was answered on. */
export function toSuggestions(raw: unknown, byRef: Map<string, Line>, sceneOf: Map<string, string>, doc: ScreenplayDoc, answered: Array<Pick<SuggestionRow, 'scene_id' | 'cat' | 'name'>>): Found[] {
  const k = (scene: string, cat: string, name: string) => `${scene}|${cat}|${norm(name)}`;
  const seen = new Set([
    ...answered.map((a) => k(a.scene_id, a.cat, a.name)),
    ...(doc.production?.tags ?? []).map((t) => k(t.scene, t.cat, t.name)),
  ]);
  const people = new Set(doc.characters.map((c) => norm(c.name)).filter(Boolean));
  const props = new Set((doc.props ?? []).flatMap((p) => [p.name, ...(p.aliases ?? '').split(',')]).map(norm).filter(Boolean));
  const out: Found[] = [];
  for (const x of (Array.isArray(raw) ? raw : []).slice(0, 600)) {
    if (!x || typeof x !== 'object') continue;
    const i = x as Record<string, unknown>;
    const line = byRef.get(asString(i.line, 12).toUpperCase().replace(/^(\d)/, 'L$1'));
    const scene = line && sceneOf.get(line.el.id);
    const cat = SUGGESTED.find((c) => c === asString(i.category, 20).toLowerCase());
    const name = asString(i.name, 80).replace(/\s+/g, ' ');
    const hit = line && findQuote(line.el.text, asString(i.quote, 300));
    if (!line || !scene || !cat || !norm(name) || !hit) continue;
    if (people.has(norm(name)) || (cat === 'props' && props.has(norm(name)))) continue;
    if (seen.has(k(scene, cat, name))) continue;
    seen.add(k(scene, cat, name));
    out.push({ sceneId: scene, cat, name: name.charAt(0).toUpperCase() + name.slice(1), quote: hit.quote });
  }
  return out;
}

// ── the run ──────────────────────────────────────────────────────────────────

async function run(row: RunRow): Promise<void> {
  const sp = store.getScreenplay(row.screenplay_id);
  if (!sp) return;
  save(row, { status: 'running', progress: 'Reading the script…', error: null });
  const read = readScenes(sp.id);
  const todo = scenesOf(sp.doc).filter((s) => row.every_scene || read.get(s.id)?.hash !== s.hash);
  if (!todo.length) {
    save(row, { status: 'done', progress: 'Nothing has changed since the last breakdown' });
    return;
  }
  const sceneOf = new Map(todo.flatMap((s) => s.lines.map((l) => [l.el.id, s.id] as const)));
  const chunks = parts(todo.flatMap((s) => s.lines));
  // A long scene can span parts: it's finished with the last one.
  const lastPart = new Map<string, number>();
  chunks.forEach((c, k) => c.forEach((l) => lastPart.set(sceneOf.get(l.el.id)!, k)));
  const summaries = new Map<string, string>();
  const names = new Map<string, Set<string>>();
  let pending: Found[] = [];
  let total = 0;
  for (let k = 0; k < chunks.length; k++) {
    const c = chunks[k];
    const n = new Set(c.map((l) => sceneOf.get(l.el.id))).size;
    save(row, { progress: chunks.length > 1 ? `Reading ${n} scene${n === 1 ? '' : 's'} (part ${k + 1} of ${chunks.length})…` : `Reading ${n} scene${n === 1 ? '' : 's'}…` });
    const user = [
      sp.doc.characters.length ? `NAMED CHARACTERS (do not list these):\n${sp.doc.characters.map((x) => x.name.trim()).filter(Boolean).slice(0, 80).join(', ')}` : '',
      names.size ? `NAMES ALREADY USED (reuse them for the same thing):\n${[...names].map(([cat, set]) => `${cat}: ${[...set].slice(-40).join(', ')}`).join('\n')}` : '',
      `SCRIPT:\n${c.map((l) => `${l.ref} [${l.el.type.toUpperCase()}] ${l.el.text.replace(/\s*\n\s*/g, ' / ').trim()}`).join('\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    const out = await breakdownDeps.llmJson<{ items?: unknown; summaries?: unknown }>(agentPrompt('breakdown'), user, { temperature: 0.1 });
    // The answer is about this part only, against the screenplay as it is now.
    const byRef = new Map(c.map((l) => [l.ref, l]));
    const doc = store.getScreenplay(sp.id)?.doc;
    if (!doc) return;
    const answered = [...suggestionRows(sp.id).filter((r) => r.status !== 'open'), ...pending.map((f) => ({ scene_id: f.sceneId, cat: f.cat, name: f.name }))];
    const found = toSuggestions(out.items, byRef, sceneOf, doc, answered);
    pending.push(...found);
    for (const f of found) names.set(f.cat, (names.get(f.cat) ?? new Set()).add(f.name));
    for (const x of Array.isArray(out.summaries) ? out.summaries : []) {
      const line = byRef.get(asString((x as Record<string, unknown>)?.line, 12).toUpperCase());
      const text = clipText(asString((x as Record<string, unknown>)?.summary, 400), 200);
      const scene = line && sceneOf.get(line.el.id);
      if (scene && text && !summaries.has(scene)) summaries.set(scene, text);
    }
    const finished = todo.filter((s) => lastPart.get(s.id) === k);
    db.transaction(() => {
      for (const s of finished) {
        db.prepare("DELETE FROM screenplay_breakdown_suggestions WHERE screenplay_id = ? AND scene_id = ? AND status = 'open'").run(sp.id, s.id);
        for (const f of pending.filter((x) => x.sceneId === s.id)) {
          db.prepare('INSERT INTO screenplay_breakdown_suggestions (screenplay_id, scene_id, cat, name, quote) VALUES (?, ?, ?, ?, ?)').run(sp.id, s.id, f.cat, f.name, f.quote);
          total++;
        }
        db.prepare('INSERT OR REPLACE INTO screenplay_breakdown_scenes (screenplay_id, scene_id, hash, summary) VALUES (?, ?, ?, ?)').run(sp.id, s.id, s.hash, summaries.get(s.id) ?? '');
      }
    })();
    const done = new Set(finished.map((s) => s.id));
    pending = pending.filter((f) => !done.has(f.sceneId));
  }
  save(row, { status: 'done', progress: `Read ${todo.length} scene${todo.length === 1 ? '' : 's'}: ${total} suggestion${total === 1 ? '' : 's'}` });
}

let running = false;
export function kick(): void {
  if (running) return;
  running = true;
  void (async () => {
    try {
      for (;;) {
        const row = db.prepare("SELECT * FROM screenplay_breakdown_runs WHERE status = 'queued' ORDER BY id LIMIT 1").get() as RunRow | undefined;
        if (!row) break;
        const own = store.getScreenplay(row.screenplay_id)?.doc.agentPrompts;
        await withAgentPrompts(own, () =>
          withWaitListener(
            (why) => save(row, { progress: why }),
            () => run(row),
          ),
        ).catch((e) => save(row, { status: 'failed', error: (e as Error).message }));
      }
    } finally {
      running = false;
    }
  })();
}

/** After a restart: unfinished breakdowns start again (scenes already read are skipped). */
export function resumeBreakdowns(): void {
  db.prepare("UPDATE screenplay_breakdown_runs SET status = 'queued' WHERE status = 'running'").run();
  kick();
}
