// Shot examples. The writer gives a shot an image or video it should look
// like; ShotVL reads how it was shot (size, framing, angle, lens, light,
// composition, movement) into the shot's values. Left as read, the shot's
// frame is the example itself. Once the writer changes a value, or swaps in
// the film's own cast and props, a new frame is drawn with the example as the
// reference, so only what changed changes.

import fs from 'node:fs';
import db from '../../../db/connection';
import { cancel, enqueue, getJob } from '../../jobQueue';
import { getMedia, getMediaPath, saveMedia, saveMediaFile } from '../../mediaStore';
import { getMediaModel, type MediaModel, type Ratio } from '../../media/catalog';
import { knownAvailable } from '../../media/runner';
import { getShotCheckModel } from '../../media/settings';
import { localChat } from '../../media/enhance';
import { SETUP_FIELDS, type SetupField, type ShotSetup } from '../cinema';
import { ask, QUESTIONS } from '../finds/framing';
import { agentPrompt, defineAgent } from '../agents';
import * as store from '../store';
import type { Character, Prop, Screenplay, ScreenplayMedia, Shot } from '../types';
import { fetchExample, LinkError, type Fetched } from './fetch';
import { imageStills, videoStills, type Stills } from './frames';

export const EXAMPLE_MODEL = 'flux2-dev';
const NEGATIVE = 'text, subtitles, captions, watermark, logo, signature, deformed hands, extra limbs, duplicate person, clones';
/**
 * Image-to-video for camera moves. Wan 2.2 Fun Camera follows an explicit camera
 * path (DeadChat's camera node); without it, the move is only described in words.
 */
export const CAMERA_MODEL = 'wan22-14b-camera';
export const CLIP_MODELS = [CAMERA_MODEL, 'wan22-14b-i2v', 'wan22-5b'];
/** Stills ShotVL looks at to read a clip's camera move (more than for an example: the move is the point). */
const CLIP_STILLS = 12;
/**
 * Moves ShotVL can't reliably tell apart in a short clip, accepted for each other:
 * an arc reads as a truck or pan, a crane as a pedestal or tilt, a dolly as a zoom.
 */
export const CLOSE_MOVES: Record<string, string[]> = {
  Arc: ['Truck', 'Pan'],
  Truck: ['Arc'],
  Crane: ['Pedestal', 'Tilt'],
  Pedestal: ['Crane'],
  'Dolly in': ['Zoom in'],
  'Dolly out': ['Zoom out'],
  'Zoom in': ['Dolly in'],
  'Zoom out': ['Dolly out'],
};
const CLIP_NEGATIVE = 'static image, frozen frame, morphing, face changing, flicker, jump cut, text, watermark, extra limbs, distorted face';
/** Photos of one character given to FLUX.2, so it gets the face from more than one angle. */
const PHOTOS_PER_PERSON = 2;
const IMAGE_MIME = /^image\/(png|jpe?g|webp|gif)$/;
const VIDEO_MIME = /^video\/(mp4|webm|quicktime)$/;

export interface Detected {
  /** Short labels for the people in the example ("woman at the desk"). */
  people: string[];
  /** Notable objects ("oil lamp", "radio handset"). */
  objects: string[];
}

/** What a shot example row keeps in its meta. */
export interface ExampleMeta {
  kind?: 'image' | 'video';
  /** The web address it came from. */
  source?: string;
  stage?: 'downloading' | 'reading' | 'done';
  /** Media ids of the stills ShotVL read, in time order. */
  stills?: number[];
  /** Media id of the still that stands for the shot. */
  key?: number;
  width?: number;
  height?: number;
  /** Video: its length and the part used, seconds. */
  duration?: number;
  in?: number;
  out?: number;
  /** ShotVL's read of the example. */
  analysis?: ShotSetup;
  detected?: Detected;
}

/** What a frame drawn from an example keeps in its meta. */
export interface GeneratedMeta {
  example: number;
  /** The shot values it was made with. */
  setup: ShotSetup;
  /** Values that differ from ShotVL's read. */
  changes: Array<{ field: SetupField; from?: string; to: string }>;
  /** People and objects replaced: detected label → character / prop id. */
  swaps: Array<{ from: string; kind: 'character' | 'prop'; id: string; name: string }>;
  /** The camera movement to animate the frame with, once it's ready (a 'clip' row). */
  motion?: string;
}

/** What a clip keeps in its meta. */
export interface ClipMeta {
  /** The frame row it animates. */
  frame: number;
  movement: string;
  /** The values ShotVL must see in the clip: the move, and every value changed from the example. */
  expect?: ShotSetup;
  /** Which render this is (1 = first); a clip ShotVL rejects is rendered again up to CLIP_ATTEMPTS. */
  attempt?: number;
  stage?: 'rendering' | 'checking';
  /** ShotVL's read of each rejected render, and what didn't match. */
  checks?: Array<{ attempt: number; read: ShotSetup; wrong: ClipMismatch[] }>;
}

