// Changing the case of highlighted script text.

export type TextCase = 'upper' | 'lower' | 'title' | 'sentence';

/** The menu, each choice written in the case it makes. */
export const CASES: Array<{ kind: TextCase; label: string }> = [
  { kind: 'upper', label: 'UPPERCASE' },
  { kind: 'lower', label: 'lowercase' },
  { kind: 'title', label: 'Title Case' },
  { kind: 'sentence', label: 'Sentence case' },
];

/** A word, keeping "don't" and "Jane’s" in one piece. */
const WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;

/**
 * `text` in the given case. `before` is what precedes it in its line: a
 * highlight that starts partway through a word doesn't get a capital there.
 */
export function changeCase(text: string, kind: TextCase, before = ''): string {
  if (kind === 'upper') return text.toUpperCase();
  const lower = text.toLowerCase();
  if (kind === 'lower') return lower;
  const midWord = /[\p{L}\p{M}\p{N}]['’]?$/u.test(before) && /^['’]?[\p{L}\p{M}\p{N}]/u.test(text);
  if (kind === 'title') {
    return lower.replace(WORD, (w, at: number) => (midWord && at <= 1 ? w : w.replace(/^\p{L}/u, (c) => c.toUpperCase())));
  }
  const out = lower
    // After a full stop, but not after a trailing-off "well... maybe" or an "i.e.".
    .replace(/((?:^|[^.])[.!?]["'”’)]*\s+["'“‘(]*)(\p{L})/gu, (m, gap: string, c: string, at: number) => (lower[at - 1] === '.' ? m : gap + c.toUpperCase()))
    // "i" and "i'm", but not "i.e."
    .replace(/(^|[^\p{L}\p{M}\p{N}'’])i(?![\p{L}\p{M}\p{N}]|\.\p{L})/gu, (m, gap: string, at: number) => (midWord && at === 0 && !gap ? m : `${gap}I`));
  return midWord ? out : out.replace(/^[^\p{L}\p{N}]*\p{L}/u, (s) => s.toUpperCase());
}

/** What Shift+F3 turns `text` into next: capitals, then lowercase, then sentence case. */
export function nextCase(text: string, before = ''): TextCase {
  if (text !== text.toLowerCase() && text === text.toUpperCase()) return 'lower';
  if (text === text.toLowerCase() && changeCase(text, 'sentence', before) !== text) return 'sentence';
  return 'upper';
}
