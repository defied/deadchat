// Keeps each shot's music cue in step with the script, and draws character
// photos, prop photos and casting looks. (Shot frames come from examples: see
// examples/.)
//
// A cue whose description changed is re-rendered once it has been stable for a
// few seconds; an older render still waiting in the queue is cancelled.

import { cancel, enqueue, getJob } from '../jobQueue';
import { saveMedia } from '../mediaStore';
import { getMediaModel, type MediaModel, type Ratio } from '../media/catalog';
import { localModels } from '../influencers/media';
import { getMediaSettings } from '../media/settings';
import { describeImage } from '../media/enhance';
import { asString, llmJson } from './llm';
import { agentParts, agentPrompt, defineAgent } from './agents';
import { castingPrompt, characterPrompt, propPrompt, hashOf, planMusic } from './prompts';
import * as store from './store';
import { clipRendered, startClip } from './examples/examples';
import type { Character, Prop, Screenplay, ScreenplayMedia, Shot } from './types';

export const STABLE_MS = 6000;
export const MUSIC_MODEL = 'ace-step-v1';
const NEGATIVE = 'text, subtitles, captions, watermark, logo, signature, deformed hands, extra limbs, duplicate person, clones, matching outfits, twins';

// ── job → row sync ────────────────────────────────────────────────────────────

function friendlyError(e: string | null, role: ScreenplayMedia['role']): string {
  const msg = e || 'Failed';
  if (role === 'sound' && /ECONNREFUSED|fetch failed|No provider|tts/i.test(msg)) {
    return 'The speech service isn’t running on the GPU box (tts-service on port 8020). Start it with tts-service\\run.ps1.';
  }
  if (role === 'music' && /ace_step|ckpt_name|TextEncodeAceStepAudio|not in list/i.test(msg)) {
    return 'The ACE-Step music model isn’t installed on the GPU box: put ace_step_v1_3.5b.safetensors in ComfyUI/models/checkpoints.';
  }
  return msg;
}

/** Move finished jobs' results onto their rows. */
export function syncJobs(screenplayId: number): void {
  for (const row of store.listMedia(screenplayId)) {
    if (row.status !== 'pending' || row.job_id == null) continue;
    const job = getJob(row.job_id);
    if (!job) store.setStatus(row.id, 'failed', 'The render job no longer exists');
    else if (job.status === 'succeeded') {
      let mediaId: number | null = null;
      try {
        mediaId = (JSON.parse(job.result ?? '{}') as { media_ids?: number[] }).media_ids?.[0] ?? null;
      } catch {
        /* ignore */
      }
      if (mediaId && row.role === 'clip') {
        // ShotVL checks a clip before it's shown (and may send it back for another render).
        const sp = store.getScreenplay(screenplayId);
        if (sp) clipRendered(sp, row, mediaId);
      } else if (mediaId) {
        store.updateMedia(row.id, { status: 'ready', media_id: mediaId, error: null });
        // A frame made for a camera move is animated next.
        if (row.role === 'frame') {
          const sp = store.getScreenplay(screenplayId);
          if (sp) startClip(sp, { ...row, status: 'ready', media_id: mediaId });
        }
      }
      else store.setStatus(row.id, 'failed', 'Nothing was produced');
    } else if (job.status === 'failed' || job.status === 'canceled') {
      store.setStatus(row.id, 'failed', friendlyError(job.error || job.status, row.role));
    }
  }
}

// ── models ───────────────────────────────────────────────────────────────────

export function imageModelFor(sp: Screenplay): MediaModel {
  const chosen = sp.doc.settings.imageModel ? getMediaModel(sp.doc.settings.imageModel) : undefined;
  if (chosen?.kind === 'image') return chosen;
  const def = getMediaModel(getMediaSettings().defaultImageModel);
  if (def?.kind === 'image') return def;
  const local = localModels('image')[0];
  if (!local) throw new Error('No image model is available');
  return local;
}

function ratioFor(model: MediaModel, wanted?: string): Ratio {
  const r = (wanted ?? '21:9') as Ratio;
  if (model.ratios.includes(r)) return r;
  if (r === '21:9' && model.ratios.includes('16:9')) return '16:9';
  return model.defaults.ratio;
}

function seedFor(...parts: unknown[]): number {
  return parseInt(hashOf(...parts).slice(0, 8), 16) % 2_147_483_647;
}

// ── what renders by itself ───────────────────────────────────────────────────
// A shot's frame comes from its example (see examples/). Music cues render by
// themselves the first time, then wait for refresh.

/** Hashes the writer approved with refresh, per screenplay:shot. */
const approved = new Map<string, string>();

