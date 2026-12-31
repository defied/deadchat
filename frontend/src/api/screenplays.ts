import type { SetupField, ShotSetup } from '../components/screenplay/cinema';
import client from './client';

export type ElementType =
  | 'scene'
  | 'action'
  | 'character'
  | 'parenthetical'
  | 'dialogue'
  | 'transition'
  | 'shot'
  | 'general'
  | 'centered';

export interface ScriptElement {
  id: string;
  type: ElementType;
  text: string;
  /** Locked scene number (scene headings only). */
  no?: string;
}

/**
 * A shot pinned to a script element: made from an example image or video,
 * read by ShotVL, and changed by the writer from there.
 */
export interface Shot {
  id: string;
  anchorId: string;
  /** The script text the writer highlighted for this shot. */
  excerpt?: string;
  /** Media row id of the shot's example (role 'example'). */
  example?: number;
  /** How the shot is made: starts as ShotVL's read of the example; the writer changes it. */
  setup?: ShotSetup;
  /** Put the film's own cast and props in place of who and what is in the example. */
  swap?: ShotSwap;
  /** Which image the shot uses, once the writer picks: the example as it is, or the generated frame. */
  pick?: 'example' | 'generated';
  seconds?: number;
  /** Music cue description (Sound tab). */
  music?: string;
}

export interface ShotSwap {
  on?: boolean;
  /** A person in the example (ShotVL's label) → character id. */
  people?: Record<string, string>;
  /** An object in the example → prop id. */
  objects?: Record<string, string>;
}

export type CharacterKind = 'human' | 'animal' | 'creature' | 'robot' | 'alien' | 'spirit' | 'other';

export interface Character {
  id: string;
  name: string;
  kind?: CharacterKind;
  species?: string;
  age?: string;
  gender?: string;
  role?: string;
  appearance?: string;
  wardrobe?: string;
  personality?: string;
  backstory?: string;
  voice?: string;
  notes?: string;
  primaryRefId?: number;
  /** Made automatically for a name that speaks in the script; cleared once edited. */
  placeholder?: boolean;
  /** Where the spoken voice comes from: a sample kept with the screenplay, or a Studio character's voice. */
  voiceRef?: { kind: 'upload'; mediaRowId: number } | { kind: 'studio'; characterId: number };
}

export interface ScreenplaySettings {
  imageModel?: string;
  ratio?: '16:9' | '21:9' | '4:3' | '1:1' | '9:16';
  style?: string;
  paused?: boolean;
}

export interface TitlePage {
  title?: string;
  credit?: string;
  author?: string;
  source?: string;
  contact?: string;
  draftDate?: string;
}

/** A prop with reference photos, so it looks the same in every frame it's put into. */
export interface Prop {
  id: string;
  name: string;
  /** Other words the script uses for it, comma-separated. */
  aliases?: string;
  description?: string;
  primaryRefId?: number;
}

/** What a scene needs, by department (standard breakdown categories). */
export const TAG_CATEGORIES = ['cast', 'extras', 'stunts', 'props', 'vehicles', 'animals', 'wardrobe', 'makeup', 'dressing', 'effects', 'vfx', 'sound', 'equipment', 'notes'] as const;
export type TagCategory = (typeof TAG_CATEGORIES)[number];

/** Something a scene needs. Cast and props found in the script need no tag; `off` takes one of those out of the scene. */
export interface SceneTag {
  id: string;
  /** The scene heading's element id. */
  scene: string;
  cat: TagCategory;
  name: string;
  off?: boolean;
}

/** What's written about a scene for the shoot; `id` is the scene heading's element id. */
export interface SceneInfo {
  id: string;
  synopsis?: string;
  /** Length in eighths of a page, when set by hand. */
  eighths?: number;
  /** Shooting time in minutes, when set by hand. */
  minutes?: number;
}

export interface ShootDay {
  id: string;
  /** YYYY-MM-DD, when pinned; other days follow on from the one before. */
  date?: string;
  note?: string;
}

/** Someone who can't work on some dates. */
export interface Away {
  id: string;
  /** Cast name, in capitals. */
  who: string;
  from: string;
  to: string;
}