export interface ClipMismatch {
  field: SetupField;
  want: string;
  got?: string;
}

/** Renders of one clip before ShotVL's rejections fail it. */
export const CLIP_ATTEMPTS = 3;

export function parseMeta<T>(row: Pick<ScreenplayMedia, 'meta'> | null | undefined): T | null {
  if (!row?.meta) return null;
  try {
    return JSON.parse(row.meta) as T;
  } catch {
    return null;
  }
}

function writeMeta(rowId: number, patch: Partial<ExampleMeta>): ExampleMeta {
  const meta = { ...(parseMeta<ExampleMeta>(store.getMedia(rowId)) ?? {}), ...patch };
  store.updateMedia(rowId, { meta: JSON.stringify(meta) });
  return meta;
}

export function exampleOf(sp: Screenplay, shot: Shot): ScreenplayMedia | null {
  if (!shot.example) return null;
  const row = store.getMedia(shot.example);
  return row && row.screenplay_id === sp.id && row.role === 'example' && row.target === shot.id ? row : null;
}

function shotOf(sp: Screenplay, shotId: string): Shot {
  const shot = sp.doc.shots.find((s) => s.id === shotId);
  if (!shot) throw new Error('That shot no longer exists. Save and try again.');
  return shot;
}

// ── bringing an example in ───────────────────────────────────────────────────

/** Testing seam: the slow parts (download, stills, the models). */
export const exampleDeps = {
  fetchExample,
  imageStills,
  videoStills,
  analyze: (stills: Stills, kind: 'image' | 'video') => analyzeStills(stills, kind),
  detect: (keyB64: string) => detectSubjects(keyB64),
  chat: localChat,
};

/**
 * Start an example for a shot from an uploaded file or a web link. Returns its
 * row at once (pending); the download, the stills and ShotVL's read follow in
 * the background, and the shot gets its first frame (the example itself).
 */
export function addExample(sp: Screenplay, shotId: string, from: { file: Fetched } | { url: string }): ScreenplayMedia {
  shotOf(sp, shotId);
  if ('file' in from && !IMAGE_MIME.test(from.file.mime) && !VIDEO_MIME.test(from.file.mime)) {
    fs.rmSync(from.file.tmpPath, { force: true });
    throw new Error('Use a JPG, PNG, WebP or GIF image, or an MP4, WebM or MOV video');
  }
  const source = 'url' in from ? from.url.trim().slice(0, 2000) : undefined;
  const row = store.addMedia(sp.id, 'example', shotId, { label: 'file' in from ? from.file.filename.slice(0, 200) : source ?? null });
  const meta: ExampleMeta = { stage: source ? 'downloading' : 'reading', ...(source ? { source } : {}) };
  store.updateMedia(row.id, { meta: JSON.stringify(meta) });
  void prepare(sp, shotId, row.id, from);
  return { ...row, meta: JSON.stringify(meta) };
}

async function prepare(sp: Screenplay, shotId: string, rowId: number, from: { file: Fetched } | { url: string }): Promise<void> {
  try {
    const file = 'file' in from ? from.file : await exampleDeps.fetchExample(from.url);
    const kind = VIDEO_MIME.test(file.mime) ? 'video' : 'image';
    const media = saveMediaFile({ userId: sp.userId, type: kind, tmpPath: file.tmpPath, mime: file.mime, originalFilename: file.filename, prompt: 'Screenplay shot example' });
    store.updateMedia(rowId, { media_id: media.id, ...(store.getMedia(rowId)?.label ? {} : { label: file.filename.slice(0, 200) }) });
    writeMeta(rowId, { kind, stage: 'reading' });
    await read(sp, shotId, rowId);
  } catch (e) {
    store.setStatus(rowId, 'failed', e instanceof LinkError ? e.message : `Couldn’t use that example: ${(e as Error).message}`);
  }
}