type Gate = 'current' | 'auto' | 'approved' | 'stale' | 'none';

function musicGate(spId: number, shot: Shot): Gate {
  const music = planMusic(shot);
  if (!music.hash) return 'none';
  const cue = store.latestMedia(spId, 'music', shot.id);
  if (cue?.hash === music.hash) return 'current';
  if (approved.get(`${spId}:${shot.id}:music`) === music.hash) return 'approved';
  return cue ? 'stale' : 'auto';
}

/** Is this shot's music cue out of date (waiting for refresh)? */
export function musicStale(spId: number, shot: Shot): boolean {
  return musicGate(spId, shot) === 'stale';
}

/** Approve the current music of `shotIds` (or every shot) and render it now. */
export function refreshShots(spId: number, shotIds: string[] | 'all'): void {
  const sp = store.getScreenplay(spId);
  if (!sp) return;
  for (const shot of sp.doc.shots) {
    if (shotIds !== 'all' && !shotIds.includes(shot.id)) continue;
    const music = planMusic(shot);
    if (music.hash) approved.set(`${spId}:${shot.id}:music`, music.hash);
  }
  reconcile(spId, Date.now(), true);
}

// ── reconcile ────────────────────────────────────────────────────────────────

const firstSeen = new Map<string, { hash: string; since: number }>();
const timers = new Map<number, NodeJS.Timeout>();

/** Re-plan a screenplay after `delayMs` (coalesces repeated calls). */
export function scheduleReconcile(screenplayId: number, delayMs = 500): void {
  const t = timers.get(screenplayId);
  if (t) clearTimeout(t);
  const timer = setTimeout(() => {
    timers.delete(screenplayId);
    try {
      reconcile(screenplayId);
    } catch (e) {
      console.error(`[screenplay] reconcile ${screenplayId} failed:`, e);
    }
  }, delayMs);
  timer.unref();
  timers.set(screenplayId, timer);
}

/** Has this hash been the target for long enough to render? */
function stable(key: string, hash: string, now: number): boolean {
  const seen = firstSeen.get(key);
  if (!seen || seen.hash !== hash) {
    firstSeen.set(key, { hash, since: now });
    return false;
  }
  return now - seen.since >= STABLE_MS;
}

function supersede(row: ScreenplayMedia | null): void {
  if (!row || row.status !== 'pending') return;
  if (row.job_id != null && getJob(row.job_id)?.status === 'queued') cancel(row.job_id);
  store.setStatus(row.id, 'superseded');
}

/** Queue whatever music is out of date. Returns true if more checks are due. */
export function reconcile(screenplayId: number, now = Date.now(), force = false): boolean {
  // force: skip the settle delay (it never overrides a refresh wait).
  syncJobs(screenplayId);
  const sp = store.getScreenplay(screenplayId);
  if (!sp) return false;
  const shotIds = new Set(sp.doc.shots.map((s) => s.id));

  // Shots that were deleted: stop their work.
  for (const row of store.listMedia(sp.id)) {
    if ((row.role === 'frame' || row.role === 'music') && row.status === 'pending' && !shotIds.has(row.target)) supersede(row);
  }
  if (sp.doc.settings.paused) return false;
  let again = false;

  for (const shot of sp.doc.shots) {
    const music = planMusic(shot);
    const cue = store.latestMedia(sp.id, 'music', shot.id);
    const mGate = musicGate(sp.id, shot);
    if (music.hash && music.prompt && (mGate === 'auto' || mGate === 'approved')) {
      if (!force && mGate !== 'approved' && !stable(`${sp.id}:${shot.id}:music`, music.hash, now)) again = true;
      else {
        supersede(cue);
        const jobId = enqueue(
          'audio',
          {
            catalogId: MUSIC_MODEL,
            prompt: music.prompt,
            duration: music.seconds,
            seed: seedFor(shot.id, 'music'),
            enhance: false,
          },
          { userId: sp.userId, heavy: true },
        );
        store.addMedia(sp.id, 'music', shot.id, { hash: music.hash, prompt: music.prompt, job_id: jobId });
      }
    } else if (!music.hash && cue?.status === 'pending') {
      supersede(cue);
    }
  }
  if (again) scheduleReconcile(sp.id, STABLE_MS + 250);
  return again;
}

// ── characters ───────────────────────────────────────────────────────────────

export type RefView = 'portrait' | 'full' | 'profile' | 'expressions';
export const REF_VIEWS: RefView[] = ['portrait', 'full', 'profile', 'expressions'];

