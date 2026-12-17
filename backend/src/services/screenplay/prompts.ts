// Prompts for a shot's music cue and for character and prop reference photos,
// straight from what the writer wrote. Nothing here changes the script.

import { createHash } from 'crypto';
import type { Character, Prop, Shot } from './types';

export function hashOf(...parts: unknown[]): string {
  return createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

/**
 * A frame is one moment: the start of the shot's action, not the whole
 * paragraph (several actions in one prompt get drawn as several people).
 */
export function firstMoment(action: string, maxWords = 28): string {
  const sentences = action.match(/[^.!?]+[.!?]+(?:["”’)]+)?|[^.!?]+$/g)?.map((x) => x.trim()).filter(Boolean) ?? [];
  const out: string[] = [];
  let words = 0;
  for (const x of sentences) {
    const n = x.split(/\s+/).length;
    if (out.length && (out.length >= 2 || words + n > maxWords)) break;
    out.push(x);
    words += n;
  }
  return out.join(' ') || action;
}

export const MUSIC_MIN_S = 5;
export const MUSIC_MAX_S = 120;

export interface MusicPlan {
  prompt?: string;
  seconds?: number;
  hash?: string;
}

/** The music prompt for a shot's cue, if it has one. */
export function planMusic(shot: Shot): MusicPlan {
  const desc = shot.music?.trim();
  if (!desc) return {};
  const seconds = Math.round(Math.min(MUSIC_MAX_S, Math.max(MUSIC_MIN_S, shot.seconds || 20)));
  const prompt = `${desc.replace(/\s+/g, ' ').replace(/\.$/, '')}, film score, instrumental`;
  return { prompt, seconds, hash: hashOf(prompt, seconds, 0) };
}

/** Prompt for a character reference photo. */
/**
 * A casting headshot: the face decides, so no costume or props (a wardrobe
 * full of sneakers and phones turns a headshot into a full-body fashion shot).
 */
export function castingPrompt(c: Character, style?: string): string {
  const who = c.appearance?.trim() || [c.age, c.gender, c.species || c.kind].filter(Boolean).join(' ') || c.name;
  return [
    `Casting headshot: ${who}`,
    'tight head-and-shoulders close-up, the face fills most of the frame, looking straight at the camera, relaxed neutral expression',
    'plain dark grey t-shirt, nothing in the hands',
    'plain grey studio backdrop, soft even lighting',
    style?.trim() || 'photorealistic',
    'No text or watermark',
  ].join('. ');
}

/** A clean reference photo of a prop, for putting it into frames later. */
export function propPrompt(p: Prop, style?: string): string {
  return [
    `Product reference photo of ${p.name.trim()}${p.description?.trim() ? `: ${p.description.trim()}` : ''}`,
    'the whole object in frame, three-quarter view, sharp focus, isolated on a plain light grey background, soft even studio lighting',
    style?.trim() || 'photorealistic',
    'No text, labels, hands or people',
  ].join('. ');
}

export function characterPrompt(c: Character, view: 'portrait' | 'full' | 'profile' | 'expressions', style?: string): string {
  const who = [
    c.appearance?.trim() || [c.age, c.gender, c.species || c.kind].filter(Boolean).join(' ') || c.name,
    c.wardrobe?.trim() ? `wearing ${c.wardrobe.trim()}` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const framing = {
    portrait: 'head-and-shoulders portrait, looking at the camera, neutral expression',
    full: 'full-body shot standing, head to toe visible, neutral pose',
    profile: 'side profile view, head and shoulders',
    expressions: 'character expression sheet: the same face showing four different expressions in a grid',
  }[view];
  return [
    `Character reference photo of ${c.name}: ${who}`,
    framing,
    'plain neutral studio backdrop, even soft lighting',
    style?.trim() || 'photorealistic',
    'No text or watermark',
  ].join('. ');
}