/** Take stills from the example, have ShotVL read them, and give the shot the example as its frame. */
async function read(sp: Screenplay, shotId: string, rowId: number, range?: { in?: number; out?: number }): Promise<void> {
  const row = store.getMedia(rowId);
  const meta = parseMeta<ExampleMeta>(row) ?? {};
  const media = row?.media_id ? getMedia(row.media_id) : null;
  if (!row || !media) throw new Error('The example file is missing');
  const file = getMediaPath(media.filename);
  const stills = meta.kind === 'video' ? await exampleDeps.videoStills(file, range) : await exampleDeps.imageStills(file);
  const ids = stills.frames.map((buf, i) => saveMedia({ userId: sp.userId, type: 'image', bytes: buf, mime: 'image/jpeg', originalFilename: `still-${i + 1}.jpg`, prompt: 'Screenplay shot example still' }).id);
  writeMeta(rowId, {
    stills: ids,
    key: ids[stills.key],
    width: stills.width,
    height: stills.height,
    ...(stills.duration ? { duration: stills.duration, in: range?.in ?? 0, out: range?.out ?? stills.duration } : {}),
  });
  const [analysis, detected] = await Promise.all([
    exampleDeps.analyze(stills, meta.kind ?? 'image'),
    exampleDeps.detect(stills.frames[stills.key].toString('base64')).catch(() => ({ people: [], objects: [] })),
  ]);
  writeMeta(rowId, { analysis, detected, stage: 'done' });
  store.updateMedia(rowId, { status: 'ready', error: null });
  // Untouched, the shot is the example: its frame is a copy of the key still.
  const fresh = store.getScreenplay(sp.id);
  const shot = fresh?.doc.shots.find((s) => s.id === shotId);
  if (fresh && shot && (!shot.example || shot.example === rowId)) copyFrame(fresh, shotId, rowId, analysis);
}

/** Use another part of a video example: new stills, read again. */
export async function retrim(sp: Screenplay, shotId: string, rowId: number, range: { in?: number; out?: number }): Promise<ScreenplayMedia> {
  const row = store.getMedia(rowId);
  if (!row || row.screenplay_id !== sp.id || row.role !== 'example' || row.target !== shotId) throw new Error('That example no longer exists');
  if (parseMeta<ExampleMeta>(row)?.kind !== 'video') throw new Error('Only a video example can be trimmed');
  store.updateMedia(rowId, { status: 'pending', error: null });
  writeMeta(rowId, { stage: 'reading' });
  void read(sp, shotId, rowId, range).catch((e) => store.setStatus(rowId, 'failed', `Couldn’t read that part of the video: ${(e as Error).message}`));
  return store.getMedia(rowId)!;
}

// ── ShotVL ───────────────────────────────────────────────────────────────────

export const MOVEMENT_QUESTION = 'These images are frames from one shot, in time order. What is the camera movement in this shot?';

/** Every shot value ShotVL can read: one multiple-choice question each; movement only from a video. */
export async function analyzeStills(stills: Stills, kind: 'image' | 'video'): Promise<ShotSetup> {
  const model = getShotCheckModel();
  if (!model) throw new Error('Set the cinematography model (e.g. shotvl:7b) in Admin › Media to read examples');
  const key = stills.frames[stills.key].toString('base64');
  const out: ShotSetup = {};
  for (const q of QUESTIONS) {
    const got = await ask(model, key, q.question, q.options);
    if (got) out[q.field] = got;
  }
  if (kind === 'video' && stills.frames.length > 1) {
    const got = await ask(model, stills.frames.map((f) => f.toString('base64')), MOVEMENT_QUESTION, SETUP_FIELDS.movement.options);
    if (got) out.movement = got;
  }
  if (!Object.keys(out).length) throw new Error(`${model} didn’t answer. Check that it’s pulled in Ollama.`);
  return out;
}

defineAgent({
  id: 'spotter',
  name: 'Cast and prop spotter',
  role: 'Lists the people and notable props in a shot example, so the film’s own cast and props can take their place.',
  model: 'vision',
  prompt:
    'You look at a frame from a film that a writer wants to use as the model for a shot, and list who and what is in it, so ' +
    'they can be swapped for the film\'s own actors and props. Name people by where they are or what they do, never by who ' +
    'they might be ("woman at the desk", "man in the doorway"). Name up to six notable props a story could care about ("oil ' +
    'lamp", "radio handset"), not walls, floors or sky. ' +
    'Return {"people": ["short label", …], "objects": ["short label", …]}. JSON only.',
});