export function queueCharacterRefs(sp: Screenplay, c: Character, views: RefView[]): ScreenplayMedia[] {
  const model = imageModelFor(sp);
  return views.map((view) => {
    const prompt = characterPrompt(c, view, sp.doc.settings.style);
    const jobId = enqueue(
      'image',
      {
        catalogId: model.id,
        prompt,
        negative: NEGATIVE,
        ratio: ratioFor(model, view === 'full' ? '9:16' : view === 'expressions' ? '1:1' : '3:4'),
        seed: Math.floor(Math.random() * 2_147_483_647),
        enhance: false,
        verifyAttempts: 1,
      },
      { userId: sp.userId, heavy: true },
    );
    return store.addMedia(sp.id, 'character', c.id, { prompt, job_id: jobId, label: view });
  });
}

// ── recreate a picked photo with the cast and props ──────────────────────────

/** The model that recreates frames: FLUX.2 [dev] on the GPU box (it takes several reference images). */
export function queuePropDrawing(sp: Screenplay, p: Prop): ScreenplayMedia {
  const model = imageModelFor(sp);
  const prompt = propPrompt(p, sp.doc.settings.style);
  const jobId = enqueue(
    'image',
    { catalogId: model.id, prompt, negative: NEGATIVE, ratio: ratioFor(model, '1:1'), seed: Math.floor(Math.random() * 2_147_483_647), enhance: false, verifyAttempts: 1 },
    { userId: sp.userId, heavy: true },
  );
  return store.addMedia(sp.id, 'prop', p.id, { prompt, job_id: jobId, label: 'Drawn with AI' });
}

// ── casting ──────────────────────────────────────────────────────────────────

export interface CastingLook {
  /** Two to five words: "wiry, freckled redhead". */
  label: string;
  /** A full appearance paragraph; casting this look copies it into the character. */
  appearance: string;
}

