// Asking a cinematography model (e.g. ShotVL, trained on film shots) what kind
// of shot an image is, one multiple-choice question per shot value.

import { getOllamaUrl } from '../../appSettings';
import { gpuFetch } from '../../gpuPauseState';
import { withGpu } from '../gpuGate';
import { currentWaitListener } from '../llm';

import { ANGLES, COMPOSITIONS, FRAMINGS, LENS_SIZES, LIGHT_CONDITIONS, LIGHT_TYPES, SIZES, type ShotSetup } from '../cinema';

export { ANGLES, FRAMINGS, SIZES };

export type Expected = ShotSetup;

/** Ask one multiple-choice question about the photo (or frames, in order); returns the chosen option, or null. */
export async function ask(model: string, imageB64: string | string[], question: string, options: readonly string[]): Promise<string | null> {
  const letters = options.map((_, i) => String.fromCharCode(65 + i));
  const prompt = `${question}\nOptions:\n${options.map((o, i) => `${letters[i]}. ${o}`).join('\n')}\nAnswer with the option's letter only.`;
  const r = await withGpu(model, () =>
    gpuFetch(`${getOllamaUrl()}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, stream: false, keep_alive: '60s', options: { temperature: 0 }, messages: [{ role: 'user', content: prompt, images: Array.isArray(imageB64) ? imageB64 : [imageB64] }] }),
    }, { timeoutMs: 120_000 }),
    currentWaitListener(),
  );
  if (!r.ok) throw new Error(`${model}: ${r.status} ${(await r.text()).slice(0, 160)}`);
  const text = ((await r.json()) as { message?: { content?: string } }).message?.content ?? '';
  return parseChoice(text, options);
}

/** "B", "B.", "(B) Wide", "Wide" → the option. */
export function parseChoice(text: string, options: readonly string[]): string | null {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const letter = /^\(?([A-Z])\)?(?:[.):\s]|$)/.exec(t)?.[1] ?? /answer(?: is)?[:\s]*\(?([A-Z])\)?\b/i.exec(t)?.[1];
  if (letter) {
    const i = letter.toUpperCase().charCodeAt(0) - 65;
    if (options[i]) return options[i];
  }
  const byName = [...options].sort((a, b) => b.length - a.length).find((o) => t.toLowerCase().includes(o.toLowerCase()));
  return byName ?? null;
}

export const QUESTIONS: Array<{ field: keyof Expected; question: string; options: readonly string[]; ordered?: boolean }> = [
  { field: 'size', question: 'What is the shot size of this image?', options: SIZES, ordered: true },
  { field: 'framing', question: 'What is the framing of this shot?', options: FRAMINGS },
  { field: 'angle', question: 'What is the camera angle of this shot?', options: ANGLES },
  { field: 'lens', question: 'What lens size was used for this shot?', options: LENS_SIZES, ordered: true },
  { field: 'lightType', question: 'What is the lighting type of this shot?', options: LIGHT_TYPES },
  { field: 'lightCondition', question: 'What is the lighting condition of this shot?', options: LIGHT_CONDITIONS },
  { field: 'composition', question: 'What is the composition of this shot?', options: COMPOSITIONS },
];