export function parseDetected(text: string): Detected {
  const m = /\{[\s\S]*\}/.exec(text.replace(/<think>[\s\S]*?<\/think>/g, ''));
  if (!m) return { people: [], objects: [] };
  try {
    const j = JSON.parse(m[0]) as { people?: unknown; objects?: unknown };
    const list = (v: unknown, max: number) =>
      [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string').map((x) => x.trim().slice(0, 80)).filter(Boolean))].slice(0, max);
    return { people: list(j.people, 6), objects: list(j.objects, 6) };
  } catch {
    return { people: [], objects: [] };
  }
}

async function detectSubjects(keyB64: string): Promise<Detected> {
  const { text } = await exampleDeps.chat(agentPrompt('spotter'), 'List the people and props in this frame.', [keyB64]);
  return parseDetected(text);
}

// ── the shot's frame ─────────────────────────────────────────────────────────

/** Shot values that differ from what ShotVL read. */
export function changesFrom(analysis: ShotSetup | undefined, setup: ShotSetup | undefined): GeneratedMeta['changes'] {
  const out: GeneratedMeta['changes'] = [];
  for (const f of Object.keys(SETUP_FIELDS) as SetupField[]) {
    const to = setup?.[f];
    if (to && to !== analysis?.[f]) out.push({ field: f, ...(analysis?.[f] ? { from: analysis[f] } : {}), to });
  }
  return out;
}

/** The swaps that are on and point at a cast member or prop that exists. */
export function activeSwaps(shot: Shot, characters: Character[], props: Prop[], detected?: Detected): GeneratedMeta['swaps'] {
  if (!shot.swap?.on) return [];
  const out: GeneratedMeta['swaps'] = [];
  for (const [from, cid] of Object.entries(shot.swap.people ?? {})) {
    const c = characters.find((x) => x.id === cid);
    if (c && (!detected || detected.people.includes(from))) out.push({ from, kind: 'character', id: c.id, name: c.name });
  }
  for (const [from, pid] of Object.entries(shot.swap.objects ?? {})) {
    const p = props.find((x) => x.id === pid);
    if (p && (!detected || detected.objects.includes(from))) out.push({ from, kind: 'prop', id: p.id, name: p.name });
  }
  return out;
}

const CHANGE_WORDS: Partial<Record<SetupField, string>> = {
  size: 'shot size',
  framing: 'framing',
  angle: 'camera angle',
  lens: 'lens',
  lightType: 'lighting',
  lightCondition: 'light quality',
  composition: 'composition',
  movement: 'camera movement',
};

export interface PromptSwap {
  from: string;
  name: string;
  look?: string;
  /** Its reference image number (image 2, 3…), when it has a photo. */
  image?: number;
  /** All its reference image numbers, when it has several photos (people). */
  images?: number[];
}

/** The edit prompt: keep image 1, change only what the writer changed. */
export function examplePrompt(o: { changes: GeneratedMeta['changes']; people: PromptSwap[]; objects: PromptSwap[]; style?: string }): string {
  // Movement can't be shown in a still: it doesn't change the frame.
  const changes = o.changes.filter((c) => c.field !== 'movement');
  const lines = [
    'Remake image 1 as a new frame of the same film shot. Keep its setting, production design, time of day, colour palette, grade, film look and mood, and keep everything not listed below as it is',
  ];
  if (changes.length) {
    lines.push(
      `Shoot it differently: ${changes
        .map((c) => `${CHANGE_WORDS[c.field] ?? c.field} ${c.from ? `from ${c.from.toLowerCase()} ` : ''}to ${c.to.toLowerCase()}`)
        .join('; ')}. Move the camera and re-light as that needs, keeping the same place and subjects`,
    );
  } else {
    lines.push('Keep the camera position, framing, angle, lens and light exactly as in image 1');
  }
  for (const p of o.people) {
    const imgs = p.images?.length ? p.images : p.image ? [p.image] : [];
    const where = imgs.length > 1 ? `images ${imgs.slice(0, -1).join(', ')} and ${imgs[imgs.length - 1]}` : `image ${imgs[0]}`;
    lines.push(
      imgs.length
        ? `Replace the ${p.from} entirely with ${p.name}, the exact person shown in ${where}: the same face, facial features, eyes, nose, mouth, skin tone, hair colour, hairstyle, age and build, identical to ${where} and not a blend with the original person${p.look ? ` (${p.look})` : ''}. Only the pose, position and the light on them come from image 1`
        : `The ${p.from} becomes ${p.name}${p.look ? ` (${p.look})` : ''}, in the same place and pose`,
    );
  }
  for (const p of o.objects) {
    lines.push(`The ${p.from} becomes the ${p.name}${p.image ? `, exactly like the one in image ${p.image}` : ''}${p.look ? ` (${p.look})` : ''}`);
  }
  lines.push(o.style?.trim() || 'Photorealistic, a still from a film');
  lines.push(`No text, captions or watermarks${o.people.length ? `; the names ${o.people.map((p) => `"${p.name}"`).join(', ')} are never written anywhere` : ''}`);
  return lines.join('. ').replace(/\.\./g, '.');
}

const MOTION_WORDS: Record<string, string> = {
  Pan: 'The camera pans smoothly sideways from a fixed position',
  Tilt: 'The camera tilts smoothly from a fixed position',
  'Dolly in': 'The camera dollies slowly forward towards the subject',
  'Dolly out': 'The camera dollies slowly back away from the subject',
  Truck: 'The camera trucks sideways, tracking parallel to the subject',
  Pedestal: 'The camera rises smoothly straight up on a pedestal move',
  'Zoom in': 'The lens zooms slowly in on the subject; the camera stays in place',
  'Zoom out': 'The lens zooms slowly out from the subject; the camera stays in place',
  Handheld: 'Handheld camera with natural, subtle shake, following the subject',
  Arc: 'The camera arcs in a smooth half circle around the subject, keeping them centred in frame as the background shifts behind them (orbit shot, parallax)',
  Crane: 'The camera cranes up and over the scene in one smooth sweeping move',
};

/** Is this a camera movement a still can't show? */
export function isMoving(movement?: string): movement is string {
  return !!movement && movement !== 'Static';
}

/** The image-to-video prompt: the frame is the first frame; the camera does the move. */
export function clipPrompt(movement: string, o: { people?: string[]; style?: string } = {}): string {
  return [
    `${MOTION_WORDS[movement] ?? `Camera movement: ${movement.toLowerCase()}`}`,
    'One continuous cinematic shot that starts exactly on the given frame; the scene, light and people stay the same',
    o.people?.length ? `${o.people.join(' and ')} keep${o.people.length === 1 ? 's' : ''} the same face and look throughout` : 'Faces stay the same throughout',
    'Subtle natural motion in the scene, no cuts',
    o.style?.trim() || 'Photorealistic film footage',
  ].join('. ');
}

/** The model's ratio closest to the example's shape. */
export function nearestRatio(model: Pick<MediaModel, 'ratios' | 'defaults'>, width?: number, height?: number): Ratio {
  if (!width || !height) return model.defaults.ratio;
  const want = width / height;
  const value = (r: string) => {
    const [a, b] = r.split(':').map(Number);
    return a / b;
  };
  return [...model.ratios].sort((a, b) => Math.abs(Math.log(value(a) / want)) - Math.abs(Math.log(value(b) / want)))[0] ?? model.defaults.ratio;
}

function supersedeFrames(spId: number, shotId: string): void {
  for (const r of store.listMedia(spId, 'frame')) {
    if (r.target !== shotId || r.status !== 'pending') continue;
    if (r.job_id != null && getJob(r.job_id)?.status === 'queued') cancel(r.job_id);
    store.setStatus(r.id, 'superseded');
  }
}

function supersedeClips(spId: number, shotId: string): void {
  for (const r of store.listMedia(spId, 'clip')) {
    if (r.target !== shotId || r.status !== 'pending') continue;
    if (r.job_id != null && getJob(r.job_id)?.status === 'queued') cancel(r.job_id);
    store.setStatus(r.id, 'superseded', null);
  }
}

/**
 * Animate a ready frame with the camera movement it was made for (image-to-video).
 * Called when the frame is made as a copy, and when a drawn frame finishes.
 * Does nothing for a frame without a movement, or one that already has its clip.
 */
export function startClip(sp: Screenplay, frame: ScreenplayMedia): ScreenplayMedia | null {
  if (frame.role !== 'frame' || frame.status !== 'ready' || !frame.media_id) return null;
  const gen = parseMeta<{ generated?: GeneratedMeta }>(frame)?.generated;
  if (!gen || !isMoving(gen.motion)) return null;
  if (store.listMedia(sp.id, 'clip').some((r) => parseMeta<{ clip?: ClipMeta }>(r)?.clip?.frame === frame.id)) return null;
  const model = clipModel();
  if (!model) {
    const row = store.addMedia(sp.id, 'clip', frame.target, { status: 'failed', label: gen.motion });
    store.updateMedia(row.id, { meta: JSON.stringify({ clip: { frame: frame.id, movement: gen.motion } }), error: 'No image-to-video model (Wan 2.2) is available to animate the shot' });
    return store.getMedia(row.id) ?? row;
  }
  // ShotVL checks the move, plus every value the writer changed from the example.
  const expect: ShotSetup = { movement: gen.motion };
  for (const c of gen.changes) if (c.field !== 'movement' && gen.setup[c.field]) expect[c.field] = gen.setup[c.field];
  supersedeClips(sp.id, frame.target);
  const { jobId, prompt } = enqueueClip(sp, frame, gen, model, 1);
  const clip: ClipMeta = { frame: frame.id, movement: gen.motion, expect, attempt: 1, stage: 'rendering', checks: [] };
  const row = store.addMedia(sp.id, 'clip', frame.target, { prompt, job_id: jobId, label: gen.motion });
  store.updateMedia(row.id, { meta: JSON.stringify({ clip }) });
  return { ...row, meta: JSON.stringify({ clip }) };
}

/** The camera-path model once the GPU box has it (weights and node), else the best prompt-only one. */
function clipModel(): MediaModel | undefined {
  return CLIP_MODELS.map((id) => getMediaModel(id)).find(
    (m): m is MediaModel => !!m && m.kind === 'video' && (m.id === CAMERA_MODEL ? clipDeps.available(m.id) === true : clipDeps.available(m.id) !== false),
  );
}

export const clipDeps = { available: knownAvailable };

function enqueueClip(sp: Screenplay, frame: ScreenplayMedia, gen: GeneratedMeta, model: MediaModel, attempt: number, missed?: ClipMismatch[]): { jobId: number; prompt: string } {
  const shot = sp.doc.shots.find((s) => s.id === frame.target);
  const ex = shot ? exampleOf(sp, shot) : null;
  const exMeta = parseMeta<ExampleMeta>(ex) ?? {};
  const range = model.durations ?? { min: 2, max: 5, default: 5 };
  const seconds = Math.min(range.max, Math.max(range.min, Math.round(shot?.seconds ?? range.default)));
  let prompt = clipPrompt(gen.motion!, { people: gen.swaps.filter((s) => s.kind === 'character').map((s) => s.name), style: sp.doc.settings.style });
  if (missed?.length) {
    // Say plainly what the last render got wrong; a new seed does the rest.
    prompt = `${missed.map((m) => `${CHANGE_WORDS[m.field] ?? m.field}: it must be ${m.want.toLowerCase()}${m.got ? `, not ${m.got.toLowerCase()}` : ''}`).join('. ')}. ${prompt}`;
  }
  const jobId = enqueue(
    'video',
    {
      catalogId: model.id,
      prompt,
      negative: CLIP_NEGATIVE,
      ratio: nearestRatio(model, exMeta.width, exMeta.height),
      seed: Math.floor(Math.random() * 2_147_483_647) + attempt,
      duration: seconds,
      // The camera model keeps full steps: its 4-step LoRA weakens the motion.
      fast: model.id !== CAMERA_MODEL && !!model.hasFastMode,
      enhance: false,
      imageMediaId: frame.media_id!,
      ...(model.cameraControl ? { camera: { move: gen.motion! } } : {}),
    },
    { userId: sp.userId, heavy: true },
  );
  return { jobId, prompt };
}

/** What in ShotVL's read of a clip doesn't match the values it was made for. */
export function clipMismatches(expect: ShotSetup, read: ShotSetup): ClipMismatch[] {
  const same = (f: SetupField) => read[f] === expect[f] || (f === 'movement' && !!read[f] && (CLOSE_MOVES[expect[f]!] ?? []).includes(read[f]!));
  return (Object.keys(expect) as SetupField[])
    .filter((f) => expect[f] && !same(f))
    .map((f) => ({ field: f, want: expect[f]!, ...(read[f] ? { got: read[f] } : {}) }));
}

const checking = new Set<number>();

/**
 * A clip's render finished: ShotVL reads it before it's shown. It must show the
 * values it was made for; if not, it's rejected and rendered again, and after
 * CLIP_ATTEMPTS rejections the clip fails with what ShotVL saw.
 */
export function clipRendered(sp: Screenplay, row: ScreenplayMedia, mediaId: number): void {
  if (checking.has(row.id)) return;
  checking.add(row.id);
  const clip = parseMeta<{ clip?: ClipMeta }>(row)?.clip;
  store.updateMedia(row.id, { meta: JSON.stringify({ clip: { ...clip, stage: 'checking' } }) });
  void checkClip(sp, row.id, mediaId)
    .catch((e) => store.setStatus(row.id, 'failed', `ShotVL couldn’t check the clip: ${(e as Error).message}`))
    .finally(() => checking.delete(row.id));
}

async function checkClip(sp: Screenplay, rowId: number, mediaId: number): Promise<void> {
  const row = store.getMedia(rowId);
  const clip = parseMeta<{ clip?: ClipMeta }>(row)?.clip;
  const media = getMedia(mediaId);
  if (!row || !clip || !media) throw new Error('the clip is missing');
  const expect = clip.expect ?? { movement: clip.movement };
  const stills = await exampleDeps.videoStills(getMediaPath(media.filename), undefined, CLIP_STILLS);
  // Size, angle and the rest are read on the first frame (where the shot starts); the move across all of them.
  const read = await exampleDeps.analyze({ ...stills, key: 0 }, 'video');
  const wrong = clipMismatches(expect, read);
  const now = store.getMedia(rowId);
  if (!now || now.status !== 'pending') return; // superseded while ShotVL looked
  if (!wrong.length) {
    store.updateMedia(rowId, { status: 'ready', media_id: mediaId, error: null, meta: JSON.stringify({ clip: { ...clip, stage: undefined, read } }) });
    return;
  }
  const attempt = clip.attempt ?? 1;
  const checks = [...(clip.checks ?? []), { attempt, read, wrong }];
  const say = wrong.map((m) => `${SETUP_FIELDS[m.field].label.toLowerCase()} ${m.got ? `looked like ${m.got.toLowerCase()}` : 'wasn’t clear'}, not ${m.want.toLowerCase()}`).join('; ');
  const frame = store.getMedia(clip.frame);
  const gen = parseMeta<{ generated?: GeneratedMeta }>(frame)?.generated;
  const model = clipModel();
  if (attempt >= CLIP_ATTEMPTS || !frame || !gen || !model) {
    store.updateMedia(rowId, { meta: JSON.stringify({ clip: { ...clip, stage: undefined, checks } }) });
    store.setStatus(rowId, 'failed', `ShotVL rejected ${checks.length === 1 ? 'the clip' : `all ${checks.length} tries`}: ${say}.`);
    return;
  }
  const fresh = store.getScreenplay(sp.id) ?? sp;
  const next = enqueueClip(fresh, frame, gen, model, attempt + 1, wrong);
  store.updateMedia(rowId, {
    job_id: next.jobId,
    prompt: next.prompt,
    meta: JSON.stringify({ clip: { ...clip, attempt: attempt + 1, stage: 'rendering', checks } }),
  });
}

/** The shot's frame is the example as it is: a copy of its key still. */
function copyFrame(sp: Screenplay, shotId: string, exampleRowId: number, analysis: ShotSetup): ScreenplayMedia {
  const meta = parseMeta<ExampleMeta>(store.getMedia(exampleRowId)) ?? {};
  const key = meta.key ? getMedia(meta.key) : null;
  if (!key) throw new Error('The example has no still to use');
  const copy = saveMedia({ userId: sp.userId, type: 'image', bytes: fs.readFileSync(getMediaPath(key.filename)), mime: key.mime, originalFilename: 'shot-frame.jpg', prompt: 'Screenplay shot frame (example)' });
  supersedeFrames(sp.id, shotId);
  const generated: GeneratedMeta = { example: exampleRowId, setup: analysis, changes: [], swaps: [] };
  const row = store.addMedia(sp.id, 'frame', shotId, { status: 'ready', media_id: copy.id, label: 'Same as example' });
  store.updateMedia(row.id, { meta: JSON.stringify({ generated }) });
  return { ...row, meta: JSON.stringify({ generated }) };
}

/** A character's or prop's photos, best first: the chosen one, then the newest. */
function photosOf(spId: number, role: 'character' | 'prop', target: string, primaryId?: number): ScreenplayMedia[] {
  const rows = store.listMedia(spId, role).filter((r) => r.target === target && r.status === 'ready' && r.media_id).reverse();
  const primary = rows.find((r) => r.id === primaryId);
  return primary ? [primary, ...rows.filter((r) => r !== primary)] : rows;
}

/**
 * Make the shot's frame from its example and its current values: the example
 * itself when nothing differs from ShotVL's read and nothing is swapped, else
 * a new frame drawn with the example as image 1.
 */
export function generateFrame(sp: Screenplay, shotId: string): ScreenplayMedia {
  const shot = shotOf(sp, shotId);
  const ex = exampleOf(sp, shot);
  if (!ex) throw new Error('Add an example for this shot first');
  const meta = parseMeta<ExampleMeta>(ex) ?? {};
  if (ex.status !== 'ready' || !meta.analysis || !meta.key) throw new Error('ShotVL is still reading the example');
  const setup = shot.setup ?? meta.analysis;
  const changes = changesFrom(meta.analysis, setup);
  const swaps = activeSwaps(shot, sp.doc.characters, sp.doc.props ?? [], meta.detected);
  // A camera move is made by animating the frame once it's ready. A video example
  // left as it is already moves, so its copy isn't animated again.
  const motion = isMoving(setup.movement) && !(meta.kind === 'video' && !changes.length && !swaps.length) ? setup.movement : undefined;
  supersedeClips(sp.id, shotId);
  // Movement alone doesn't change the frame: it's the example, then animated.
  if (!swaps.length && changes.every((c) => c.field === 'movement')) {
    const row = copyFrame(sp, shotId, ex.id, meta.analysis);
    const generated: GeneratedMeta = { example: ex.id, setup, changes, swaps, ...(motion ? { motion } : {}) };
    store.updateMedia(row.id, { meta: JSON.stringify({ generated }) });
    const ready = { ...row, meta: JSON.stringify({ generated }) };
    startClip(store.getScreenplay(sp.id) ?? sp, ready);
    return ready;
  }
  const model = getMediaModel(EXAMPLE_MODEL);
  if (!model) throw new Error('FLUX.2 [dev] is needed to draw from an example, and it isn’t available');
  const refs: number[] = [meta.key];
  const max = model.maxRefs ?? 1;
  // Everyone swapped gets their main photo first, then the room left goes to
  // second photos of people (a likeness needs more than one look at a face).
  const photos = new Map<string, ScreenplayMedia[]>();
  for (const s of swaps) {
    const c = s.kind === 'character' ? sp.doc.characters.find((x) => x.id === s.id) : undefined;
    const p = s.kind === 'prop' ? (sp.doc.props ?? []).find((x) => x.id === s.id) : undefined;
    photos.set(`${s.kind}:${s.from}`, photosOf(sp.id, s.kind, s.id, c?.primaryRefId ?? p?.primaryRefId));
  }
  const given = new Map<string, number[]>();
  for (let round = 0; round < PHOTOS_PER_PERSON; round++) {
    for (const s of swaps) {
      if (round > 0 && s.kind !== 'character') continue;
      const photo = photos.get(`${s.kind}:${s.from}`)?.[round];
      if (!photo?.media_id || refs.length >= max) continue;
      refs.push(photo.media_id);
      given.set(`${s.kind}:${s.from}`, [...(given.get(`${s.kind}:${s.from}`) ?? []), refs.length]);
    }
  }
  const photoFor = (s: GeneratedMeta['swaps'][number]) => given.get(`${s.kind}:${s.from}`) ?? [];
  const likeness: Array<{ name: string; mediaIds: number[] }> = [];
  const people: PromptSwap[] = [];
  const objects: PromptSwap[] = [];
  for (const s of swaps) {
    if (s.kind === 'character') {
      const c = sp.doc.characters.find((x) => x.id === s.id)!;
      const look = [c.appearance?.trim() || [c.age, c.gender, c.species || c.kind].filter(Boolean).join(' '), c.wardrobe?.trim() ? `wearing ${c.wardrobe.trim()}` : ''].filter(Boolean).join(', ');
      const images = photoFor(s);
      people.push({ from: s.from, name: c.name, look: look || undefined, image: images[0], images });
      if (images.length) likeness.push({ name: c.name, mediaIds: images.map((n) => refs[n - 1]) });
    } else {
      const p = (sp.doc.props ?? []).find((x) => x.id === s.id)!;
      objects.push({ from: s.from, name: p.name, look: p.description?.trim() || undefined, image: photoFor(s)[0] });
    }
  }
  const prompt = examplePrompt({ changes, people, objects, style: sp.doc.settings.style });
  supersedeFrames(sp.id, shotId);
  const jobId = enqueue(
    'image',
    {
      catalogId: model.id,
      prompt,
      negative: NEGATIVE,
      ratio: nearestRatio(model, meta.width, meta.height),
      seed: Math.floor(Math.random() * 2_147_483_647),
      enhance: false,
      // A swapped-in person is checked against their photos and drawn again (up to 3 tries) until it's them.
      verifyAttempts: likeness.length ? 3 : 1,
      ...(likeness.length ? { likeness } : {}),
      refMediaIds: refs,
    },
    { userId: sp.userId, heavy: true },
  );
  const generated: GeneratedMeta = { example: ex.id, setup, changes, swaps, ...(motion ? { motion } : {}) };
  const row = store.addMedia(sp.id, 'frame', shotId, { prompt, job_id: jobId, label: 'Drawn from the example' });
  store.updateMedia(row.id, { meta: JSON.stringify({ generated }) });
  return { ...row, meta: JSON.stringify({ generated }) };
}

/** After a restart: examples that were mid-way are read again, or marked failed if their file never arrived. */
export function resumeExamples(): void {
  const rows = db.prepare("SELECT * FROM screenplay_media WHERE role = 'example' AND status = 'pending'").all() as ScreenplayMedia[];
  for (const row of rows) {
    const sp = store.getScreenplay(row.screenplay_id);
    if (!sp || !row.media_id) {
      store.setStatus(row.id, 'failed', 'The download was interrupted. Add the example again.');
      continue;
    }
    const meta = parseMeta<ExampleMeta>(row) ?? {};
    void read(sp, row.target, row.id, meta.kind === 'video' ? { in: meta.in, out: meta.out } : undefined).catch((e) =>
      store.setStatus(row.id, 'failed', `Couldn’t use that example: ${(e as Error).message}`),
    );
  }
}
