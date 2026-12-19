// Copy and paste of script elements, between lines of one screenplay or from
// one screenplay to another (another tab or window too: it goes through the
// system clipboard).
//
// A copy puts three things on the clipboard: the elements themselves (type
// and text, tucked into the HTML flavour so they survive the trip through
// the browser), a readable HTML script, and Fountain as plain text for
// other apps. A paste prefers the elements; failing that, plain text with
// paragraphs is read as Fountain, so a scene pasted from a text file or
// another writing app still lands as scene, cue, dialogue...

import type { ElementType, ScriptElement } from '../../api/screenplays';
import { UPPER, newId, parseFountain } from './format.ts';

const MARK = 'data-deadchat-script';
const TYPES = new Set<ElementType>(['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot', 'general', 'centered']);

export interface Clip {
  plain: string;
  html: string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Fountain for a run of elements (no title page). */
export function elementsToFountain(els: Pick<ScriptElement, 'type' | 'text'>[]): string {
  const SCENE_RE = /^(?:INT|EXT|EST|INT\.?\/EXT|EXT\.?\/INT|I\/E)[.\s]/i;
  const out: string[] = [];
  els.forEach((e, i) => {
    const t = e.text;
    const prev = els[i - 1];
    const joined = (e.type === 'dialogue' || e.type === 'parenthetical') && prev && (prev.type === 'character' || prev.type === 'dialogue' || prev.type === 'parenthetical');
    if (!joined && out.length) out.push('');
    switch (e.type) {
      case 'scene':
        out.push(SCENE_RE.test(t) ? t.toUpperCase() : `.${t.toUpperCase()}`);
        break;
      case 'character':
        out.push(t === t.toUpperCase() && /[A-Z]/.test(t) ? t : `@${t}`);
        break;
      case 'transition':
        out.push(/TO:$/.test(t.toUpperCase()) ? t.toUpperCase() : `> ${t.toUpperCase()}`);
        break;
      case 'centered':
        out.push(`> ${t} <`);
        break;
      case 'parenthetical':
        out.push(t.startsWith('(') ? t : `(${t})`);
        break;
      default:
        out.push(t);
    }
  });
  return out.join('\n');
}

/** What goes on the clipboard for these elements. */
export function toClip(els: ScriptElement[]): Clip {
  const data = encodeURIComponent(JSON.stringify(els.map((e) => ({ type: e.type, text: e.text }))));
  const body = els
    .map((e) => `<p class="sp-${e.type}" style="font-family:'Courier Prime','Courier New',monospace">${esc(e.text).replace(/\n/g, '<br>')}</p>`)
    .join('');
  return {
    plain: els.length === 1 ? els[0].text : elementsToFountain(els),
    html: `<div ${MARK}="${data}">${body}</div>`,
  };
}

/**
 * Elements from the clipboard, with fresh ids. Null when it holds plain text
 * that should just be typed into the line (no paragraphs to split it into).
 */
export function fromClip(html: string, plain: string): ScriptElement[] | null {
  const m = new RegExp(`${MARK}="([^"]*)"`).exec(html || '');
  if (m) {
    try {
      const raw = JSON.parse(decodeURIComponent(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')));
      if (Array.isArray(raw)) {
        const els = raw
          .filter((x) => x && TYPES.has(x.type) && typeof x.text === 'string')
          .map((x) => ({ id: newId(), type: x.type as ElementType, text: x.text as string }));
        if (els.length) return els;
      }
    } catch {
      /* not ours after all: fall through to the text */
    }
  }
  const text = (plain || '').replace(/\r\n?/g, '\n').trim();
  // One paragraph is just text for the line you're in.
  if (!text || !/\n\s*\n/.test(text)) return null;
  const { elements } = parseFountain(text);
  return elements.filter((e) => e.text.trim() || e.type !== 'scene');
}

/**
 * Put `clip` into `elements` where the caret is: in line `index`, replacing
 * characters `start`..`end`. Returns the new list and where the caret goes.
 *
 * One element into a line that already has words goes in as text. Otherwise
 * the line is split at the caret and the pasted elements go between the two
 * halves (an empty line is simply replaced). The line's id stays on one of
 * the pieces, so a shot pinned to it stays put.
 */
export function pasteElements(
  elements: ScriptElement[],
  index: number,
  start: number,
  end: number,
  clip: ScriptElement[],
): { elements: ScriptElement[]; focus: { id: string; pos: number } } {
  const el = elements[index];
  const before = el.text.slice(0, start);
  const after = el.text.slice(end);
  if (clip.length === 1 && (before.trim() || after.trim())) {
    let ins = clip[0].text;
    if (UPPER.has(el.type)) ins = ins.toUpperCase();
    const out = elements.map((e, i) => (i === index ? { ...e, text: before + ins + after } : e));
    return { elements: out, focus: { id: el.id, pos: before.length + ins.length } };
  }
  const pieces: ScriptElement[] = [];
  let keptId = false;
  if (before.trim()) {
    pieces.push({ ...el, text: before.trimEnd() });
    keptId = true;
  }
  clip.forEach((c, i) => {
    const takeId = !keptId && i === 0 && !after.trim();
    pieces.push(takeId ? { ...c, id: el.id } : c);
    if (takeId) keptId = true;
  });
  const last = pieces[pieces.length - 1];
  if (after.trim()) pieces.push({ id: keptId ? newId() : el.id, type: el.type, text: after.trimStart() });
  const out = [...elements.slice(0, index), ...pieces, ...elements.slice(index + 1)];
  return { elements: out, focus: { id: last.id, pos: last.text.length } };
}

/**
 * Take lines `from`..`to` (inclusive) out. A shot pinned to one of them moves
 * to the line before (or after) when that line has no shot of its own.
 */
export function removeRange<D extends { elements: ScriptElement[]; shots: { anchorId: string }[] }>(d: D, from: number, to: number): { doc: D; focusId: string } {
  const gone = new Set(d.elements.slice(from, to + 1).map((e) => e.id));
  let elements = d.elements.filter((e) => !gone.has(e.id));
  if (!elements.length) elements = [{ id: newId(), type: 'action', text: '' }];
  const near = d.elements[from - 1] ?? d.elements[to + 1] ?? elements[0];
  const taken = new Set(d.shots.filter((s) => !gone.has(s.anchorId)).map((s) => s.anchorId));
  let moved = false;
  const shots = d.shots.flatMap((s) => {
    if (!gone.has(s.anchorId)) return [s];
    if (near && !gone.has(near.id) && !taken.has(near.id) && !moved) {
      moved = true;
      return [{ ...s, anchorId: near.id }];
    }
    return [];
  });
  const focusId = near && !gone.has(near.id) ? near.id : elements[0].id;
  return { doc: { ...d, elements, shots }, focusId };
}
