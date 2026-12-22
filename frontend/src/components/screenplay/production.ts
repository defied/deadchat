// The shoot, worked out from the script: every scene with its set, time of
// day, length, cast and what it needs; the shooting days; each cast member's
// work days; and what clashes. Pure functions. Only what people add (tags,
// synopses, days, the order of scenes) is stored; the rest is read from the
// script each time, so the schedule follows every edit.

import type { Away, Character, Production, SceneInfo, SceneTag, ScreenplayDoc, ShootDay, Shot, TagCategory } from '../../api/screenplays';
import { LINES_PER_PAGE, answersTo, cueName, lineCounts, mentionsWord, newId, propNames, sceneNumbers } from './format.ts';

export const CATEGORY_LABEL: Record<TagCategory, string> = {
  cast: 'Cast',
  extras: 'Extras',
  stunts: 'Stunts',
  props: 'Props',
  vehicles: 'Vehicles',
  animals: 'Animals',
  wardrobe: 'Wardrobe',
  makeup: 'Makeup and hair',
  dressing: 'Set dressing',
  effects: 'Special effects',
  vfx: 'Visual effects',
  sound: 'Sound and music',
  equipment: 'Special equipment',
  notes: 'Notes',
};
export const CATEGORIES = Object.keys(CATEGORY_LABEL) as TagCategory[];

export type DayPart = 'day' | 'night' | 'twilight';

export interface SceneItem {
  cat: TagCategory;
  name: string;
  /** The tag it came from; none when the script itself says so. */
  tagId?: string;
}

export interface SceneRow {
  id: string;
  no: string;
  heading: string;
  /** INT, EXT or INT/EXT. */
  place: 'INT' | 'EXT' | 'INT/EXT' | '';
  /** "JANE'S HOUSE - KITCHEN" */
  set: string;
  /** "JANE'S HOUSE": what scenes are grouped by. */
  location: string;
  time: string;
  part: DayPart;
  eighths: number;
  minutes: number;
  /** Where the minutes come from. */
  timed: 'you' | 'shots' | 'pages';
  synopsis: string;
  items: SceneItem[];
  /** Cast names in capitals. */
  cast: string[];
  shots: Shot[];
  lines: ScreenplayDoc['elements'];
}

const TIME_WORDS = /\b(DAY|NIGHT|MORNING|AFTERNOON|EVENING|NOON|MIDNIGHT|DAWN|DUSK|SUNRISE|SUNSET|TWILIGHT|MAGIC HOUR|CONTINUOUS|LATER|SAME|MOMENTS?)\b/;

/** Read a scene heading. `before` is the previous scene's part of day, for CONTINUOUS and LATER. */
export function readHeading(text: string, before: DayPart = 'day'): Pick<SceneRow, 'place' | 'set' | 'location' | 'time' | 'part'> {
  let rest = text.trim().toUpperCase();
  const m = /^(INT\.?\s*\/\s*EXT|EXT\.?\s*\/\s*INT|I\s*\/\s*E|INT|EXT|EST)[.\s]+/.exec(rest);
  let place: SceneRow['place'] = '';
  if (m) {
    place = /\//.test(m[1]) ? 'INT/EXT' : m[1] === 'INT' ? 'INT' : 'EXT';
    rest = rest.slice(m[0].length);
  }
  const bits = rest.split(/\s+[-–—]+\s+/).map((x) => x.trim()).filter(Boolean);
  let time = '';
  while (bits.length > 1 && TIME_WORDS.test(bits[bits.length - 1])) time = [bits.pop(), time].filter(Boolean).join(', ');
  const part: DayPart = /\b(DAWN|DUSK|SUNRISE|SUNSET|TWILIGHT|MAGIC HOUR)\b/.test(time)
    ? 'twilight'
    : /NIGHT|EVENING/.test(time)
      ? 'night'
      : /\b(DAY|MORNING|AFTERNOON|NOON)\b/.test(time)
        ? 'day'
        : /CONTINUOUS|LATER|SAME|MOMENT/.test(time)
          ? before
          : 'day';
  return { place, set: bits.join(' - '), location: bits[0] ?? '', time, part };
}

// Rules of thumb, for a schedule you can start from. Both can be set per scene.
/** About 10 hours for 6 pages. */
const MINUTES_PER_EIGHTH = 12;
const MINUTES_PER_SCENE = 15;
const MINUTES_PER_SHOT = 20;
/** Extra to rig and rehearse a moving camera. */
const MINUTES_PER_MOVE = 10;

