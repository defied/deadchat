// Accuracy helpers backed by the local LLM:
//  * enhancePrompt: expand a short request into the detailed, model-appropriate
//    prompt modern image/video models follow best
//  * verifyImage: vision check of a generated image against the request;
//    returns concrete issues so the worker can retry with a corrected prompt

import { getOllamaUrl } from '../appSettings';
import { gpuFetch, waitUntilResumed } from '../gpuPauseState';
import { getActiveModel, getModelCapabilities } from '../chatModels';
import type { MediaModel } from './catalog';

const TIMEOUT = 180_000;

async function pickModel(needVision: boolean): Promise<string> {
  await waitUntilResumed(getOllamaUrl());
  const active = getActiveModel();
  if (!needVision) return active;
  const caps = await getModelCapabilities(active);
  if (caps.includes('vision')) return active;
  throw new Error(`Active model ${active} has no vision capability`);
}

async function chat(model: string, system: string, user: string, images?: string[], json = false): Promise<string> {
  const r = await gpuFetch(`${getOllamaUrl()}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      think: false,
      ...(json ? { format: 'json' } : {}),
      options: { temperature: 0.4, num_ctx: 8192 },
      // Short keep-alive: the GPU is needed by ComfyUI right after this.
      keep_alive: '30s',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user, ...(images?.length ? { images } : {}) },
      ],
    }),
  }, { timeoutMs: TIMEOUT });
  if (!r.ok) throw new Error(`Ollama ${r.status}: ${await r.text()}`);
  const data = (await r.json()) as { message?: { content?: string } };
  return (data.message?.content ?? '').trim();
}

function styleGuide(model: MediaModel): string {
  if (model.kind === 'video') {
    return [
      'Write ONE paragraph (60-120 words) describing a single continuous shot, in this order:',
      'subject and action, setting, camera (shot size, movement, lens), lighting, mood/style, and sound if relevant.',
      'Use concrete visual verbs for motion. Describe what changes over time. No lists, no shot numbers.',
      model.needsImage ? 'A start image is provided to the video model: describe the MOTION and camera, do not re-describe everything in the frame.' : '',
    ].join(' ');
  }
  const textHeavy = model.strengths.some((s) => /text|typography/.test(s));
  return [
    'Write ONE paragraph (50-110 words): main subject first with precise attributes (count, colors, materials, pose),',
    'then setting, composition and framing, lighting, and style/medium.',
    textHeavy ? 'If the request includes words to show in the image, quote them exactly in double quotes and say where they appear.' : '',
    'Be literal: every object, number and color the user asked for must be stated explicitly.',
  ].join(' ');
}

/** Returns an improved prompt, or the original if the LLM is unavailable. */
export async function enhancePrompt(userPrompt: string, model: MediaModel): Promise<string> {
  const llm = await pickModel(false);
  const system =
    `You turn short requests into prompts for the ${model.label} ${model.kind} model. ` +
    `${styleGuide(model)} Keep every detail the user specified and never contradict it; add only what is missing ` +
    `(lighting, composition, lens, style) and keep additions consistent with the request. ` +
    `Output ONLY the prompt text — no preface, quotes, or notes.`;
  const out = await chat(llm, system, userPrompt);
  const cleaned = out.replace(/^["'`]+|["'`]+$/g, '').replace(/^prompt:\s*/i, '').trim();
  return cleaned.length >= Math.min(20, userPrompt.length) ? cleaned : userPrompt;
}

export interface Verdict {
  score: number; // 1-10
  pass: boolean;
  issues: string[];
  /** A hard rule passed in `rules` was broken. */
  rulesBroken?: boolean;
}

/**
 * Ask the vision LLM whether the image satisfies the request. `rules` are hard
 * content rules: breaking any of them fails the image whatever its score.
 */
export async function verifyImage(userPrompt: string, imageB64: string, rules?: string, allowed?: string): Promise<Verdict> {
  const llm = await pickModel(true);
  const system =
    'You are a strict QA reviewer for AI-generated images. Compare the image with the request. ' +
    'Check: requested subjects present, exact counts, colors, spatial relations, any requested text spelled exactly, ' +
    'and obvious defects (extra/missing fingers or limbs, melted faces, garbled text). ' +
    (allowed ? `Allowed in this request, never a problem or a rule break: ${allowed} ` : '') +
    (rules
      ? `Hard rules (look closely; when unsure, treat the rule as broken): ${rules} ` +
        'Respond with JSON: {"rulesBroken": <true|false>, "score": <1-10>, "issues": ["<specific problem>", ...]}. ' +
        'If any hard rule is broken, set rulesBroken true, score 1, and say what is visible and where. ' +
        'rulesBroken is ONLY for the hard rules: framing, pose, clothing or other differences from the request ' +
        'lower the score and go in issues, but never set rulesBroken. '
      : 'Respond with JSON: {"score": <1-10>, "issues": ["<specific problem>", ...]}. ') +
    'Score 8+ means the image satisfies the request. Issues must be concrete and fixable; empty list if none.';
  const raw = await chat(llm, system, `Request: ${userPrompt}`, [imageB64], true);
  try {
    const d = JSON.parse(raw) as { score?: number; issues?: unknown; rulesBroken?: unknown };
    const rulesBroken = !!rules && d.rulesBroken !== false;
    const score = rulesBroken ? 1 : Math.max(1, Math.min(10, Number(d.score) || 1));
    const issues = Array.isArray(d.issues) ? d.issues.map(String).filter(Boolean).slice(0, 6) : [];
    if (rulesBroken && !issues.length) issues.push('A content rule was broken');
    return { score, issues, pass: !rulesBroken && score >= 8, rulesBroken };
  } catch {
    // Unparseable: don't block ordinary images, but never pass one that has hard rules.
    return rules
      ? { score: 1, pass: false, issues: ['The reviewer gave no usable answer'], rulesBroken: true }
      : { score: 10, pass: true, issues: [] };
  }
}

/**
 * Does the person in a generated image look exactly like their photos? The first
 * image is the result; the photos follow, in the order of `people`.
 */
export async function verifyLikeness(imageB64: string, people: Array<{ name: string; images: string[] }>): Promise<Verdict> {
  const withPhotos = people.filter((p) => p.images.length);
  if (!withPhotos.length) return { score: 10, pass: true, issues: [] };
  const llm = await pickModel(true);
  let n = 1;
  const listing = withPhotos
    .map((p) => {
      const nums = p.images.map(() => ++n);
      return `${p.name}: reference photo${nums.length > 1 ? 's' : ''} ${nums.join(', ')}`;
    })
    .join('; ');
  const system =
    'You check casting continuity for a film. Image 1 is a generated frame; the other images are reference photos of the actors who must appear in it. ' +
    'For each actor, find them in image 1 and compare them with their reference photos feature by feature: face shape, eyes, eyebrows, nose, mouth, ' +
    'skin tone, hair colour, hairstyle and length, facial hair, apparent age and build. Ignore pose, expression, lighting and camera angle. ' +
    'Respond with JSON: {"score": <1-10>, "issues": ["<concrete difference to fix>", ...]}. ' +
    'Score 9 or 10 only if every actor would pass as the same person as in their photos; a resemblance or a blend with someone else is 6 or lower; ' +
    'an actor missing from image 1 is 1. Issues name the actor and the feature that differs, e.g. "Jane: hair is straight, photos show tight curls"; empty list if none.';
  const raw = await chat(llm, system, `Actors: ${listing}.`, [imageB64, ...withPhotos.flatMap((p) => p.images)], true);
  try {
    const d = JSON.parse(raw) as { score?: number; issues?: unknown };
    const score = Math.max(1, Math.min(10, Number(d.score) || 1));
    const issues = Array.isArray(d.issues) ? d.issues.map(String).filter(Boolean).slice(0, 6) : [];
    return { score, issues, pass: score >= 9, rulesBroken: false };
  } catch {
    return { score: 5, pass: false, issues: ['The likeness check gave no usable answer'], rulesBroken: false };
  }
}

/** One chat turn with the local model (vision when images are given). */
export async function localChat(system: string, user: string, images?: string[]): Promise<{ model: string; text: string }> {
  const model = await pickModel(!!images?.length);
  return { model, text: await chat(model, system, user, images) };
}

/** Describe an image with the vision model, following `instruction`. */
export async function describeImage(imageB64: string, instruction: string): Promise<string> {
  const llm = await pickModel(true);
  const out = await chat(llm, instruction, 'Describe the attached image.', [imageB64]);
  return out.replace(/^["'`]+|["'`]+$/g, '').trim().slice(0, 800);
}

/** Rewrite the prompt so the next attempt fixes the reviewer's issues. */
export async function correctPrompt(
  userPrompt: string,
  previous: string,
  issues: string[],
  model: MediaModel,
  rules?: string,
): Promise<string> {
  const llm = await pickModel(false);
  const system =
    `You fix prompts for the ${model.label} image model. ${styleGuide(model)} ` +
    'Rewrite the previous prompt so the listed problems cannot recur: state the missing or wrong elements more ' +
    'explicitly and earlier in the prompt. ' +
    (rules
      ? `The image must follow these rules: ${rules} Image models draw whatever a prompt names, even when it says ` +
        '"covered" or "no", so never name what must stay hidden. Foam and thin fabric do not hide the body reliably: ' +
        'change the framing so the problem area is out of shot or turned away (a close-up cropped at the ' +
        'collarbones, back to the camera, knees hugged to the chest, a thick towel wrapped high). '
      : '') +
    'Output ONLY the new prompt.';
  const user = `Original request: ${userPrompt}\n\nPrevious prompt: ${previous}\n\nProblems found in the result:\n- ${issues.join('\n- ')}`;
  const out = await chat(llm, system, user);
  return out.replace(/^["'`]+|["'`]+$/g, '').trim() || previous;
}
