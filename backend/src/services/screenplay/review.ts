// Script review: the screenplay model reads the whole script for errors and
// inconsistencies (continuity, timeline, characters, props, logic, typos) and
// pins each thing it calls out to the exact words in one script element.
//
// The writer clears a note with Accept, which means "I've seen it and I'm not
// worried": accepted notes are kept, given to every later review, and any
// new note that repeats one is dropped. Or they approve the note's proposed
// replacement, which the page applies to the script after a diff; the note
// is then done.
//
// A long script is read in parts (by scene). Every part gets the cast, the
// props, the outline of every scene heading, and the facts earlier parts
// established, so continuity across parts still holds.

import db from '../../db/connection';
import { notifyScreenplay } from '../../ws/screenplayRooms';
import { agentPrompt, defineAgent, withAgentPrompts } from './agents';
import { asString, llmJson, withWaitListener } from './llm';
import * as store from './store';
import type { Screenplay, ScreenplayDoc, ScriptElement } from './types';

export const REVIEW_KINDS = ['continuity', 'timeline', 'character', 'prop', 'logic', 'typo', 'format'] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number] | 'other';
export const SEVERITIES = ['high', 'medium', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface ReviewNote {
  id: number;
  reviewId: number | null;
  /** The script element the note is pinned to. */
  elementId: string;
  /** The exact words it's about, in that element. */
  quote: string;
  /** Where the quote was when the note was made (to pick the right one if it repeats). */
  start: number | null;
  /** Other elements it's about (where a fact was set up, the other side of a clash). */
  related: string[];
  kind: ReviewKind;
  severity: Severity;
  problem: string;
  suggestion: string;
  /** The exact text the reviewer proposes in place of the fix's words ('' to delete them); null when it proposes no edit. */
  replacement: string | null;
  /** Where the edit goes when it isn't the note's own words: the line, the words, and where they were. */
  fixElementId: string | null;
  fixQuote: string | null;
  fixStart: number | null;
  status: 'open' | 'accepted';
  acceptedBy: string | null;
  acceptedAt: string | null;
  createdAt: string;
}

export interface ScriptReview {
  id: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  progress: string;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

defineAgent({
  id: 'reviewer',
  name: 'Script reviewer',
  role: 'Reads the whole script for errors and inconsistencies: continuity, timeline, characters, props, plot logic and typos. Notes you accept are never raised again.',
  model: 'screenplay',
  prompt:
    'You are a script supervisor and story editor checking a screenplay for errors and inconsistencies. Look for: ' +
    'continuity (a prop, wound, costume, vehicle or object that changes, appears or vanishes with no reason given); ' +
    'timeline (day and night out of order, ages, dates, travel times or durations that do not add up); ' +
    'characters (a name spelled two ways, someone in two places at once, someone speaking or acting in a scene they are not in, facts about a character that contradict what was established); ' +
    'props and locations that contradict earlier lines; plot logic holes (something used before it is introduced, a set-up with an impossible pay-off); ' +
    'and clear typos or formatting slips (a scene heading without INT. or EXT., a character cue that is not a name). ' +
    'Flag only real problems you can point to in the text. Do not comment on style, taste, pacing or story choices, and do not invent problems. ' +
    'Each script line starts with its id (L12) and its element type. Quote the exact words from the line the problem is in, copied character for character, ' +
    'as short as possible while still unique in that line. When the problem is a clash with another line, list that line id under related. ' +
    'Write problem as at most two short sentences (under 45 words) that state the clash once, plainly. Decide what the problem is before you write: never think aloud, change your mind or correct yourself in the text. ' +
    'Refer to other lines by their id (L4). ' +
    'When one clear edit fixes it, give fix: the line to change (it can be a different line from the quote), the exact words to find in that line, and the new words. ' +
    'When the fix is unclear, has several equal options, or is the writer\'s call, leave fix out: the note is advice only. ' +
    'Return {"issues": [{"line": "L12", "quote": "exact words from that line", "kind": "continuity|timeline|character|prop|logic|typo|format", "severity": "high|medium|low", ' +
    '"problem": "at most two short sentences", "suggestion": "the fix, in a few words", "fix": {"line": "L12", "find": "exact words in that line", "replace": "the new words, matching the script\'s voice and format"}, "related": ["L4"]}], ' +
    '"facts": ["facts this part establishes that later scenes must agree with, under 15 words each"]}. ' +
    'Use an empty issues list when there are none.',
});

/** The model call (swapped out in tests). */
export const reviewDeps = { llmJson };

// ── storage ──────────────────────────────────────────────────────────────────

interface ReviewRow {
  id: number;
  screenplay_id: number;
  status: ScriptReview['status'];
  progress: string;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

interface NoteRow {
  id: number;
  review_id: number | null;
  element_id: string;
  quote: string;
  start_at: number | null;
  related: string;
  kind: string;
  severity: string;
  problem: string;
  suggestion: string;
  replacement: string | null;
  fix_element_id: string | null;
  fix_quote: string | null;
  fix_start: number | null;
  status: 'open' | 'accepted';
  accepter: string | null;
  accepted_at: string | null;
  created_at: string;
}

const toReview = (r: ReviewRow): ScriptReview => ({
  id: r.id,
  status: r.status,
  progress: r.progress,
  error: r.error,
  createdAt: r.created_at,
  finishedAt: r.finished_at,
});

const parseIds = (s: string): string[] => {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

const toNote = (r: NoteRow): ReviewNote => ({
  id: r.id,
  reviewId: r.review_id,
  elementId: r.element_id,
  quote: r.quote,
  start: r.start_at,
  related: parseIds(r.related),
  kind: (REVIEW_KINDS as readonly string[]).includes(r.kind) ? (r.kind as ReviewKind) : 'other',
  severity: (SEVERITIES as readonly string[]).includes(r.severity) ? (r.severity as Severity) : 'medium',
  problem: r.problem,
  suggestion: r.suggestion,
  replacement: r.replacement,
  fixElementId: r.fix_element_id,
  fixQuote: r.fix_quote,
  fixStart: r.fix_start,
  status: r.status,
  acceptedBy: r.accepter,
  acceptedAt: r.accepted_at,
  createdAt: r.created_at,
});

export function latestReview(screenplayId: number): ScriptReview | null {
  const r = db.prepare('SELECT * FROM screenplay_reviews WHERE screenplay_id = ? ORDER BY id DESC LIMIT 1').get(screenplayId) as ReviewRow | undefined;
  return r ? toReview(r) : null;
}

export function listNotes(screenplayId: number): ReviewNote[] {
  return (
    db
      .prepare(
        `SELECT n.*, u.username AS accepter FROM screenplay_review_notes n LEFT JOIN users u ON u.id = n.accepted_by
         WHERE n.screenplay_id = ? ORDER BY n.id`,
      )
      .all(screenplayId) as NoteRow[]
  ).map(toNote);
}

export function reviewState(screenplayId: number): { review: ScriptReview | null; notes: ReviewNote[] } {
  return { review: latestReview(screenplayId), notes: listNotes(screenplayId) };
}

/** Accept a note (the writer isn't worried about it) or put it back. */
export function setAccepted(screenplayId: number, noteId: number, userId: number, accepted: boolean): void {
  const r = db
    .prepare(
      `UPDATE screenplay_review_notes SET status = ?, accepted_by = ?, accepted_at = ${accepted ? "datetime('now')" : 'NULL'}
       WHERE id = ? AND screenplay_id = ?`,
    )
    .run(accepted ? 'accepted' : 'open', accepted ? userId : null, noteId, screenplayId);
  if (!r.changes) throw Object.assign(new Error('That note is gone'), { status: 404 });
  changed(screenplayId);
}

/** The writer applied the note's change to the script: the note is done (the next review checks the new text). */
export function markApplied(screenplayId: number, noteId: number): void {
  const r = db.prepare("DELETE FROM screenplay_review_notes WHERE id = ? AND screenplay_id = ? AND status = 'open'").run(noteId, screenplayId);
  if (!r.changes) throw Object.assign(new Error('That note is gone'), { status: 404 });
  changed(screenplayId);
}

const changed = (screenplayId: number) => notifyScreenplay(screenplayId, { type: 'sp:review' });

function save(id: number, patch: Partial<Pick<ReviewRow, 'status' | 'progress' | 'error' | 'finished_at'>>): void {
  const keys = Object.keys(patch) as Array<keyof typeof patch>;
  db.prepare(`UPDATE screenplay_reviews SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k] ?? null), id);
  const row = db.prepare('SELECT screenplay_id FROM screenplay_reviews WHERE id = ?').get(id) as { screenplay_id: number } | undefined;
  if (row) changed(row.screenplay_id);
}

/** Start a review (or return the one already queued or running). */
export function startReview(sp: Screenplay, userId: number): ScriptReview {
  const busy = db
    .prepare("SELECT * FROM screenplay_reviews WHERE screenplay_id = ? AND status IN ('queued', 'running') ORDER BY id DESC LIMIT 1")
    .get(sp.id) as ReviewRow | undefined;
  if (busy) return toReview(busy);
  if (!lines(sp.doc).length) throw new Error('Write some script first');
  const r = db.prepare("INSERT INTO screenplay_reviews (screenplay_id, requested_by, progress) VALUES (?, ?, 'Waiting to start…')").run(sp.id, userId);
  changed(sp.id);
  kick();
  return latestReview(sp.id)!;
}

// ── reading the script ───────────────────────────────────────────────────────

const TYPE_TAG: Record<string, string> = {
  scene: 'SCENE',
  action: 'ACTION',
  character: 'CHARACTER',
  parenthetical: 'PAREN',
  dialogue: 'DIALOGUE',
  transition: 'TRANSITION',
  shot: 'SHOT',
  general: 'GENERAL',
  centered: 'CENTERED',
};

export interface Line {
  /** "L12": the element's 1-based position in the script. */
  ref: string;
  el: ScriptElement;
  /** Scene number (0 before the first heading). */
  scene: number;
}

/** The script's non-empty elements, numbered by position. */
export function lines(doc: ScreenplayDoc): Line[] {
  const out: Line[] = [];
  let scene = 0;
  doc.elements.forEach((el, i) => {
    if (el.type === 'scene') scene++;
    if (el.text.trim()) out.push({ ref: `L${i + 1}`, el, scene });
  });
  return out;
}

const lineText = (l: Line) => `${l.ref} [${TYPE_TAG[l.el.type] ?? l.el.type.toUpperCase()}] ${l.el.text.replace(/\s*\n\s*/g, ' / ').trim()}`;

/** About 6k tokens of script per part: room in a 16k context for the bible, the notes and the answer. */
export const PART_CHARS = 24_000;

/** Split the script into parts at scene headings (or mid-scene, for a scene longer than a part). */
export function parts(all: Line[], max = PART_CHARS): Line[][] {
  const out: Line[][] = [];
  let cur: Line[] = [];
  let size = 0;
  for (const l of all) {
    const n = lineText(l).length + 1;
    // Break at a scene heading once the part is full; mid-scene only for a very long scene.
    if (cur.length && size + n > max && (l.el.type === 'scene' || size + n > max * 1.25)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(l);
    size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

function bible(doc: ScreenplayDoc, all: Line[]): string {
  const cast = doc.characters
    .filter((c) => c.name.trim())
    .map((c) => {
      const about = [c.age && `age ${c.age}`, c.gender, c.role, c.appearance?.slice(0, 160), c.wardrobe && `wears ${c.wardrobe.slice(0, 80)}`].filter(Boolean).join('; ');
      return `- ${c.name.trim()}${about ? `: ${about}` : ''}`;
    });
  const props = (doc.props ?? [])
    .filter((p) => p.name.trim())
    .map((p) => `- ${p.name.trim()}${p.aliases?.trim() ? ` (also: ${p.aliases.trim()})` : ''}${p.description?.trim() ? `: ${p.description.trim().slice(0, 140)}` : ''}`);
  const outline = all.filter((l) => l.el.type === 'scene').map((l) => `Scene ${l.scene} ${l.ref}: ${l.el.text.trim()}`);
  return [
    cast.length ? `CHARACTERS (the writer's character notes):\n${cast.slice(0, 60).join('\n')}` : '',
    props.length ? `PROPS:\n${props.slice(0, 60).join('\n')}` : '',
    outline.length ? `EVERY SCENE HEADING, IN ORDER (for the timeline):\n${outline.slice(0, 400).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function acceptedBlock(accepted: ReviewNote[], refOf: Map<string, string>): string {
  if (!accepted.length) return '';
  const rows = accepted.slice(-80).map((n) => `- ${refOf.get(n.elementId) ?? '(a line since removed)'} "${n.quote.slice(0, 120)}": ${toRefs(n.problem, refOf)}`);
  return `THE WRITER HAS SEEN THESE AND IS NOT WORRIED ABOUT THEM. Do not raise them again, or the same point about other lines:\n${rows.join('\n')}`;
}

// ── checking the answer ──────────────────────────────────────────────────────

/**
 * Line ids in the model's text ("L108") become [[elementId]] tokens, so the
 * page can show them as the line's place ("Scene 6 · Scene Heading") and link
 * to it, and they still point at the right line after lines are added above.
 */
export function toTokens(text: string, byRef: Map<string, Line>): string {
  return text.replace(/\b(?:lines?\s+)?L(\d{1,5})\b/gi, (m, n: string) => {
    const l = byRef.get(`L${n}`);
    return l ? `[[${l.el.id}]]` : 'another line';
  });
}

/** [[elementId]] tokens back to line ids, for the model. */
export function toRefs(text: string, refOf: Map<string, string>): string {
  return text.replace(/\[\[([\w-]{1,40})\]\]/g, (_m, id: string) => refOf.get(id) ?? 'a removed line');
}

/** At most `max` characters, cut at the end of a sentence (or a word) rather than mid-word. */
export function clipText(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
  if (end > max * 0.5) return head.slice(0, end + 1);
  const sp = head.lastIndexOf(' ');
  return `${head.slice(0, sp > 0 ? sp : max)}…`;
}

const norm = (s: string) => s.toLowerCase().replace(/[\s"'“”‘’.,!?;:()\-–—]+/g, ' ').trim();

/** Where the quote is in the text: exact, then ignoring case. */
export function findQuote(text: string, quote: string): { start: number; quote: string } | null {
  const q = quote.trim().replace(/^["“]|["”]$/g, '');
  if (!q) return null;
  const at = text.indexOf(q);
  if (at >= 0) return { start: at, quote: q };
  const lower = text.toLowerCase().indexOf(q.toLowerCase());
  if (lower >= 0) return { start: lower, quote: text.slice(lower, lower + q.length) };
  return null;
}

type Draft = Omit<ReviewNote, 'id' | 'reviewId' | 'status' | 'acceptedBy' | 'acceptedAt' | 'createdAt'>;

/** Is this new note the same thing as one the writer already accepted? */
export function repeatsAccepted(n: Pick<Draft, 'elementId' | 'quote' | 'kind' | 'problem'>, accepted: ReviewNote[]): boolean {
  const q = norm(n.quote);
  const p = norm(n.problem);
  return accepted.some((a) => {
    if (a.elementId === n.elementId) {
      const aq = norm(a.quote);
      if (q && aq && (q.includes(aq) || aq.includes(q))) return true;
      if (a.kind === n.kind) return true;
    }
    return !!p && norm(a.problem) === p;
  });
}

type Fix = Pick<Draft, 'replacement' | 'fixElementId' | 'fixQuote' | 'fixStart'>;
const NO_FIX: Fix = { replacement: null, fixElementId: null, fixQuote: null, fixStart: null };

/**
 * The proposed edit: {fix: {line, find, replace}}, or the older
 * {replacement} for the note's own quote. Kept only when the words are
 * found in that line and the new words differ.
 */
export function pickFix(i: Record<string, unknown>, line: Line, hit: { start: number; quote: string } | null, byRef: Map<string, Line>): Fix {
  const f = i.fix && typeof i.fix === 'object' ? (i.fix as Record<string, unknown>) : null;
  if (f && typeof f.replace === 'string') {
    const ref = asString(f.line, 12).toUpperCase().replace(/^(\d)/, 'L$1');
    const target = byRef.get(ref) ?? line;
    const found = findQuote(target.el.text, asString(f.find, 1000));
    const replace = f.replace.slice(0, 2000).trim();
    if (!found || replace === found.quote.trim()) return NO_FIX;
    // Its own words: no separate target.
    if (target.el.id === line.el.id && hit && found.start === hit.start && found.quote === hit.quote) return { ...NO_FIX, replacement: replace };
    return { replacement: replace, fixElementId: target.el.id, fixQuote: found.quote, fixStart: found.start };
  }
  const rawRep = typeof i.replacement === 'string' ? i.replacement.slice(0, 2000).trim() : null;
  return hit && rawRep != null && rawRep !== hit.quote.trim() ? { ...NO_FIX, replacement: rawRep } : NO_FIX;
}

/** Turn the model's issues into notes pinned to real text, dropping what can't be pinned or was accepted. */
export function toDrafts(raw: unknown, byRef: Map<string, Line>, accepted: ReviewNote[]): Draft[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: Draft[] = [];
  for (const x of list.slice(0, 60)) {
    if (!x || typeof x !== 'object') continue;
    const i = x as Record<string, unknown>;
    const ref = asString(i.line, 12).toUpperCase().replace(/^(\d)/, 'L$1');
    const line = byRef.get(ref);
    const problem = clipText(toTokens(typeof i.problem === 'string' ? i.problem : '', byRef), 1500);
    if (!line || !problem) continue;
    const text = line.el.text;
    const hit = findQuote(text, asString(i.quote, 400));
    // Can't find the words: the note covers the whole line.
    const quote = hit?.quote ?? text;
    const start = hit?.start ?? 0;
    const kind = (REVIEW_KINDS as readonly string[]).includes(String(i.kind)) ? (i.kind as ReviewKind) : 'other';
    const severity = (SEVERITIES as readonly string[]).includes(String(i.severity)) ? (i.severity as Severity) : 'medium';
    const related = [
      ...new Set(
        (Array.isArray(i.related) ? i.related : [])
          .map((r) => byRef.get(asString(r, 12).toUpperCase())?.el.id)
          .filter((id): id is string => !!id && id !== line.el.id),
      ),
    ].slice(0, 6);
    const fix = pickFix(i, line, hit, byRef);
    const d: Draft = {
      elementId: line.el.id,
      quote,
      start,
      related: fix.fixElementId && !related.includes(fix.fixElementId) ? [fix.fixElementId, ...related].slice(0, 6) : related,
      kind,
      severity,
      problem,
      suggestion: clipText(toTokens(typeof i.suggestion === 'string' ? i.suggestion : '', byRef), 600),
      ...fix,
    };
    if (repeatsAccepted(d, accepted)) continue;
    if (out.some((o) => o.elementId === d.elementId && norm(o.quote) === norm(d.quote) && o.kind === d.kind)) continue;
    out.push(d);
  }
  return out;
}

// ── the run ──────────────────────────────────────────────────────────────────

async function run(id: number): Promise<void> {
  const row = db.prepare('SELECT * FROM screenplay_reviews WHERE id = ?').get(id) as ReviewRow | undefined;
  if (!row) return;
  const sp = store.getScreenplay(row.screenplay_id);
  if (!sp) return;
  save(id, { status: 'running', progress: 'Reading the script…', error: null });
  const all = lines(sp.doc);
  if (!all.length) throw new Error('Write some script first');
  const byRef = new Map(all.map((l) => [l.ref, l]));
  const refOf = new Map(all.map((l) => [l.el.id, l.ref]));
  const accepted = listNotes(sp.id).filter((n) => n.status === 'accepted');
  const head = bible(sp.doc, all);
  const already = acceptedBlock(accepted, refOf);
  const chunks = parts(all);
  const facts: string[] = [];
  const found: Draft[] = [];
  for (let k = 0; k < chunks.length; k++) {
    const c = chunks[k];
    const first = c[0].scene;
    const last = c[c.length - 1].scene;
    const span = first === last ? `scene ${first || 1}` : `scenes ${first || 1}–${last}`;
    save(id, { progress: chunks.length > 1 ? `Reading ${span} (part ${k + 1} of ${chunks.length})…` : 'Reading the script…' });
    const user = [
      head,
      facts.length ? `ESTABLISHED EARLIER IN THE SCRIPT:\n${facts.slice(-60).map((f) => `- ${f}`).join('\n')}` : '',
      already,
      `SCRIPT${chunks.length > 1 ? ` (part ${k + 1} of ${chunks.length}: ${span})` : ''}:\n${c.map(lineText).join('\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    const out = await reviewDeps.llmJson<{ issues?: unknown; facts?: unknown }>(agentPrompt('reviewer'), user, { temperature: 0.2 });
    // Notes pinned in this part only (a related line can be anywhere).
    const inPart = new Set(c.map((l) => l.el.id));
    const drafts = toDrafts(out.issues, byRef, accepted).filter((d) => inPart.has(d.elementId));
    for (const d of drafts) if (!found.some((o) => o.elementId === d.elementId && norm(o.quote) === norm(d.quote) && o.kind === d.kind)) found.push(d);
    if (Array.isArray(out.facts)) for (const f of out.facts.slice(0, 30)) if (asString(f, 160)) facts.push(asString(f, 160));
  }
  // The new review replaces the open notes of earlier ones; accepted notes stay.
  db.transaction(() => {
    db.prepare("DELETE FROM screenplay_review_notes WHERE screenplay_id = ? AND status = 'open'").run(sp.id);
    const ins = db.prepare(
      `INSERT INTO screenplay_review_notes (screenplay_id, review_id, element_id, quote, start_at, related, kind, severity, problem, suggestion, replacement, fix_element_id, fix_quote, fix_start)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const d of found) {
      ins.run(sp.id, id, d.elementId, d.quote, d.start, JSON.stringify(d.related), d.kind, d.severity, d.problem, d.suggestion, d.replacement, d.fixElementId, d.fixQuote, d.fixStart);
    }
  })();
  save(id, {
    status: 'done',
    progress: found.length ? `${found.length} note${found.length === 1 ? '' : 's'}` : 'Nothing to flag',
    finished_at: new Date().toISOString(),
  });
}

let running = false;
export function kick(): void {
  if (running) return;
  running = true;
  void (async () => {
    try {
      for (;;) {
        const row = db.prepare("SELECT id, screenplay_id FROM screenplay_reviews WHERE status = 'queued' ORDER BY id LIMIT 1").get() as
          | { id: number; screenplay_id: number }
          | undefined;
        if (!row) break;
        const own = store.getScreenplay(row.screenplay_id)?.doc.agentPrompts;
        await withAgentPrompts(own, () =>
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

/** After a restart: unfinished reviews start again. */
export function resumeReviews(): void {
  db.prepare("UPDATE screenplay_reviews SET status = 'queued' WHERE status = 'running'").run();
  kick();
}