function estimate(eighths: number, shots: Shot[]): Pick<SceneRow, 'minutes' | 'timed'> {
  const pages = eighths * MINUTES_PER_EIGHTH;
  const boarded = shots.length
    ? MINUTES_PER_SCENE + shots.reduce((n, s) => n + MINUTES_PER_SHOT + (s.setup?.movement && s.setup.movement !== 'Static' ? MINUTES_PER_MOVE : 0), 0)
    : 0;
  // A few shots pinned so far shouldn't make a long scene look quick.
  return boarded > pages ? { minutes: boarded, timed: 'shots' } : { minutes: pages, timed: 'pages' };
}

const nameRes = new Map<string, RegExp>();

/** Is `c` named in this action line? Capitals count, so MAN doesn't match "a man". */
function namedIn(text: string, c: Pick<Character, 'name'>): boolean {
  const n = c.name.trim();
  if (n.length < 2) return false;
  const known = nameRes.get(n);
  if (known) return known.test(text);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const title = n.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (x) => x.toUpperCase());
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${[...new Set([n, n.toUpperCase(), title])].map(esc).join('|')})(?=$|[^\\p{L}\\p{N}])`, 'u');
  nameRes.set(n, re);
  return re.test(text);
}

const key = (s: string) => s.trim().toUpperCase();
/** Speaks here without being on set. */
const OFF_SET = /\((?:[^)]*\b)?(?:V\.?\s?O|VOICE\s?OVER|PRE-?LAP)\b/i;

function itemsOf(doc: ScreenplayDoc, lines: ScreenplayDoc['elements'], tags: SceneTag[]): SceneItem[] {
  const out: SceneItem[] = [];
  const has = (cat: TagCategory, name: string) => out.some((x) => x.cat === cat && key(x.name) === key(name));
  const off = (cat: TagCategory, name: string) => tags.some((t) => t.off && t.cat === cat && key(t.name) === key(name));
  const add = (x: SceneItem) => {
    if (x.name.trim() && !has(x.cat, x.name) && !off(x.cat, x.name)) out.push(x);
  };
  const action = lines.filter((e) => e.type === 'action' || e.type === 'shot' || e.type === 'general').map((e) => e.text).join('\n');
  for (const e of lines) {
    if (e.type !== 'character' || OFF_SET.test(e.text)) continue;
    const cue = key(cueName(e.text));
    if (!cue) continue;
    const c = doc.characters.find((x) => answersTo(x, cue));
    add({ cat: 'cast', name: key(c?.name ?? cue) });
  }
  for (const c of doc.characters) if (namedIn(action, c)) add({ cat: 'cast', name: key(c.name) });
  const all = lines.filter((e) => e.type !== 'character').map((e) => e.text).join('\n');
  for (const p of doc.props ?? []) if (propNames(p).some((n) => mentionsWord(all, n))) add({ cat: 'props', name: p.name.trim() });
  for (const t of tags) if (!t.off) add({ cat: t.cat, name: t.cat === 'cast' ? key(t.name) : t.name.trim(), tagId: t.id });
  return out;
}

/** Every scene in script order. */
export function sceneRows(doc: ScreenplayDoc): SceneRow[] {
  const nos = sceneNumbers(doc.elements);
  const counts = lineCounts(doc.elements);
  const info = new Map((doc.production?.scenes ?? []).map((s) => [s.id, s]));
  const tags = new Map<string, SceneTag[]>();
  for (const t of doc.production?.tags ?? []) tags.set(t.scene, [...(tags.get(t.scene) ?? []), t]);
  const heads = doc.elements.map((e, i) => (e.type === 'scene' ? i : -1)).filter((i) => i >= 0);
  const sceneOf = new Map<string, string>();
  heads.forEach((h, k) => doc.elements.slice(h, heads[k + 1]).forEach((e) => sceneOf.set(e.id, doc.elements[h].id)));
  const shots = new Map<string, Shot[]>();
  for (const s of doc.shots) {
    const id = sceneOf.get(s.anchorId);
    if (id) shots.set(id, [...(shots.get(id) ?? []), s]);
  }
  let part: DayPart = 'day';
  return heads.flatMap((h, k) => {
    const el = doc.elements[h];
    const end = heads[k + 1] ?? doc.elements.length;
    if (!el.text.trim()) return [];
    const head = readHeading(el.text, part);
    part = head.part;
    const mine = info.get(el.id);
    const lines = doc.elements.slice(h + 1, end);
    const measured = Math.max(1, Math.round((counts.slice(h, end).reduce((a, n) => a + n, 0) / LINES_PER_PAGE) * 8));
    const eighths = mine?.eighths ?? measured;
    const own = shots.get(el.id) ?? [];
    const items = itemsOf(doc, lines, tags.get(el.id) ?? []);
    return [
      {
        id: el.id,
        no: nos.get(el.id) ?? '',
        heading: el.text.trim(),
        ...head,
        eighths,
        ...(mine?.minutes ? { minutes: mine.minutes, timed: 'you' as const } : estimate(eighths, own)),
        synopsis: mine?.synopsis ?? '',
        items,
        cast: items.filter((x) => x.cat === 'cast').map((x) => x.name),
        shots: own,
        lines,
      },
    ];
  });
}

/** 11 → "1 3/8" */
export function pagesText(eighths: number): string {
  const whole = Math.floor(eighths / 8);
  const rest = eighths % 8;
  return [whole || !rest ? String(whole) : '', rest ? `${rest}/8` : ''].filter(Boolean).join(' ');
}

/** "1 3/8", "3/8", "2" → eighths; null when it isn't a length. */
export function readPages(s: string): number | null {
  const m = /^\s*(?:(\d+)(?!\s*\/))?\s*(?:(\d)\s*\/\s*8)?\s*$/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  const n = Number(m[1] ?? 0) * 8 + Number(m[2] ?? 0);
  return n > 0 && n <= 800 ? n : null;
}

export function hoursText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
}

// ── editing ──────────────────────────────────────────────────────────────────

const withProduction = (d: ScreenplayDoc, p: Partial<Production>): ScreenplayDoc => ({ ...d, production: { ...d.production, ...p } });

export function setSceneInfo(d: ScreenplayDoc, id: string, patch: Partial<SceneInfo>): ScreenplayDoc {
  const scenes = d.production?.scenes ?? [];
  const next = scenes.some((s) => s.id === id) ? scenes.map((s) => (s.id === id ? { ...s, ...patch } : s)) : [...scenes, { id, ...patch }];
  return withProduction(d, { scenes: next });
}

export function addTags(d: ScreenplayDoc, add: Array<Pick<SceneTag, 'scene' | 'cat' | 'name'>>): ScreenplayDoc {
  const tags = [...(d.production?.tags ?? [])];
  for (const a of add) {
    const name = a.name.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!name) continue;
    const same = (t: SceneTag) => t.scene === a.scene && t.cat === a.cat && key(t.name) === key(name);
    // Adding back something taken out of the scene.
    const off = tags.findIndex((t) => same(t) && t.off);
    if (off >= 0) tags.splice(off, 1);
    if (!tags.some(same)) tags.push({ id: newId('t'), scene: a.scene, cat: a.cat, name });
  }
  return withProduction(d, { tags });
}

/** Take an item out of a scene: drop its tag, or mark it off when the script itself says so. */
export function removeItem(d: ScreenplayDoc, scene: string, item: SceneItem): ScreenplayDoc {
  const tags = (d.production?.tags ?? []).filter((t) => !(t.scene === scene && t.cat === item.cat && key(t.name) === key(item.name)));
  const next = withProduction(d, { tags });
  const still = sceneRows(next).find((r) => r.id === scene)?.items.some((x) => x.cat === item.cat && key(x.name) === key(item.name));
  return still ? withProduction(d, { tags: [...tags, { id: newId('t'), scene, cat: item.cat, name: item.name, off: true }] }) : next;
}

/** Rename a tagged item in every scene; naming it like another one merges the two. */
export function renameTag(d: ScreenplayDoc, cat: TagCategory, from: string, to: string): ScreenplayDoc {
  const name = to.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!name) return d;
  const seen = new Set<string>();
  const tags = (d.production?.tags ?? [])
    .map((t) => (t.cat === cat && !t.off && key(t.name) === key(from) ? { ...t, name } : t))
    .filter((t) => {
      const k = `${t.scene}|${t.cat}|${key(t.name)}|${!!t.off}`;
      return seen.has(k) ? false : !!seen.add(k);
    });
  return withProduction(d, { tags });
}

/** Put a scene on a day (null takes it off the schedule), before another scene or at the end of the day. */
export function moveStrip(d: ScreenplayDoc, id: string, day: string | null, before: string | null = null): ScreenplayDoc {
  if (before === id) return d;
  const strips = (d.production?.strips ?? []).filter((s) => s.id !== id);
  if (day) {
    const at = before ? strips.findIndex((s) => s.id === before) : -1;
    strips.splice(at >= 0 ? at : strips.length, 0, { id, day });
  }
  return withProduction(d, { strips });
}

export function addDay(d: ScreenplayDoc): ScreenplayDoc {
  return withProduction(d, { days: [...(d.production?.days ?? []), { id: newId('d') }] });
}

export function removeDay(d: ScreenplayDoc, id: string): ScreenplayDoc {
  const p = d.production ?? {};
  return withProduction(d, { days: (p.days ?? []).filter((x) => x.id !== id), strips: (p.strips ?? []).filter((s) => s.day !== id) });
}

export function shiftDay(d: ScreenplayDoc, id: string, by: -1 | 1): ScreenplayDoc {
  const days = [...(d.production?.days ?? [])];
  const i = days.findIndex((x) => x.id === id);
  if (i < 0 || !days[i + by]) return d;
  [days[i], days[i + by]] = [days[i + by], days[i]];
  return withProduction(d, { days });
}

export const DEFAULTS = { maxEighths: 40, maxHours: 10, daysOff: [0, 6] };

export const limits = (p: Production | undefined) => ({ maxEighths: p?.maxEighths ?? DEFAULTS.maxEighths, maxMinutes: (p?.maxHours ?? DEFAULTS.maxHours) * 60 });

/**
 * A first schedule: scenes at one location together, day work before night
 * work, next the location that shares the most cast, days filled up to the
 * limits.
 */
export function autoSchedule(rows: SceneRow[], max: { maxEighths: number; maxMinutes: number }): Pick<Production, 'days' | 'strips'> {
  const days: ShootDay[] = [];
  const strips: NonNullable<Production['strips']> = [];
  let pages = 0;
  let minutes = 0;
  const open = () => {
    days.push({ id: newId('d') });
    pages = 0;
    minutes = 0;
  };
  const order = { day: 0, twilight: 1, night: 2 };
  for (const night of [false, true]) {
    const groups = new Map<string, SceneRow[]>();
    for (const r of rows) if ((r.part === 'night') === night) groups.set(r.location, [...(groups.get(r.location) ?? []), r]);
    const left = [...groups.values()].map((g) => ({
      scenes: [...g].sort((a, b) => order[a.part] - order[b.part] || a.set.localeCompare(b.set) || rows.indexOf(a) - rows.indexOf(b)),
      cast: new Set(g.flatMap((r) => r.cast)),
      eighths: g.reduce((n, r) => n + r.eighths, 0),
      minutes: g.reduce((n, r) => n + r.minutes, 0),
    }));
    if (left.length) open();
    let last: Set<string> | null = null;
    while (left.length) {
      const shared = (c: Set<string>) => (last ? [...c].filter((x) => last!.has(x)).length / Math.max(1, c.size) : 0);
      left.sort((a, b) => shared(b.cast) - shared(a.cast) || b.eighths - a.eighths);
      const g = left.shift()!;
      const fits = pages + g.eighths <= max.maxEighths && minutes + g.minutes <= max.maxMinutes;
      // Don't move the company for a sliver of a day.
      if (!fits && (pages > max.maxEighths / 2 || minutes > max.maxMinutes / 2)) open();
      for (const r of g.scenes) {
        if (pages && (pages + r.eighths > max.maxEighths || minutes + r.minutes > max.maxMinutes)) open();
        strips.push({ id: r.id, day: days[days.length - 1].id });
        pages += r.eighths;
        minutes += r.minutes;
      }
      last = g.cast;
    }
  }
  return { days, strips };
}

// ── the schedule ─────────────────────────────────────────────────────────────

export interface DayRow {
  id: string;
  /** Shoot day 1, 2, 3… */
  n: number;
  /** YYYY-MM-DD, once there's a start date. */
  date: string | null;
  note: string;
  scenes: SceneRow[];
  eighths: number;
  minutes: number;
  flags: Flag[];
}

export interface Flag {
  kind: 'long' | 'away' | 'turnaround' | 'date';
  text: string;
}

export interface Schedule {
  days: DayRow[];
  /** Scenes on no day yet, in script order. */
  unscheduled: SceneRow[];
}

const DAY_MS = 86_400_000;
const parseDate = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : NaN);
const isoDate = (t: number) => new Date(t).toISOString().slice(0, 10);

export function dateText(iso: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });
}

export function schedule(rows: SceneRow[], p: Production | undefined): Schedule {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const placed = new Set<string>();
  const inDay = new Map<string, SceneRow[]>((p?.days ?? []).map((d) => [d.id, []]));
  for (const s of p?.strips ?? []) {
    const r = byId.get(s.id);
    if (!r || placed.has(s.id) || !inDay.has(s.day)) continue;
    placed.add(s.id);
    inDay.get(s.day)!.push(r);
  }
  const off = new Set(p?.daysOff ?? DEFAULTS.daysOff);
  const max = limits(p);
  let next = parseDate(p?.start);
  const days = (p?.days ?? []).map((d, i): DayRow => {
    const pinned = parseDate(d.date);
    let at = Number.isNaN(pinned) ? next : pinned;
    if (Number.isNaN(pinned) && off.size < 7) while (!Number.isNaN(at) && off.has(new Date(at).getUTCDay())) at += DAY_MS;
    if (!Number.isNaN(at)) next = at + DAY_MS;
    const scenes = inDay.get(d.id)!;
    return {
      id: d.id,
      n: i + 1,
      date: Number.isNaN(at) ? null : isoDate(at),
      note: d.note ?? '',
      scenes,
      eighths: scenes.reduce((n, r) => n + r.eighths, 0),
      minutes: scenes.reduce((n, r) => n + r.minutes, 0),
      flags: [],
    };
  });
  days.forEach((d, i) => {
    const before = days[i - 1];
    if (d.eighths > max.maxEighths) d.flags.push({ kind: 'long', text: `${pagesText(d.eighths)} pages, over your ${pagesText(max.maxEighths)} a day` });
    if (d.minutes > max.maxMinutes) d.flags.push({ kind: 'long', text: `About ${hoursText(d.minutes)}, over your ${hoursText(max.maxMinutes)} a day` });
    if (d.date) {
      const cast = new Set(d.scenes.flatMap((r) => r.cast));
      for (const a of p?.away ?? []) {
        if (a.from && a.to && cast.has(key(a.who)) && d.date >= a.from && d.date <= a.to) d.flags.push({ kind: 'away', text: `${key(a.who)} isn’t available` });
      }
      if (before?.date && d.date <= before.date) d.flags.push({ kind: 'date', text: 'This date isn’t after the day before it' });
    }
    // Finishing at night and starting in daylight leaves no time to rest.
    const nextMorning = !d.date || !before?.date || Date.parse(d.date) - Date.parse(before.date) === DAY_MS;
    if (before && nextMorning && before.scenes[before.scenes.length - 1]?.part === 'night' && d.scenes[0]?.part === 'day') {
      d.flags.push({ kind: 'turnaround', text: `Day ${before.n} ends at night and this one starts in daylight` });
    }
  });
  return { days, unscheduled: rows.filter((r) => !placed.has(r.id)) };
}

export type WorkCode = 'SW' | 'W' | 'WF' | 'SWF' | 'H' | '';

export interface WorkRow {
  name: string;
  codes: WorkCode[];
  work: number;
  hold: number;
}

/** Day Out of Days: which shoot days each cast member starts, works, waits and finishes. */
export function workDays(days: DayRow[]): WorkRow[] {
  const names = new Map<string, boolean[]>();
  days.forEach((d, i) => {
    for (const r of d.scenes) for (const c of r.cast) names.set(c, names.get(c) ?? days.map(() => false)), (names.get(c)![i] = true);
  });
  return [...names]
    .map(([name, on]): WorkRow => {
      const first = on.indexOf(true);
      const last = on.lastIndexOf(true);
      const codes = on.map((w, i): WorkCode => (i < first || i > last ? '' : !w ? 'H' : first === last ? 'SWF' : i === first ? 'SW' : i === last ? 'WF' : 'W'));
      return { name, codes, work: on.filter(Boolean).length, hold: codes.filter((c) => c === 'H').length };
    })
    .sort((a, b) => b.work - a.work || a.name.localeCompare(b.name));
}

/** Cast in order of how many scenes they're in. */
export function castList(rows: SceneRow[]): string[] {
  const n = new Map<string, number>();
  for (const r of rows) for (const c of r.cast) n.set(c, (n.get(c) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c]) => c);
}

export type { Away };
