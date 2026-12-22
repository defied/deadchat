// Three-way merge for people working on the same screenplay at once.
//
// `base` is the copy both sides started from, `mine` has this tab's unsaved
// changes, `theirs` is what the server has now. Each side keeps what it
// changed: lists of things with an `id` (script lines, shots, characters,
// props, plan items) merge item by item and keep their order, objects merge
// field by field, and two edits to the same text merge when they touch
// different parts of it. When both sides change the very same thing, this
// tab's change wins (it's the one the person is looking at).

type Json = unknown;

const isObj = (v: Json): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function same(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as Json[];
    return a.length === bb.length && a.every((x, i) => same(x, bb[i]));
  }
  const ka = Object.keys(a as object).filter((k) => (a as Record<string, Json>)[k] !== undefined);
  const kb = Object.keys(b as object).filter((k) => (b as Record<string, Json>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => same((a as Record<string, Json>)[k], (b as Record<string, Json>)[k]));
}

/** The one changed stretch between two strings: [start, endInOld, endInNew]. */
function changed(a: string, b: string): [number, number, number] {
  let s = 0;
  const max = Math.min(a.length, b.length);
  while (s < max && a[s] === b[s]) s++;
  let ea = a.length;
  let eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) {
    ea--;
    eb--;
  }
  return [s, ea, eb];
}

/** Merge two edits of the same text; overlapping edits keep mine. */
export function mergeText(base: string, mine: string, theirs: string): string {
  if (mine === base) return theirs;
  if (theirs === base || mine === theirs) return mine;
  const [ms, me, mne] = changed(base, mine);
  const [ts, te, tne] = changed(base, theirs);
  const mText = mine.slice(ms, mne);
  const tText = theirs.slice(ts, tne);
  if (me <= ts) {
    // Mine is before theirs (touching counts when one is a pure insert).
    if (me < ts || ms === me || ts === te) return base.slice(0, ms) + mText + base.slice(me, ts) + tText + base.slice(te);
  }
  if (te <= ms) {
    if (te < ms || ms === me || ts === te) return base.slice(0, ts) + tText + base.slice(te, ms) + mText + base.slice(me);
  }
  return mine;
}

const hasIds = (a: Json[]): boolean => a.length > 0 && a.every((x) => isObj(x) && typeof x.id === 'string');
const idList = (v: Json): v is Array<Record<string, Json> & { id: string }> => Array.isArray(v) && (v.length === 0 || hasIds(v));

function mergeList(base: Array<{ id: string }>, mine: Array<{ id: string }>, theirs: Array<{ id: string }>): Json[] {
  const b = new Map(base.map((x) => [x.id, x]));
  const m = new Map(mine.map((x) => [x.id, x]));
  const t = new Map(theirs.map((x) => [x.id, x]));
  // Start from their order, without what I removed (unless they changed it since).
  const out: Array<{ id: string }> = [];
  for (const x of theirs) {
    // Both added it (two people starting on the same scene's breakdown): merge from nothing.
    if (m.has(x.id)) out.push(merge(b.get(x.id) ?? { id: x.id }, m.get(x.id), x) as { id: string });
    else if (!b.has(x.id)) out.push(x); // they added it
    else if (!same(b.get(x.id), x)) out.push(x); // I removed it, they changed it: keep theirs
  }
  // Items I added go after the item before them in my list.
  const at = new Map(out.map((x, i) => [x.id, i]));
  mine.forEach((x, i) => {
    if (b.has(x.id) || t.has(x.id)) return;
    let pos = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = at.get(mine[j].id);
      if (k != null) {
        pos = k + 1;
        break;
      }
    }
    out.splice(pos, 0, x);
    at.clear();
    out.forEach((y, n) => at.set(y.id, n));
  });
  // Items I moved (and they didn't): follow my order among the items we share.
  const mineOrder = mine.map((x) => x.id).filter((id) => at.has(id) && b.has(id));
  const baseOrder = base.map((x) => x.id).filter((id) => at.has(id) && m.has(id));
  const theirOrder = theirs.map((x) => x.id).filter((id) => at.has(id) && b.has(id) && m.has(id));
  if (mineOrder.join('\n') !== baseOrder.join('\n') && theirOrder.join('\n') === baseOrder.join('\n')) {
    const shared = new Set(mineOrder);
    const slots = out.map((x, i) => (shared.has(x.id) ? i : -1)).filter((i) => i >= 0);
    const byId = new Map(out.map((x) => [x.id, x]));
    slots.forEach((slot, n) => (out[slot] = byId.get(mineOrder[n])!));
  }
  return out;
}

export function merge<T>(base: T, mine: T, theirs: T): T {
  if (same(mine, base)) return theirs;
  if (same(theirs, base) || same(mine, theirs)) return mine;
  if (typeof base === 'string' && typeof mine === 'string' && typeof theirs === 'string') return mergeText(base, mine, theirs) as T;
  const list = base === undefined ? [] : base;
  if (idList(list) && idList(mine) && idList(theirs)) return mergeList(list, mine, theirs) as T;
  if (isObj(mine) && isObj(theirs)) {
    const b: Record<string, Json> = isObj(base) ? base : {};
    const out: Record<string, Json> = {};
    for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs), ...Object.keys(b)])) {
      const v = merge(b[k], mine[k], theirs[k]);
      if (v !== undefined) out[k] = v;
    }
    return out as T;
  }
  return mine;
}

/** Where a caret at `caret` in `before` lands in `after`. */
export function moveCaret(before: string, after: string, caret: number): number {
  if (before === after) return caret;
  const [s, e, ne] = changed(before, after);
  if (caret <= s) return caret;
  if (caret >= e) return caret + (ne - e);
  return ne;
}
