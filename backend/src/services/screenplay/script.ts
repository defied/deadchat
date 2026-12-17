// Reading a screenplay: which script elements belong to a shot, and the scene
// heading they sit under. Pure functions.

import type { ScreenplayDoc, ScriptElement, Shot } from './types';

export interface SceneHeading {
  /** "Interior", "Exterior", "Interior/exterior", or '' */
  setting: string;
  location: string;
  time: string;
}

const PREFIXES: Array<[RegExp, string]> = [
  [/^(?:INT\.?\/EXT\.?|EXT\.?\/INT\.?|I\/E\.?)\s*/i, 'Interior/exterior'],
  [/^(?:INT\.?|INTERIOR)\s+/i, 'Interior'],
  [/^(?:EXT\.?|EXTERIOR)\s+/i, 'Exterior'],
  [/^(?:EST\.?)\s+/i, 'Establishing'],
];

/** "INT. JANE'S KITCHEN - NIGHT" → { setting: 'Interior', location: "Jane's kitchen", time: 'night' } */
export function parseHeading(text: string): SceneHeading {
  let rest = text.trim().replace(/^\d+[A-Z]?\s+/, '').replace(/\s+#\d+[A-Z]?#?$/, '');
  let setting = '';
  for (const [re, label] of PREFIXES) {
    if (re.test(rest)) {
      setting = label;
      rest = rest.replace(re, '');
      break;
    }
  }
  const parts = rest.split(/\s+[-–—]\s+/);
  const location = parts[0]?.trim() ?? '';
  const time = parts.slice(1).join(', ').trim();
  return { setting, location: sentenceCase(location), time: time.toLowerCase() };
}

function sentenceCase(s: string): string {
  if (!s || s !== s.toUpperCase()) return s;
  const lower = s.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** The character name in a cue, without extensions: "JANE (V.O.)", "JANE:" or "JANE ^" → "JANE". */
export function cueName(text: string): string {
  return text.replace(/\(.*?\)/g, '').replace(/\^\s*$/, '').trim().replace(/[:\s]+$/, '').trim();
}

export interface ShotSection {
  /** The scene heading element this shot sits under, if any. */
  scene: ScriptElement | null;
  heading: SceneHeading | null;
  /** Elements from the anchor up to the next shot anchor or scene heading. */
  elements: ScriptElement[];
}

/** The part of the script a shot covers. */
export function shotSection(doc: ScreenplayDoc, shot: Shot): ShotSection | null {
  const els = doc.elements;
  const start = els.findIndex((e) => e.id === shot.anchorId);
  if (start < 0) return null;
  const otherAnchors = new Set(doc.shots.filter((s) => s.id !== shot.id).map((s) => s.anchorId));
  let end = start + 1;
  while (end < els.length && els[end].type !== 'scene' && !otherAnchors.has(els[end].id)) end++;
  let scene: ScriptElement | null = null;
  for (let i = start; i >= 0; i--) {
    if (els[i].type === 'scene') {
      scene = els[i];
      break;
    }
  }
  // A highlighted shot covers exactly the highlighted text.
  if (shot.excerpt?.trim()) {
    const anchor = els[start];
    return { scene, heading: scene ? parseHeading(scene.text) : null, elements: anchor.type === 'scene' ? [] : [{ ...anchor, text: shot.excerpt.trim() }] };
  }
  return { scene, heading: scene ? parseHeading(scene.text) : null, elements: els.slice(start, end) };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Does `text` mention `name` as a whole word (screenplays capitalise names on first appearance)? */
export function mentions(text: string, name: string): boolean {
  const n = name.trim();
  if (!n) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(n)}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(text);
}
