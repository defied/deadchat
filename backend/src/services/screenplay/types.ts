import type { SetupField, ShotSetup } from './cinema';
// Screenplay documents. Everything in a `ScreenplayDoc` is written by the user;
// DeadChat only reads it to render example shots and music cues.

/** The industry-standard screenplay elements (Final Draft / Fountain). */
export type ElementType =
  | 'scene' // Scene heading (slugline): INT. KITCHEN - NIGHT
  | 'action'
  | 'character'
  | 'parenthetical'
  | 'dialogue'
  | 'transition' // CUT TO:
  | 'shot' // A shot line inside the script: CLOSE ON THE KNIFE
  | 'general'
  | 'centered'; // THE END, titles

export const ELEMENT_TYPES: ElementType[] = [
  'scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot', 'general', 'centered',
];

export interface ScriptElement {
  id: string;
  type: ElementType;
  text: string;
  /** Locked scene number (scene headings only). */
  no?: string;
}

/**
 * A shot pinned to a script element (its "anchor"): made from an example image
 * or video, read by ShotVL, and changed by the writer from there.
 */
export interface Shot {
  id: string;
  anchorId: string;
  /** The script text the writer highlighted for this shot (within its anchor line). */
  excerpt?: string;
  /** screenplay_media id of the shot's example (role 'example'). */
  example?: number;
  /** How the shot is made: starts as ShotVL's read of the example; the writer changes it. */
  setup?: ShotSetup;
  /** Put the film's own cast and props in place of who and what is in the example. */
  swap?: ShotSwap;
  /** Which image the shot uses, once the writer picks: the example as it is, or the generated frame. */
  pick?: 'example' | 'generated';
  /** Duration in seconds. */
  seconds?: number;
  /** Music cue for this shot ("sparse piano, melancholy, slow"): the Sound tab's. */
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
  /** Visual description used in every shot the character appears in. */
  appearance?: string;
  wardrobe?: string;
  personality?: string;
  backstory?: string;
  voice?: string;
  /** Where the spoken voice comes from: a sample kept with the screenplay, or a Studio character's voice. */
  voiceRef?: { kind: 'upload'; mediaRowId: number } | { kind: 'studio'; characterId: number };
  notes?: string;
  /** screenplay_media id of the chosen reference photo. */
  primaryRefId?: number;
  /** Made automatically for a name that speaks in the script; cleared once edited. */
  placeholder?: boolean;
}

export interface ScreenplaySettings {
  imageModel?: string;
  ratio?: '16:9' | '21:9' | '4:3' | '1:1' | '9:16';
  /** Visual style for every frame: "35mm film, muted teal and orange grade". */
  style?: string;
  /** Pause rendering (the writer keeps working; nothing is queued). */
  paused?: boolean;
}

export interface MentorQuestion {
  /** The shot-list field it would set, when it maps to one. */
  field?: SetupField;
  question: string;
  options: string[];
}

export interface MentorState {
  messages: Array<{ from: 'mentor' | 'writer'; text: string }>;
  /** Values the mentor suggests, with a reason each. The writer accepts them; they're never applied on their own. */
  suggestions?: Array<{ field: SetupField; value: string; why: string }>;
  questions?: MentorQuestion[];
  /** The mentor thinks the shot is set up well enough to find or generate images. */
  ready?: boolean;
}

/** A prop with reference photos, so it looks the same in every frame it's put into. */
export interface Prop {
  id: string;
  name: string;
  /** Other words the script uses for it ("the blade", "her phone"), comma-separated. */
  aliases?: string;
  /** What it looks like: used when the AI puts it into a frame. */
  description?: string;
  /** screenplay_media id of the main reference photo. */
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
  /** The writer's own instructions for film agents, by agent id (Film agents tab). */
  agentPrompts?: Record<string, string>;
  settings: ScreenplaySettings;
  /** Title page fields. */
  titlePage?: { title?: string; credit?: string; author?: string; source?: string; contact?: string; draftDate?: string };
  /** The pitch: rip reel, director's vision and treatment. All written by the user. */
  pitch?: Pitch;
  production?: Production;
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
    /** "X meets Y" and other comparable titles. */
    comps?: string[];
    /** Reference images (screenplay_media ids) for the mood board. */
    moodboard?: number[];
  };
  treatment?: string;
  reel?: Reel;
}

export interface Reel {
  items: ReelItem[];
  /** Soundtrack: an uploaded audio file (screenplay_media id) or a shot's music cue. */
  soundtrack?: { kind: 'upload'; mediaRowId: number } | { kind: 'cue'; shotId: string };
  /** Opening title card (defaults to the title and logline). */
  openCard?: boolean;
  endCard?: string;
}

export interface ReelItem {
  id: string;
  /** An uploaded clip or still (screenplay_media id), or a storyboard frame. */
  source: { kind: 'upload'; mediaRowId: number } | { kind: 'frame'; shotId: string };
  /** Video trim, seconds. */
  in?: number;
  out?: number;
  /** How long a still stays on screen, seconds. */
  hold?: number;
  /** Text over the shot. */
  caption?: string;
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

export type MediaRole = 'frame' | 'music' | 'character' | 'reference' | 'reel' | 'sound' | 'prop' | 'example' | 'clip';
export type MediaStatus = 'pending' | 'ready' | 'failed' | 'superseded';

export interface ScreenplayMedia {
  id: number;
  screenplay_id: number;
  role: MediaRole;
  target: string;
  status: MediaStatus;
  hash: string | null;
  /** Hash of the shot's script block when this frame was queued. */
  block_hash?: string | null;
  prompt: string | null;
  caption: string | null;
  label: string | null;
  job_id: number | null;
  media_id: number | null;
  error: string | null;
  created_at: string;
  /** JSON: source, creator, licence and credit for gathered sounds; volume. */
  meta?: string | null;
}

export function emptyDoc(): ScreenplayDoc {
  return {
    elements: [{ id: 'e1', type: 'scene', text: '' }],
    shots: [],
    characters: [],
    settings: { ratio: '21:9' },
  };
}