/** What the writer has told us about the character, for the casting call. */
export function castingBrief(c: Character): string {
  return [
    `Name: ${c.name}`,
    c.kind && c.kind !== 'human' ? `Kind: ${c.kind}${c.species ? ` (${c.species})` : ''}` : '',
    c.age ? `Age: ${c.age}` : '',
    c.gender ? `Gender: ${c.gender}` : '',
    c.role ? `Role: ${c.role}` : '',
    c.appearance?.trim() ? `Appearance so far: ${c.appearance.trim()}` : '',
    c.personality?.trim() ? `Personality: ${c.personality.trim()}` : '',
    c.backstory?.trim() ? `Backstory: ${c.backstory.trim().slice(0, 800)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

defineAgent({
  id: 'casting',
  name: 'Casting director',
  role: 'Proposes four different looks for a character that keep everything you wrote about them.',
  model: 'screenplay',
  prompt:
    'You are a casting director for an invented film character. ' +
    'Every trait the brief states is fixed: keep the same hair colour, eye colour, height, age, gender, species and named features, word for word. ' +
    'Invent concrete details only for what it leaves open: face shape, features, skin, hairstyle within the stated hair, build within the stated build, distinguishing marks. ' +
    "Physical traits only: no wardrobe, personality or story, and do not use the character's name. Never describe or resemble a real person. " +
    'Propose ONE look for the character as {"label": "a few words about the face", "appearance": "one paragraph"}.',
});

defineAgent({
  id: 'describer',
  name: 'Character describer',
  role: "Turns your rough notes about a character's looks into a clear description for the image model.",
  model: 'screenplay',
  prompt:
    'You write the visual description of an invented film character for an image model: one paragraph of concrete physical traits only ' +
    '(species or body, face, hair, skin or surface, build, height, distinguishing features). No wardrobe, no personality, no story. ' +
    'Never describe or resemble a real person. Return {"appearance": "..."}.',
});

export const castingDeps = { llmJson };

/**
 * Four distinctly different looks that all fit the writer's brief, like a
 * casting call. Anything the writer fixed stays; everything else varies.
 * Without a model, the current description is used four times (the renders
 * still differ by seed).
 */
export async function castingLooks(c: Character, count = 4): Promise<CastingLook[]> {
  const base = c.appearance?.trim() || [c.age, c.gender, c.species || c.kind].filter(Boolean).join(' ') || c.name;
  const brief = castingBrief(c);
  const name = c.name.trim();
  const looks: CastingLook[] = [];
  // One look per call, in turn, each told what has already been proposed:
  // small local models return one look (or a copy of the brief) when asked for a list.
  for (const angle of CASTING_ANGLES.slice(0, count)) {
    let look: CastingLook | null = null;
    for (let attempt = 0; attempt < 2 && !look; attempt++) {
      try {
        const { instructions, format } = agentParts('casting');
        const out = await castingDeps.llmJson<{ label?: unknown; appearance?: unknown }>(
          `${instructions} This look: ${angle}.` +
            (looks.length ? ` It must look clearly different from these already proposed: ${looks.map((l) => l.label).join('; ')}.` : '') +
            ` ${format}`,
          brief,
          { temperature: 0.9 },
        );
        const appearance = asString(out.appearance, 1500);
        if (!appearance || appearance.length < 40 || base.startsWith(appearance)) continue;
        let label = asString(out.label, 80).replace(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[\\s:–—-]*`, 'gi'), '').trim();
        if (!label || /\bword|summary|label\b/i.test(label)) label = appearance.replace(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(has|is)\\s+`, 'i'), '').split(/[,.;]/)[0].slice(0, 40);
        look = { label, appearance };
      } catch {
        // try again, then fall back
      }
    }
    looks.push(look ?? { label: `Take ${looks.length + 1}`, appearance: base });
  }
  return looks;
}

const CASTING_ANGLES = [
  'the most natural fit for the brief',
  'a sharper, more angular face',
  'a softer, rounder, younger-looking face',
  'one distinctive facial feature, such as a scar, a crooked nose, heavy brows or a gap tooth',
  'a weathered, lived-in face',
  'a clean-cut, polished face',
];

/** Queue a headshot for each look; rows are 'character' media labelled 'casting'. */
export async function castCharacter(sp: Screenplay, c: Character, count = 4): Promise<ScreenplayMedia[]> {
  const looks = await castingLooks(c, count);
  const model = imageModelFor(sp);
  const round = Date.now();
  return looks.map((look) => {
    const prompt = castingPrompt({ ...c, appearance: look.appearance }, sp.doc.settings.style);
    const jobId = enqueue(
      'image',
      {
        catalogId: model.id,
        prompt,
        negative: NEGATIVE,
        ratio: ratioFor(model, '3:4'),
        seed: Math.floor(Math.random() * 2_147_483_647),
        enhance: false,
        verifyAttempts: 1,
      },
      { userId: sp.userId, heavy: true },
    );
    const row = store.addMedia(sp.id, 'character', c.id, { prompt, job_id: jobId, label: 'casting', caption: look.appearance });
    store.updateMedia(row.id, { meta: JSON.stringify({ look: look.label, round }) });
    return { ...row, meta: JSON.stringify({ look: look.label, round }) };
  });
}

/** Turn rough notes into a concise visual description for the image model. */
export async function refineAppearance(c: Character, notes: string): Promise<string> {
  const out = await llmJson<{ appearance?: string }>(
    agentPrompt('describer'),
    `Character: ${c.name}${c.kind ? ` (${c.kind}${c.species ? `, ${c.species}` : ''})` : ''}${c.age ? `, age ${c.age}` : ''}` +
      `${c.gender ? `, ${c.gender}` : ''}\nCurrent description: ${c.appearance || '(none)'}\nWriter's notes: ${notes}`,
  );
  const appearance = asString(out.appearance, 1500);
  if (!appearance) throw new Error('The model did not return a description');
  return appearance;
}

// ── references ───────────────────────────────────────────────────────────────

export function addReference(
  sp: Screenplay,
  target: string,
  file: { bytes: Buffer; mime: string; filename?: string },
): ScreenplayMedia {
  if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.mime)) throw new Error('Upload a PNG, JPEG, WebP or GIF image');
  if (file.bytes.length > 20 * 1024 * 1024) throw new Error('Images must be under 20 MB');
  const media = saveMedia({ userId: sp.userId, type: 'image', bytes: file.bytes, mime: file.mime, originalFilename: file.filename, prompt: 'Screenplay reference' });
  const row = store.addMedia(sp.id, 'reference', target, { status: 'ready', media_id: media.id, label: file.filename ?? null });
  void captionReference(sp.id, row.id, file.bytes);
  return row;
}

/** Describe a reference photo's look so shots can borrow it. */
export async function captionReference(screenplayId: number, rowId: number, bytes: Buffer): Promise<void> {
  try {
    const caption = await describeImage(
      bytes.toString('base64'),
      'This is a mood/reference photo for a film storyboard. In one or two sentences, describe only its visual ' +
        'look: lighting, colour palette and grade, lens and framing, composition, atmosphere, setting and production ' +
        'design. Do not identify any person.',
    );
    store.updateMedia(rowId, { caption, error: null });
  } catch (e) {
    store.updateMedia(rowId, { error: `Couldn’t describe the photo: ${(e as Error).message}. Type a description instead.` });
  }
  scheduleReconcile(screenplayId, 0);
}
