// Word-level diff between two versions of a script line, for the
// side-by-side "what was / what will be" view. Pure functions.

export interface DiffPart {
  op: 'same' | 'del' | 'add';
  text: string;
}

/** Words, runs of spaces and single punctuation marks, so a diff never splits a word. */
export function tokens(s: string): string[] {
  return s.match(/\s+|[\p{L}\p{N}'’_-]+|[^\s\p{L}\p{N}]/gu) ?? [];
}

const MAX_CELLS = 4_000_000;

/** The parts of `before` and `after`, in order: kept, removed and added. */
export function diffWords(before: string, after: string): DiffPart[] {
  const a = tokens(before);
  const b = tokens(after);
  // Too long to compare word by word: show it as replaced.
  if (a.length * b.length > MAX_CELLS) return merge([{ op: 'del', text: before }, { op: 'add', text: after }]);
  // Longest common subsequence, from the end.
  const w = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const out: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ op: 'same', text: a[i] });
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
      // Removals before additions, so "right" → "left" reads in that order.
      out.push({ op: 'del', text: a[i++] });
    } else {
      out.push({ op: 'add', text: b[j++] });
    }
  }
  return merge(out);
}

/** Join neighbours with the same op. */
function merge(parts: DiffPart[]): DiffPart[] {
  const out: DiffPart[] = [];
  for (const p of parts) {
    if (!p.text) continue;
    const last = out[out.length - 1];
    if (last?.op === p.op) last.text += p.text;
    else out.push({ ...p });
  }
  return out;
}

/** The line with `quote` (found nearest `start`) swapped for `replacement`; null if the quote is gone. */
export function applyReplacement(text: string, quote: string, start: number | null, replacement: string, locate: (t: string, q: string, s: number | null) => number): string | null {
  const at = locate(text, quote, start);
  if (at < 0) return null;
  return text.slice(0, at) + replacement + text.slice(at + quote.length);
}
