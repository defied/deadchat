// Finding the sentences in a source that bear on a question, and turning the
// sentence numbers the model picks back into the source's own words. The
// model never writes a quote: it can only point at sentences that exist.

import { LIBRARY, type LibrarySource, type Topic } from './library';

export interface SourceText {
  url: string;
  title: string;
  who: string;
  publisher: string;
  /** When DeadChat read the page ('' when it only links to it). */
  readAt: string;
  /** True for the open web; otherwise a checked library page or a trade site. */
  web?: boolean;
  text: string;
}

export interface Sentence {
  /** "S12", as the model sees it. */
  ref: string;
  text: string;
  source: SourceText;
  /** Position in the source. */
  at: number;
}

/** A quote with its source; just a link to the source when there is no quote. */
export interface Point {
  advice: string;
  quote: string;
  source: Omit<SourceText, 'text'>;
}

const STOP = new Set(
  ('a an and are as at be been but by can could did do does for from get give had has have he her his how i if in into is it its just like make me more my no not of on or our ' +
    'out she should so some than that the their them then there these they this to up us was we what when where which who why will with would you your about any best film films movie good way ways tips advice help want need scene').split(' '),
);

/** Content words, lightly stemmed. */
export function terms(s: string): string[] {
  return (s.toLowerCase().normalize('NFKD').match(/[a-z0-9]+/g) ?? [])
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(?:ings?|ed|es|s|ers?|ly)$/, '') : w.replace(/s$/, '')));
}

export function sentences(text: string): string[] {
  return text
    .split('\n')
    .flatMap((line) => line.match(/[^.!?]+(?:[.!?]+(?=["”’)\]]*(?:\s|$))["”’)\]]*|[.!?]+(?=\S)[^.!?]*)*(?:$|\s*)/g) ?? [])
    .map((x) => x.trim())
    // Menus, captions and bylines aren't advice.
    .filter((x) => x.length >= 30 && x.length <= 700 && /[a-z]/.test(x) && x.split(/\s+/).length >= 6 && /[.!?…]["”’)\]]*$/.test(x));
}

/** The library pages that fit the question best. */
export function pickSources(question: string, topics: readonly Topic[], max = 4, minScore = 0): LibrarySource[] {
  const q = new Set(terms(question));
  return LIBRARY.map((s) => {
    const words = new Set(terms(`${s.title} ${s.about} ${s.who}`));
    const named = new Set(terms(s.topics.join(' ')));
    let score = 0;
    for (const w of q) score += (named.has(w) ? 3 : 0) + (words.has(w) ? 2 : 0);
    s.topics.forEach((t, i) => (score += topics.includes(t) ? (i === 0 ? 4 : 2.5) : 0));
    return { s, score };
  })
    .filter((x) => x.score > 0 && x.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((x) => x.s);
}

const WINDOW = 5;

/** The passages closest to the question, as numbered sentences in reading order. */
export function pickSentences(question: string, sources: SourceText[], maxChars = 11_000): Sentence[] {
  const q = [...new Set(terms(question))];
  const all = sources.map((source) => ({ source, list: sentences(source.text) }));
  // Rare words in the sources say more about a passage than common ones.
  const total = all.reduce((n, a) => n + a.list.length, 0) || 1;
  const bags = all.map((a) => a.list.map((x) => new Set(terms(x))));
  const weight = new Map(q.map((w) => [w, Math.log(1 + total / (1 + bags.flat().filter((b) => b.has(w)).length))]));
  const windows = all.flatMap(({ list }, si) => {
    const out: Array<{ si: number; from: number; score: number }> = [];
    for (let from = 0; from < list.length; from += WINDOW - 1) {
      const seen = new Set<string>();
      let score = 0;
      for (let i = from; i < Math.min(list.length, from + WINDOW); i++) for (const w of q) if (bags[si][i].has(w)) {
        score += (seen.has(w) ? 0.25 : 1) * weight.get(w)!;
        seen.add(w);
      }
      out.push({ si, from, score });
    }
    return out;
  });
  const keep = all.map(() => new Set<number>());
  let size = 0;
  const perSource = all.map(() => 0);
  for (const w of windows.filter((x) => x.score > 0).sort((a, b) => b.score - a.score)) {
    // Leave room for other voices.
    if (perSource[w.si] > (maxChars * 1.5) / Math.max(1, all.length)) continue;
    for (let i = w.from; i < Math.min(all[w.si].list.length, w.from + WINDOW); i++) {
      const n = all[w.si].list[i].length;
      if (keep[w.si].has(i) || size + n > maxChars) continue;
      keep[w.si].add(i);
      size += n;
      perSource[w.si] += n;
    }
  }
  const out: Sentence[] = [];
  all.forEach(({ source, list }, si) => [...keep[si]].sort((a, b) => a - b).forEach((at) => out.push({ ref: `S${out.length + 1}`, text: list[at], source, at })));
  return out;
}

/** The numbered sentences, grouped by source, for the prompt. */
export function sourceBlock(list: Sentence[]): string {
  const out: string[] = [];
  let last: SourceText | null = null;
  for (const s of list) {
    if (s.source !== last) out.push(`${last ? '\n' : ''}SOURCE: ${s.source.title}. ${s.source.who || s.source.publisher}`);
    last = s.source;
    out.push(`${s.ref} ${s.text}`);
  }
  return out.join('\n');
}

const MAX_QUOTE = 3;

/**
 * The model's points, each with the exact sentences behind it. A point is
 * dropped when it names no real sentence, or when it shares no wording with
 * the sentences it names (so it can't be about what they say).
 */
export function toPoints(raw: unknown, list: Sentence[]): Point[] {
  const byRef = new Map(list.map((s) => [s.ref, s]));
  const out: Point[] = [];
  for (const x of Array.isArray(raw) ? raw.slice(0, 8) : []) {
    const p = (x ?? {}) as { advice?: unknown; sentences?: unknown };
    const advice = typeof p.advice === 'string' ? p.advice.replace(/\(?\bS\d+\b\)?,?/g, '').replace(/\s+/g, ' ').trim().slice(0, 500) : '';
    const refs = (Array.isArray(p.sentences) ? p.sentences : [p.sentences]).map((r) => byRef.get(String(r ?? '').trim().toUpperCase().replace(/^(\d)/, 'S$1')));
    const first = refs.find((r) => !!r);
    if (!advice || !first) continue;
    const cited = [...new Set(refs)].filter((r): r is Sentence => !!r && r.source === first.source).sort((a, b) => a.at - b.at).slice(0, MAX_QUOTE);
    const said = new Set(terms(cited.map((c) => c.text).join(' ')));
    const mine = [...new Set(terms(advice))];
    const shared = mine.filter((w) => said.has(w)).length;
    if (shared < Math.min(2, mine.length) || shared < mine.length * 0.15) continue;
    const quote = cited.map((c, i) => (i && c.at !== cited[i - 1].at + 1 ? `… ${c.text}` : c.text)).join(' ');
    if (out.some((o) => o.quote === quote)) continue;
    const { text: _text, ...source } = first.source;
    out.push({ advice, quote, source });
  }
  return out.slice(0, 4);
}