/** Breakdown and shooting schedule. */
export interface Production {
  scenes?: SceneInfo[];
  tags?: SceneTag[];
  days?: ShootDay[];
  /** Scenes on the schedule, in shooting order; `id` is the scene heading's element id. */
  strips?: Array<{ id: string; day: string }>;
  away?: Away[];
  /** First shoot day, YYYY-MM-DD. */
  start?: string;
  /** Weekdays off (0 = Sunday). */
  daysOff?: number[];
  /** Most eighths of a page, and hours, in a day. */
  maxEighths?: number;
  maxHours?: number;
}

export interface ScreenplayDoc {
  elements: ScriptElement[];
  shots: Shot[];
  characters: Character[];
  props?: Prop[];
  /** The writer's own instructions for film agents, by agent id. */
  agentPrompts?: Record<string, string>;
  settings: ScreenplaySettings;
  titlePage?: TitlePage;
  /** Rip reel, director's vision and treatment: all written by the user. */
  pitch?: Pitch;
  production?: Production;
}

export interface Screenplay {
  id: number;
  userId: number;
  title: string;
  doc: ScreenplayDoc;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ScreenplaySummary {
  id: number;
  title: string;
  updatedAt: string;
  scenes: number;
  shots: number;
  characters: number;
  /** Your access: your own, or shared with you to view or edit. */
  role: Access;
  /** Who shared it with you (null for your own). */
  sharedBy: string | null;
  /** How many members it's shared with. */
  sharedWith: number;
}

export type Access = 'owner' | 'editor' | 'viewer';

export interface ScreenplayShare {
  userId: number;
  username: string;
  role: 'viewer' | 'editor';
  /** False when an admin hasn't given them the Screenplay section. */
  canOpen: boolean;
}

export interface Pitch {
  logline?: string;
  vision?: {
    statement?: string;
    tone?: string;
    look?: string;
    sound?: string;
    themes?: string;
    audience?: string;
    whyNow?: string;
    comps?: string[];
    /** Reference image rows (screenplay_media ids), in order. */
    moodboard?: number[];
  };
  treatment?: string;
  reel?: Reel;
}

export interface Reel {
  items: ReelItem[];
  soundtrack?: { kind: 'upload'; mediaRowId: number } | { kind: 'cue'; shotId: string };
  openCard?: boolean;
  endCard?: string;
}

export interface ReelItem {
  id: string;
  source: { kind: 'upload'; mediaRowId: number } | { kind: 'frame'; shotId: string };
  in?: number;
  out?: number;
  hold?: number;
  caption?: string;
}

export type MediaRole = 'frame' | 'music' | 'character' | 'reference' | 'reel' | 'sound' | 'prop' | 'example' | 'clip';

export interface ScreenplayMedia {
  id: number;
  screenplay_id: number;
  role: MediaRole;
  target: string;
  status: 'pending' | 'ready' | 'failed' | 'superseded';
  hash: string | null;
  prompt: string | null;
  caption: string | null;
  label: string | null;
  job_id: number | null;
  media_id: number | null;
  error: string | null;
  created_at: string;
  /** JSON for gathered sounds: see SoundMeta. */
  meta?: string | null;
}

export interface Detail {
  screenplay: Screenplay;
  /** Per shot: its music cue's description, and whether the cue waits for refresh. */
  music: Record<string, { prompt?: string; stale?: boolean }>;
  media: {
    /** keyed "frame:<shotId>" / "music:<shotId>" */
    latest: Record<string, ScreenplayMedia>;
    lastReady: Record<string, ScreenplayMedia>;
    other: ScreenplayMedia[];
  };
  /** Sent with the screenplay itself and sharing changes; kept across other updates. */
  access?: Access;
  owner?: string;
  shares?: ScreenplayShare[];
}

export async function listScreenplays(): Promise<ScreenplaySummary[]> {
  const { data } = await client.get<{ screenplays: ScreenplaySummary[] }>('/api/screenplays');
  return data.screenplays;
}

export async function createScreenplay(title: string, doc?: ScreenplayDoc): Promise<Screenplay> {
  const { data } = await client.post<{ screenplay: Screenplay }>('/api/screenplays', { title, doc });
  return data.screenplay;
}

export async function getScreenplay(id: number): Promise<Detail> {
  const { data } = await client.get<Detail>(`/api/screenplays/${id}`);
  return data;
}

export async function saveScreenplay(
  id: number,
  version: number,
  patch: { title?: string; doc?: ScreenplayDoc },
): Promise<{ version: number; updatedAt: string }> {
  const { data } = await client.put<{ version: number; updatedAt: string }>(`/api/screenplays/${id}`, { version, ...patch });
  return data;
}

export async function deleteScreenplay(id: number): Promise<void> {
  await client.delete(`/api/screenplays/${id}`);
}

export async function listMembers(): Promise<Array<{ id: number; username: string }>> {
  const { data } = await client.get<{ members: Array<{ id: number; username: string }> }>('/api/screenplays/members');
  return data.members;
}

export async function shareScreenplay(id: number, userId: number, role: 'viewer' | 'editor'): Promise<Detail> {
  const { data } = await client.put<Detail>(`/api/screenplays/${id}/shares/${userId}`, { role });
  return data;
}

/** Stop sharing with someone, or leave a screenplay shared with you (your own id). */
export async function unshareScreenplay(id: number, userId: number): Promise<Detail | { left: true }> {
  const { data } = await client.delete<Detail | { left: true }>(`/api/screenplays/${id}/shares/${userId}`);
  return data;
}

export async function renderNow(id: number): Promise<Detail> {
  const { data } = await client.post<Detail>(`/api/screenplays/${id}/render-now`);
  return data;
}

export async function characterRefs(id: number, characterId: string, views: string[]): Promise<Detail> {
  const { data } = await client.post<Detail>(`/api/screenplays/${id}/characters/${characterId}/refs`, { views });
  return data;
}

/** Four different looks for a character, rendered as headshots (character media labelled 'casting'). */
export async function castCharacter(id: number, characterId: string): Promise<Detail> {
  const { data } = await client.post<Detail>(`/api/screenplays/${id}/characters/${characterId}/casting`, {});
  return data;
}

export function castingLook(m: ScreenplayMedia): string | null {
  try {
    const v = m.meta ? (JSON.parse(m.meta) as { look?: unknown }).look : null;
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

export async function refineCharacter(id: number, characterId: string, notes: string): Promise<string> {
  const { data } = await client.post<{ appearance: string }>(`/api/screenplays/${id}/characters/${characterId}/refine`, { notes });
  return data.appearance;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export async function uploadReference(id: number, file: File, target: string): Promise<Detail> {
  const data64 = await fileToBase64(file);
  const { data } = await client.post<Detail>(`/api/screenplays/${id}/references`, {
    data: data64,
    mime: file.type,
    filename: file.name,
    target,
  });
  return data;
}

export async function updateMedia(id: number, mediaRowId: number, patch: { target?: string; caption?: string }): Promise<Detail> {
  const { data } = await client.patch<Detail>(`/api/screenplays/${id}/media/${mediaRowId}`, patch);
  return data;
}

/** Upload a rip-reel clip, still or soundtrack. `added` is the new row's id. */
export async function uploadReelFile(id: number, file: File, onProgress?: (f: number) => void): Promise<Detail & { added: number }> {
  const form = new FormData();
  form.append('file', file, file.name);
  const { data } = await client.post<Detail & { added: number }>(`/api/screenplays/${id}/reel`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 0,
    onUploadProgress: (e) => e.total && onProgress?.(e.loaded / e.total),
  });
  return data;
}

export async function deleteMediaRow(id: number, mediaRowId: number): Promise<Detail> {
  const { data } = await client.delete<Detail>(`/api/screenplays/${id}/media/${mediaRowId}`);
  return data;
}

// ── sounds gathered from free libraries ──

export interface SoundLicense {
  code: 'cc0' | 'pdm' | 'by' | 'by-sa' | 'by-nc' | 'by-nc-sa' | 'by-nd' | 'by-nc-nd' | 'unknown';
  name: string;
  url: string | null;
  commercial: boolean;
  derivatives: boolean;
  attribution: boolean;
}

export interface SoundCandidate {
  key: string;
  source: 'archive' | 'openverse';
  sourceName: string;
  title: string;
  creator: string | null;
  license: SoundLicense;
  landingUrl: string;
  audioUrl: string;
  durationS: number | null;
  tags: string[];
  category: string | null;
}

export interface SoundWant {
  id: string;
  want: string;
  kind: 'ambience' | 'effect' | 'foley' | 'music';
  queries: string[];
  candidates: SoundCandidate[];
  errors: string[];
}

export interface SoundHunt {
  id: number;
  scope: string;
  request: string;
  options: { allowNonCommercial?: boolean };
  status: 'queued' | 'planning' | 'searching' | 'done' | 'failed';
  progress: string;
  wants: SoundWant[];
  error: string | null;
  created_at: string;
}

export interface SoundMeta {
  key: string;
  want: string;
  kind: SoundWant['kind'];
  sourceName: string;
  creator: string | null;
  landingUrl: string;
  durationS: number | null;
  license: SoundLicense;
  volume?: number;
}

export function soundMeta(m: ScreenplayMedia): SoundMeta | null {
  try {
    return m.meta ? (JSON.parse(m.meta) as SoundMeta) : null;
  } catch {
    return null;
  }
}

/** "“Rain” by Ann (Freesound), CC BY 4.0". */
export function soundCredit(title: string, m: Pick<SoundMeta, 'creator' | 'sourceName' | 'license'>): string {
  return `“${title}”${m.creator ? ` by ${m.creator}` : ''} (${m.sourceName}), ${m.license.name}`;
}

export async function startSoundHunt(id: number, body: { scope: string; request: string; allowNonCommercial: boolean }): Promise<SoundHunt> {
  const { data } = await client.post<{ hunt: SoundHunt }>(`/api/screenplays/${id}/sounds/hunts`, body);
  return data.hunt;
}

export async function listSoundHunts(id: number): Promise<SoundHunt[]> {
  const { data } = await client.get<{ hunts: SoundHunt[] }>(`/api/screenplays/${id}/sounds/hunts`);
  return data.hunts;
}

export async function getSoundHunt(id: number, huntId: number): Promise<SoundHunt> {
  const { data } = await client.get<{ hunt: SoundHunt }>(`/api/screenplays/${id}/sounds/hunts/${huntId}`);
  return data.hunt;
}

export async function keepSound(id: number, huntId: number, key: string, target: string): Promise<Detail & { added: number }> {
  const { data } = await client.post<Detail & { added: number }>(`/api/screenplays/${id}/sounds`, { huntId, key, target }, { timeout: 180_000 });
  return data;
}

export async function updateSound(id: number, rowId: number, patch: { target?: string; volume?: number }): Promise<Detail> {
  const { data } = await client.patch<Detail>(`/api/screenplays/${id}/media/${rowId}`, patch);
  return data;
}

// ── voices ──

export async function listStudioVoices(): Promise<Array<{ id: number; name: string; sampleMediaId: number }>> {
  const { data } = await client.get<{ characters: Array<{ id: number; name: string; sampleMediaId: number }> }>('/api/screenplays/voices/studio');
  return data.characters;
}

export async function uploadVoiceSample(id: number, characterId: string, file: Blob, name: string): Promise<Detail & { added: number }> {
  const form = new FormData();
  form.append('file', file, name);
  const { data } = await client.post<Detail & { added: number }>(`/api/screenplays/${id}/characters/${encodeURIComponent(characterId)}/voice`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 0,
  });
  return data;
}

export interface LinesResult {
  queued: number;
  current: number;
  skipped: Array<{ cue: string; reason: string }>;
}

export async function speakLines(id: number, shotIds?: string[]): Promise<Detail & { lines: LinesResult }> {
  const { data } = await client.post<Detail & { lines: LinesResult }>(`/api/screenplays/${id}/lines`, { shotIds });
  return data;
}

/** Rows that are voice samples or spoken lines rather than gathered sounds. */
export const isVoiceRow = (m: ScreenplayMedia) => m.target.startsWith('voice:') || m.target.startsWith('line:');

// ── prop finder ──────────────────────────────────────────────────────────────

export interface FoundLicense {
  code: string;
  name: string;
  url: string | null;
  commercial: boolean;
  derivatives: boolean;
  attribution: boolean;
}

export interface ImageCandidate {
  key: string;
  source: 'openverse' | 'pexels' | 'unsplash';
  sourceName: string;
  title: string;
  creator: string | null;
  license: FoundLicense;
  landingUrl: string;
  imageUrl: string;
  thumbUrl: string;
  width: number | null;
  height: number | null;
  query: string;
  /** The vision model's look at the photo: 0–10, what it shows, what's missing. */
  check?: { score: number; sees: string; missing: string };
}

export interface ShotFind {
  id: number;
  shot_id: string;
  status: 'queued' | 'planning' | 'searching' | 'done' | 'failed';
  progress: string;
  plan: { look: string; queries: string[]; why?: string[]; notes: string[]; own?: boolean; unchecked?: boolean; turnedDown?: ImageCandidate[]; peopleOptional?: boolean; checklist?: string[] };
  candidates: ImageCandidate[];
  error: string | null;
}

export async function getFind(id: number, findId: number): Promise<ShotFind> {
  const { data } = await client.get<{ find: ShotFind }>(`/api/screenplays/${id}/finds/${findId}`);
  return data.find;
}

export async function findMore(id: number, findId: number): Promise<ShotFind> {
  const { data } = await client.post<{ find: ShotFind }>(`/api/screenplays/${id}/finds/${findId}/more`, {});
  return data.find;
}

export async function keepFound(id: number, findId: number, key: string): Promise<Detail & { added: number }> {
  const { data } = await client.post<Detail & { added: number }>(`/api/screenplays/${id}/finds/${findId}/keep`, { key });
  return data;
}

/** Source details of a photo kept from the prop finder. */
export interface FoundMeta {
  key: string;
  sourceName: string;
  title: string;
  creator: string | null;
  landingUrl: string;
  license: FoundLicense;
}

export function foundMeta(m: ScreenplayMedia | undefined | null): FoundMeta | null {
  if (!m?.meta) return null;
  try {
    return (JSON.parse(m.meta) as { found?: FoundMeta }).found ?? null;
  } catch {
    return null;
  }
}

// ── props ────────────────────────────────────────────────────────────────────

export async function uploadPropImage(id: number, propId: string, file: File): Promise<Detail> {
  const data64 = await fileToBase64(file);
  const { data } = await client.post<Detail>(`/api/screenplays/${id}/props/${propId}/images`, { data: data64, mime: file.type, filename: file.name });
  return data;
}

export async function drawProp(id: number, propId: string): Promise<Detail> {
  const { data } = await client.post<Detail>(`/api/screenplays/${id}/props/${propId}/draw`, {});
  return data;
}

export async function startPropFind(id: number, propId: string, queries?: string[]): Promise<ShotFind> {
  const { data } = await client.post<{ find: ShotFind }>(`/api/screenplays/${id}/props/${propId}/finds`, queries ? { queries } : {});
  return data.find;
}

export async function latestPropFind(id: number, propId: string): Promise<ShotFind | null> {
  const { data } = await client.get<{ find: ShotFind | null }>(`/api/screenplays/${id}/props/${propId}/finds/latest`);
  return data.find;
}

// ── shot examples ────────────────────────────────────────────────────────────

export interface Detected {
  people: string[];
  objects: string[];
}

/** What a shot example row keeps in its meta. */
export interface ExampleMeta {
  kind?: 'image' | 'video';
  source?: string;
  stage?: 'downloading' | 'reading' | 'done';
  stills?: number[];
  key?: number;
  width?: number;
  height?: number;
  duration?: number;
  in?: number;
  out?: number;
  /** ShotVL's read of the example. */
  analysis?: ShotSetup;
  detected?: Detected;
}

/** What a frame made from an example keeps in its meta. */
export interface GeneratedMeta {
  example: number;
  setup: ShotSetup;
  changes: Array<{ field: SetupField; from?: string; to: string }>;
  swaps: Array<{ from: string; kind: 'character' | 'prop'; id: string; name: string }>;
  /** The camera move the frame is animated with (a 'clip' row). */
  motion?: string;
}

/** A shot's clip: its frame animated with the camera move. */
export interface ClipMeta {
  frame: number;
  movement: string;
  /** What ShotVL must see in the clip. */
  expect?: ShotSetup;
  attempt?: number;
  stage?: 'rendering' | 'checking';
  /** ShotVL's rejections of earlier renders. */
  checks?: Array<{ attempt: number; read: ShotSetup; wrong: Array<{ field: SetupField; want: string; got?: string }> }>;
}
export const clipMeta = (m: ScreenplayMedia | undefined | null) => parseMeta<{ clip?: ClipMeta }>(m)?.clip ?? null;

function parseMeta<T>(m: ScreenplayMedia | undefined | null): T | null {
  if (!m?.meta) return null;
  try {
    return JSON.parse(m.meta) as T;
  } catch {
    return null;
  }
}

export const exampleMeta = (m: ScreenplayMedia | undefined | null) => parseMeta<ExampleMeta>(m);
export const generatedMeta = (m: ScreenplayMedia | undefined | null) => parseMeta<{ generated?: GeneratedMeta }>(m)?.generated ?? null;

/** Give a shot an example from a file (image or video). `added` is the example row's id. */
export async function uploadExample(id: number, shotId: string, file: File, onProgress?: (f: number) => void): Promise<Detail & { added: number }> {
  const form = new FormData();
  form.append('file', file, file.name);
  const { data } = await client.post<Detail & { added: number }>(`/api/screenplays/${id}/shots/${encodeURIComponent(shotId)}/example`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 0,
    onUploadProgress: (e) => e.total && onProgress?.(e.loaded / e.total),
  });
  return data;
}

/** Give a shot an example from a web link (an image, a video, or a page with one). */
export async function linkExample(id: number, shotId: string, url: string): Promise<Detail & { added: number }> {
  const { data } = await client.post<Detail & { added: number }>(`/api/screenplays/${id}/shots/${encodeURIComponent(shotId)}/example`, { url });
  return data;
}

/** Use another part of a video example (seconds). */
export async function trimExample(id: number, shotId: string, rowId: number, range: { in: number; out: number }): Promise<Detail> {
  const { data } = await client.post<Detail>(`/api/screenplays/${id}/shots/${encodeURIComponent(shotId)}/example/${rowId}/trim`, range);
  return data;
}

/** Make the shot's frame from its example and current values. */
export async function generateShot(id: number, shotId: string): Promise<Detail & { added: number }> {
  const { data } = await client.post<Detail & { added: number }>(`/api/screenplays/${id}/shots/${encodeURIComponent(shotId)}/generate`);
  return data;
}

// ── film agents ──────────────────────────────────────────────────────────────

export interface FilmAgent {
  id: string;
  name: string;
  role: string;
  model: 'screenplay' | 'vision' | 'cinema';
  instructions: string;
  format: string;
}

export async function listFilmAgents(): Promise<FilmAgent[]> {
  const { data } = await client.get<{ agents: FilmAgent[] }>('/api/screenplays/agents');
  return data.agents;
}

// ── Comments on highlighted text ─────────────────────────────────────────

export interface ScreenplayComment {
  id: number;
  parentId: number | null;
  userId: number | null;
  username: string;
  tab: string;
  /** The text box: "el:<elementId>" in the script, "char:<id>:backstory", "pitch:logline"… */
  field: string;
  label: string;
  quote: string;
  start: number | null;
  end: number | null;
  body: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  createdAt: string;
  editedAt: string | null;
}

export async function listComments(id: number): Promise<ScreenplayComment[]> {
  const { data } = await client.get<{ comments: ScreenplayComment[] }>(`/api/screenplays/${id}/comments`);
  return data.comments;
}

export async function addComment(
  id: number,
  c: { parentId?: number; tab?: string; field?: string; label?: string; quote?: string; start?: number; end?: number; body: string },
): Promise<ScreenplayComment[]> {
  const { data } = await client.post<{ comments: ScreenplayComment[] }>(`/api/screenplays/${id}/comments`, c);
  return data.comments;
}

export async function updateComment(id: number, commentId: number, patch: { body?: string; resolved?: boolean }): Promise<ScreenplayComment[]> {
  const { data } = await client.patch<{ comments: ScreenplayComment[] }>(`/api/screenplays/${id}/comments/${commentId}`, patch);
  return data.comments;
}

export async function deleteComment(id: number, commentId: number): Promise<ScreenplayComment[]> {
  const { data } = await client.delete<{ comments: ScreenplayComment[] }>(`/api/screenplays/${id}/comments/${commentId}`);
  return data.comments;
}

// ── Script review: an LLM's notes on errors and inconsistencies ──────────

export type ReviewKind = 'continuity' | 'timeline' | 'character' | 'prop' | 'logic' | 'typo' | 'format' | 'other';

export interface ReviewNote {
  id: number;
  reviewId: number | null;
  /** The script element it's pinned to (its text box is "el:<elementId>"). */
  elementId: string;
  quote: string;
  start: number | null;
  /** Other script elements it's about. */
  related: string[];
  kind: ReviewKind;
  severity: 'high' | 'medium' | 'low';
  problem: string;
  suggestion: string;
  /** The exact text the reviewer proposes in place of the quote ('' removes it); null when it proposes no edit. */
  replacement: string | null;
  /** Where the edit goes when it isn't the note's own words (another line, or other words in it). */
  fixElementId: string | null;
  fixQuote: string | null;
  fixStart: number | null;
  /** Accepted: the writer has seen it and isn't worried; the reviewer won't raise it again. */
  status: 'open' | 'accepted';
  acceptedBy: string | null;
  acceptedAt: string | null;
  createdAt: string;
}

export interface ScriptReview {
  id: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  progress: string;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ReviewState {
  review: ScriptReview | null;
  notes: ReviewNote[];
}

export async function getReview(id: number): Promise<ReviewState> {
  const { data } = await client.get<ReviewState>(`/api/screenplays/${id}/review`);
  return data;
}

export async function startReview(id: number): Promise<ReviewState> {
  const { data } = await client.post<ReviewState>(`/api/screenplays/${id}/review`);
  return data;
}

export async function acceptReviewNote(id: number, noteId: number, accepted: boolean): Promise<ReviewState> {
  const { data } = await client.patch<ReviewState>(`/api/screenplays/${id}/review/notes/${noteId}`, { accepted });
  return data;
}

/** The note's change was applied to the script: the note is done. */
export async function markReviewNoteApplied(id: number, noteId: number): Promise<ReviewState> {
  const { data } = await client.post<ReviewState>(`/api/screenplays/${id}/review/notes/${noteId}/applied`);
  return data;
}

// ── breakdown ────────────────────────────────────────────────────────────────

export interface TagSuggestion {
  id: number;
  sceneId: string;
  cat: TagCategory;
  name: string;
  /** The script words it was found in. */
  quote: string;
}

export interface BreakdownState {
  run: { id: number; status: 'queued' | 'running' | 'done' | 'failed'; progress: string; error: string | null } | null;
  /** Scenes the model has read: its one-line summary, and whether the scene changed since. */
  scenes: Array<{ sceneId: string; summary: string; stale: boolean }>;
  suggestions: TagSuggestion[];
}

export async function getBreakdown(id: number): Promise<BreakdownState> {
  const { data } = await client.get<BreakdownState>(`/api/screenplays/${id}/breakdown`);
  return data;
}

/** Read new and changed scenes; `all` reads every scene again. */
export async function startBreakdown(id: number, all = false): Promise<BreakdownState> {
  const { data } = await client.post<BreakdownState>(`/api/screenplays/${id}/breakdown`, { all });
  return data;
}

export async function answerSuggestions(id: number, ids: number[], accepted: boolean): Promise<BreakdownState> {
  const { data } = await client.patch<BreakdownState>(`/api/screenplays/${id}/breakdown/suggestions`, { ids, accepted });
  return data;
}

// ── the assistant: filmmaking advice with its sources, and improvement ideas ─

/** A quote with its source, or (no quote) a link to a professional on the subject. */
export interface AssistantPoint {
  advice: string;
  /** The source's own words, copied from the page. */
  quote: string;
  source: { url: string; title: string; who: string; publisher: string; readAt: string; web?: boolean };
}

export interface AssistantMessage {
  id: number;
  role: 'user' | 'assistant';
  /** advice: `body` is the model's own answer, `points` what backs it up. math: `body` was worked out by DeadChat, not the model. none: no answer. media: asked for media, which it never makes. idea: sounds like an idea for DeadChat. */
  kind: 'advice' | 'math' | 'none' | 'media' | 'idea' | 'other';
  body: string;
  points: AssistantPoint[];
  status: 'queued' | 'running' | 'done' | 'failed';
  progress: string;
  createdAt: string;
}

export interface AssistantState {
  messages: AssistantMessage[];
  /** What it would like to ask about the screenplay section now, if it's time. */
  ask: string | null;
  /** Things to buy that fit the latest question; null until one is asked. */
  shelf: Shelf | null;
}

export interface ShelfItem {
  id: string;
  kind: 'book' | 'audiobook' | 'course';
  store: 'bookshop' | 'librofm' | 'masterclass' | 'udemy';
  title: string;
  by: string;
  about: string;
  url: string;
  /** Buying through this link pays DeadChat a commission. */
  paid: boolean;
  rating: { value: number; count: number; from: string; asOf: string } | null;
}

export interface Shelf {
  /** False when nothing fits the question, so these are general picks. */
  matched: boolean;
  items: ShelfItem[];
}

export interface ShelfSettings {
  bookshopId: string;
  awinId: string;
  masterclassLink: string;
  udemyLink: string;
}

export async function getShelfSettings(): Promise<ShelfSettings> {
  const { data } = await client.get<{ settings: ShelfSettings }>('/api/screenplays/shelf-settings');
  return data.settings;
}

export async function updateShelfSettings(patch: Partial<ShelfSettings>): Promise<ShelfSettings> {
  const { data } = await client.put<{ settings: ShelfSettings }>('/api/screenplays/shelf-settings', patch);
  return data.settings;
}

export async function getAssistant(id: number, tab: string): Promise<AssistantState> {
  const { data } = await client.get<AssistantState>(`/api/screenplays/${id}/assistant`, { params: { tab } });
  return data;
}

export async function askAssistant(id: number, tab: string, text: string): Promise<AssistantState> {
  const { data } = await client.post<AssistantState>(`/api/screenplays/${id}/assistant`, { text }, { params: { tab } });
  return data;
}

export async function clearAssistant(id: number, tab: string): Promise<AssistantState> {
  const { data } = await client.delete<AssistantState>(`/api/screenplays/${id}/assistant`, { params: { tab } });
  return data;
}

export async function sendScreenplayIdea(id: number, idea: { body: string; question?: string; tab: string }): Promise<AssistantState> {
  const { data } = await client.post<AssistantState>(`/api/screenplays/${id}/assistant/feedback`, idea, { params: { tab: idea.tab } });
  return data;
}

export async function assistantNotNow(id: number, tab: string): Promise<AssistantState> {
  const { data } = await client.post<AssistantState>(`/api/screenplays/${id}/assistant/not-now`, undefined, { params: { tab } });
  return data;
}

export type IdeaStatus = 'new' | 'planned' | 'done' | 'declined';

export interface ScreenplayIdea {
  id: number;
  username: string | null;
  screenplayTitle: string | null;
  tab: string;
  question: string;
  body: string;
  status: IdeaStatus;
  note: string;
  createdAt: string;
}

/** Admins only. */
export async function listScreenplayIdeas(status?: IdeaStatus): Promise<{ feedback: ScreenplayIdea[]; markdown: string }> {
  const { data } = await client.get<{ feedback: ScreenplayIdea[]; markdown: string }>('/api/screenplays/feedback', { params: { status } });
  return data;
}

export async function updateScreenplayIdea(id: number, patch: { status?: IdeaStatus; note?: string }): Promise<void> {
  await client.patch(`/api/screenplays/feedback/${id}`, patch);
}
