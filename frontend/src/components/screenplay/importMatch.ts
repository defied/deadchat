// Importing a new draft over a script. The file knows nothing about line
// ids, but shots, comments, review notes, the breakdown and the schedule all
// hang off them. So each scene of the new draft is matched to the scene it
// was, then line by line, and what matches keeps its id (and its locked
// scene number).

import type { ScriptElement, Shot } from '../../api/screenplays';

interface Block {
  /** The heading, or null for what comes before the first scene. */
  head: ScriptElement | null;
  lines: ScriptElement[];
  at: number;
}

const norm = (s: string) => s.toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = (s: string) => new Set(norm(s).split(' ').filter(Boolean));

function blocks(els: ScriptElement[]): Block[] {
  const out: Block[] = [{ head: null, lines: [], at: 0 }];
  for (const e of els) {
    if (e.type === 'scene') out.push({ head: e, lines: [], at: out.length });
    else out[out.length - 1].lines.push(e);
  }
  return out;
}

/** 0..1: how many words two sets share. */
function dice(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return (2 * n) / (a.size + b.size);
}

/** Pairs [i, j] of a longest common run of equal keys, in order. */
function common(a: string[], b: string[]): Array<[number, number]> {
  const w = b.length + 1;
  const t = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const out: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) out.push([i++, j++]);
    else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++;
    else j++;
  }
  return out;
}

/** Which old line each new line of a matched scene was. */
function matchLines(was: ScriptElement[], now: ScriptElement[], ids: Map<string, string>): void {
  const key = (e: ScriptElement) => `${e.type}|${norm(e.text)}`;
  const same = common(was.map(key), now.map(key));
  let i = 0;
  let j = 0;
  for (const [x, y] of [...same, [was.length, now.length] as [number, number]]) {
    // Between two unchanged lines: reworded lines of the same kind, in order.
    let from = i;
    for (let n = j; n < y; n++) {
      for (let o = from; o < x; o++) {
        if (was[o].type === now[n].type && dice(words(was[o].text), words(now[n].text)) >= 0.5) {
          ids.set(now[n].id, was[o].id);
          from = o + 1;
          break;
        }
      }
    }
    if (x < was.length && y < now.length) ids.set(now[y].id, was[x].id);
    i = x + 1;
    j = y + 1;
  }
}

export interface ImportPlan {
  elements: ScriptElement[];
  shots: Shot[];
  /** Scenes by what happened to them. */
  same: number;
  changed: number;
  added: number;
  removed: number;
  /** Shots whose scene is gone. */
  lostShots: number;
}

/** The new draft with the old one's ids where its scenes and lines carried over. */
export function planImport(oldEls: ScriptElement[], oldShots: Shot[], fresh: ScriptElement[]): ImportPlan {
  const was = blocks(oldEls);
  const now = blocks(fresh);
  const text = (b: Block) => b.lines.map((e) => e.text).join('\n');
  const sig = (b: Block) => ({ head: norm(b.head?.text ?? ''), headWords: words(b.head?.text ?? ''), body: words(text(b)), full: norm(text(b)) });
  const ws = was.map(sig);
  const ns = now.map(sig);

  // Score every pair of scenes, and take the best matches first.
  const pairs: Array<{ o: number; n: number; score: number }> = [];
  for (let o = 1; o < was.length; o++) {
    for (let n = 1; n < now.length; n++) {
      const a = ws[o];
      const b = ns[n];
      const exact = a.head === b.head && a.full === b.full;
      const head = a.head === b.head ? 1 : dice(a.headWords, b.headWords) * 0.7;
      const score = exact ? 2 : head * 0.4 + dice(a.body, b.body) * 0.6;
      // Scenes that stayed near their place win ties (two identical headings).
      if (score >= 0.55) pairs.push({ o, n, score: score - Math.abs(o / was.length - n / now.length) * 0.1 });
    }
  }
  pairs.sort((x, y) => y.score - x.score);
  const toOld = new Map<number, number>([[0, 0]]);
  const taken = new Set<number>([0]);
  for (const p of pairs) {
    if (toOld.has(p.n) || taken.has(p.o)) continue;
    toOld.set(p.n, p.o);
    taken.add(p.o);
  }

  const ids = new Map<string, string>();
  const nos = new Map<string, string | undefined>();
  let same = 0;
  toOld.forEach((o, n) => {
    const a = was[o];
    const b = now[n];
    if (a.head && b.head) {
      ids.set(b.head.id, a.head.id);
      nos.set(b.head.id, a.head.no);
      if (ws[o].head === ns[n].head && ws[o].full === ns[n].full) same++;
    }
    matchLines(a.lines, b.lines, ids);
  });
  // The file's own scene numbers win; otherwise a locked number stays with its scene.
  const numbered = fresh.some((e) => e.no);
  const elements = fresh.map((e) => {
    const no = numbered ? e.no : nos.get(e.id);
    const out: ScriptElement = { id: ids.get(e.id) ?? e.id, type: e.type, text: e.text };
    return no ? { ...out, no } : out;
  });

  // A shot whose line is gone moves to its scene's heading: it keeps its own words.
  const live = new Set(elements.map((e) => e.id));
  const headOf = new Map<string, string>();
  for (const b of was) for (const e of b.lines) if (b.head) headOf.set(e.id, b.head.id);
  const shots = oldShots.flatMap((s) => {
    if (live.has(s.anchorId)) return [s];
    const head = headOf.get(s.anchorId);
    return head && live.has(head) ? [{ ...s, anchorId: head }] : [];
  });
  const matched = toOld.size - 1;
  return {
    elements,
    shots,
    same,
    changed: matched - same,
    added: now.length - 1 - matched,
    removed: was.length - 1 - matched,
    lostShots: oldShots.length - shots.length,
  };
}
