// The shop sidebar beside the assistant: books, audiobooks and courses that fit
// the question, for sale elsewhere. A link earns DeadChat's owner a commission
// once an admin fills in that shop's affiliate id (Admin › Screenplay ideas);
// until then it's a plain link. Whether a link pays never affects what is
// picked or its order, and the assistant's own answers never use this list.
//
// To add an item: open the shop or publisher page and check the title, author
// and ISBN (or address) there first.

import db from '../../../db/connection';
import type { Topic } from './library';
import { terms } from './passages';

export type Store = 'bookshop' | 'librofm' | 'masterclass' | 'udemy';
export type ItemKind = 'book' | 'audiobook' | 'course';

export interface Rating {
  value: number;
  count: number;
  /** Who collected it. */
  from: string;
  /** YYYY-MM-DD */
  asOf: string;
}

interface CatalogueItem {
  id: string;
  kind: ItemKind;
  store: Store;
  title: string;
  by: string;
  /** What it covers, in a line. */
  about: string;
  topics: Topic[];
  /** Books: the ISBN-13 (the shop link and the rating both use it). */
  isbn?: string;
  /** Everything else: the item's own page. */
  url?: string;
  /** Read from the item's page by hand. Books get theirs from Open Library. */
  rating?: Rating;
}

const book = (isbn: string, title: string, by: string, about: string, topics: Topic[]): CatalogueItem => ({ id: isbn, kind: 'book', store: 'bookshop', isbn, title, by, about, topics });
const audio = (slug: string, title: string, by: string, about: string, topics: Topic[]): CatalogueItem => ({
  id: `librofm:${slug}`, kind: 'audiobook', store: 'librofm', url: `https://libro.fm/audiobooks/${slug}`, title, by, about, topics,
});
const masterclass = (slug: string, title: string, by: string, about: string, topics: Topic[]): CatalogueItem => ({
  id: `masterclass:${slug}`, kind: 'course', store: 'masterclass', url: `https://www.masterclass.com/classes/${slug}`, title, by, about, topics,
});
const udemy = (slug: string, title: string, by: string, about: string, topics: Topic[], value: number, count: number, asOf: string): CatalogueItem => ({
  id: `udemy:${slug}`, kind: 'course', store: 'udemy', url: `https://www.udemy.com/course/${slug}/`, title, by, about, topics, rating: { value, count, from: 'Udemy', asOf },
});

export const SHELF: CatalogueItem[] = [
  book('9780060391683', 'Story', 'Robert McKee', 'Structure, character and the principles of screenwriting', ['structure', 'screenwriting']),
  book('9781932907001', 'Save the Cat!', 'Blake Snyder', 'Story beats, loglines and genre for screenwriters', ['screenwriting', 'structure', 'pitching']),
  book('9780679756606', 'Making Movies', 'Sidney Lumet', 'How a director makes each decision, from script to final mix', ['directing', 'actors', 'editing']),
  book('9781615933211', 'Directing Actors (25th Anniversary Edition)', 'Judith Weston', 'Working with actors: rehearsal, script analysis and direction', ['actors', 'directing', 'casting']),
  book('9781615932979', 'Film Directing: Shot by Shot (25th Anniversary Edition)', 'Steve D. Katz', 'Storyboards, staging, blocking and planning shots', ['camera placement', 'directing', 'camera movement']),
  book('9781138780316', 'The Filmmaker’s Eye (2nd Edition)', 'Gustavo Mercado', 'Rules of framing and composition, and when to break them', ['camera placement', 'cinematography', 'lenses']),
  book('9780367373450', 'Cinematography: Theory and Practice (4th Edition)', 'Blain Brown', 'Exposure, lenses, light, color and camera work', ['cinematography', 'lenses', 'lighting', 'color', 'camera movement']),
  book('9780520275843', 'Painting with Light', 'John Alton', 'Classic guide to lighting for film: night, interiors, faces and mood', ['lighting', 'cinematography']),
  book('9781138391727', 'Set Lighting Technician’s Handbook (5th Edition)', 'Harry C. Box', 'Lighting equipment, rigging, power and electrical practice on set', ['lighting', 'safety']),
  book('9780240806884', 'If It’s Purple, Someone’s Gonna Die', 'Patti Bellantoni', 'What color does to a story and an audience', ['color', 'production design', 'costume']),
  book('9781138014152', 'The Visual Story (3rd Edition)', 'Bruce Block', 'Space, line, tone, color, movement and rhythm as visual structure', ['production design', 'cinematography', 'color']),
  book('9781581152241', 'The Filmmaker’s Guide to Production Design', 'Vincent LoBrutto', 'Designing sets, locations and the look of a film', ['production design']),
  book('9781879505629', 'In the Blink of an Eye (2nd Edition)', 'Walter Murch', 'Why cuts work, and how to choose where to cut', ['editing']),
  book('9780941188265', 'Sound Design', 'David Sonnenschein', 'Using music, voice and sound effects to tell a story', ['sound', 'music']),
  book('9780240811505', 'The Complete Film Production Handbook (4th Edition)', 'Eve Light Honthaner', 'Running a production: crew, paperwork, insurance, releases and safety', ['scheduling', 'budget', 'safety']),
  book('9781032824703', 'Scheduling and Budgeting Your Film (3rd Edition)', 'Paula Landry', 'Breaking a script down into a schedule and a budget', ['scheduling', 'budget']),

  audio('9781478907435-dialogue', 'Dialogue', 'Robert McKee', 'Writing speech, subtext and distinct character voices', ['dialogue', 'screenwriting']),
  audio('9780061146534-story-abridged', 'Story (abridged)', 'Robert McKee', 'Structure, character and the principles of screenwriting', ['structure', 'screenwriting']),
  audio('9781666601558-save-the-cat', 'Save the Cat!', 'Blake Snyder', 'Story beats, loglines and genre for screenwriters', ['screenwriting', 'structure', 'pitching']),
  audio('9781436134354-making-movies', 'Making Movies', 'Sidney Lumet', 'How a director makes each decision, from script to final mix', ['directing', 'actors', 'editing']),
  audio('9781666680232-rebel-without-a-crew', 'Rebel Without a Crew', 'Robert Rodriguez', 'Making a first feature alone, on $7,000', ['budget', 'directing']),

  masterclass('martin-scorsese-teaches-filmmaking', 'Martin Scorsese Teaches Filmmaking', 'Martin Scorsese', 'Editing, directing actors, low budgets and locations', ['directing', 'editing', 'actors', 'budget']),
  masterclass('werner-herzog-teaches-filmmaking', 'Werner Herzog Teaches Filmmaking', 'Werner Herzog', 'Writing, financing a first film, working with people on camera, editing', ['directing', 'documentary', 'budget']),
  masterclass('jodie-foster-teaches-filmmaking', 'Jodie Foster Teaches Filmmaking', 'Jodie Foster', 'Storyboards, prep and scheduling, casting and actors', ['directing', 'casting', 'scheduling', 'actors']),
  masterclass('aaron-sorkin-teaches-screenwriting', 'Aaron Sorkin Teaches Screenwriting', 'Aaron Sorkin', 'Rules of story, dialogue and rewriting', ['screenwriting', 'dialogue', 'structure']),
  masterclass('hans-zimmer-teaches-film-scoring', 'Hans Zimmer Teaches Film Scoring', 'Hans Zimmer', 'Themes, scoring under dialogue, working with directors and musicians', ['music', 'sound']),

  udemy('cinematography-masterclass', 'Cinematography Masterclass', 'Julian Melanson', 'Camera settings, lighting, audio, camera movement and shot lists', ['cinematography', 'lighting', 'camera movement'], 4.6, 2919, '2026-12-27'),
  udemy('davinci-resolve15', 'Video Editing in DaVinci Resolve', 'Phil Ebiner and Video School', 'Cutting, color, titles and audio in DaVinci Resolve', ['editing', 'color', 'visual effects'], 4.4, 3967, '2026-12-15'),
];

// ── affiliate ids ────────────────────────────────────────────────────────────

export interface ShelfSettings {
  /** Bookshop.org affiliate id: the number in bookshop.org/a/<id>/. */
  bookshopId: string;
  /** Awin publisher id, for Libro.fm. */
  awinId: string;
  /** Tracking links from the network, with {url} where the course's encoded address goes. */
  masterclassLink: string;
  udemyLink: string;
}

const KEYS: Record<keyof ShelfSettings, string> = {
  bookshopId: 'shelf.bookshop_id', awinId: 'shelf.awin_id', masterclassLink: 'shelf.masterclass_link', udemyLink: 'shelf.udemy_link',
};
const read = (key: string) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? '';
const write = (key: string, value: string) => {
  if (!value) db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  else db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')").run(key, value);
};

export function getShelfSettings(): ShelfSettings {
  return Object.fromEntries(Object.entries(KEYS).map(([k, key]) => [k, read(key)])) as unknown as ShelfSettings;
}

function checkTemplate(name: string, v: string): void {
  let ok = v.includes('{url}');
  try {
    ok &&= new URL(v.replace('{url}', 'x')).protocol === 'https:';
  } catch {
    ok = false;
  }
  if (!ok) throw new Error(`${name}: paste an https:// tracking link with {url} where the course address goes`);
}

export function updateShelfSettings(input: Record<string, unknown>): ShelfSettings {
  const patch = (Object.keys(KEYS) as Array<keyof ShelfSettings>).filter((k) => typeof input[k] === 'string').map((k) => [k, (input[k] as string).trim().slice(0, 1000)] as const);
  for (const [k, v] of patch) {
    if (!v) continue;
    if (k === 'bookshopId' && !/^\d+$/.test(v)) throw new Error('The Bookshop.org id is a number');
    if (k === 'awinId' && !/^\d+$/.test(v)) throw new Error('The Awin publisher id is a number');
    if (k === 'masterclassLink') checkTemplate('MasterClass', v);
    if (k === 'udemyLink') checkTemplate('Udemy', v);
  }
  db.transaction(() => patch.forEach(([k, v]) => write(KEYS[k], v)))();
  return getShelfSettings();
}

/** Libro.fm's advertiser number at Awin. */
const LIBROFM_AWIN = '25361';

export function shopLink(item: CatalogueItem, s: ShelfSettings): { url: string; paid: boolean } {
  const to = encodeURIComponent(item.url ?? '');
  if (item.store === 'bookshop') return s.bookshopId ? { url: `https://bookshop.org/a/${s.bookshopId}/${item.isbn}`, paid: true } : { url: `https://bookshop.org/book/${item.isbn}`, paid: false };
  if (item.store === 'librofm' && s.awinId) return { url: `https://www.awin1.com/cread.php?awinmid=${LIBROFM_AWIN}&awinaffid=${s.awinId}&ued=${to}`, paid: true };
  const template = item.store === 'masterclass' ? s.masterclassLink : item.store === 'udemy' ? s.udemyLink : '';
  return template ? { url: template.replace('{url}', () => to), paid: true } : { url: item.url!, paid: false };
}

// ── ratings ──────────────────────────────────────────────────────────────────

const KEY_RATINGS = 'shelf.book_ratings';
const WEEK = 7 * 24 * 3600_000;
const HOUR = 3600_000;
/** Fewer readers than this says little. */
const MIN_READERS = 5;

interface StoredRatings {
  /** Last success and last try (ms). */
  at: number;
  tried: number;
  books: Record<string, { value: number; count: number }>;
}

const storedRatings = (): StoredRatings => {
  try {
    return { at: 0, tried: 0, books: {}, ...(JSON.parse(read(KEY_RATINGS) || '{}') as Partial<StoredRatings>) };
  } catch {
    return { at: 0, tried: 0, books: {} };
  }
};

/** Open Library's readers' ratings for the books, in one request (swapped out in tests). */
export const shelfDeps = {
  fetchRatings: async (isbns: string[]): Promise<unknown> => {
    const q = new URLSearchParams({ q: `isbn:(${isbns.join(' OR ')})`, fields: 'isbn,ratings_average,ratings_count', limit: '100' });
    const r = await fetch(`https://openlibrary.org/search.json?${q}`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  },
};

let refreshing: Promise<void> | null = null;
/** Look the ratings up again when they're a week old. Nobody waits for it: the shelf shows what it has. */
export function refreshRatings(): Promise<void> {
  const had = storedRatings();
  if (refreshing) return refreshing;
  if (Date.now() - had.at < WEEK || Date.now() - had.tried < HOUR) return Promise.resolve();
  const isbns = SHELF.flatMap((i) => i.isbn ?? []);
  refreshing = shelfDeps
    .fetchRatings(isbns)
    .then((data) => {
      const books: StoredRatings['books'] = {};
      for (const d of (data as { docs?: Array<{ isbn?: string[]; ratings_average?: number; ratings_count?: number }> }).docs ?? []) {
        if (typeof d.ratings_average !== 'number' || typeof d.ratings_count !== 'number') continue;
        for (const isbn of isbns) {
          if (d.isbn?.includes(isbn) && d.ratings_count > (books[isbn]?.count ?? 0)) books[isbn] = { value: Math.round(d.ratings_average * 10) / 10, count: d.ratings_count };
        }
      }
      write(KEY_RATINGS, JSON.stringify({ at: Date.now(), tried: Date.now(), books }));
    })
    .catch((e) => {
      console.warn(`[shelf] no book ratings: ${(e as Error).message}`);
      write(KEY_RATINGS, JSON.stringify({ ...had, tried: Date.now() }));
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

// ── picking ──────────────────────────────────────────────────────────────────

export interface ShelfItem {
  id: string;
  kind: ItemKind;
  store: Store;
  title: string;
  by: string;
  about: string;
  url: string;
  /** Buying through this link pays a commission. */
  paid: boolean;
  rating: Rating | null;
}

export interface Shelf {
  /** False when nothing fits the question, so these are general picks. */
  matched: boolean;
  items: ShelfItem[];
}

const MAX_ITEMS = 7;
const MAX_KIND = 3;
/** On one of the topics, or several of the question's words. */
const MIN_SCORE = 4;

/** What fits the question best; between equal fits, the higher rated first. */
export function pickShelf(question: string, topics: readonly string[]): Shelf {
  void refreshRatings();
  const settings = getShelfSettings();
  const ratings = storedRatings();
  const asOf = new Date(ratings.at).toISOString().slice(0, 10);
  const q = new Set(terms(question));
  const all = SHELF.map((i) => {
    const named = new Set(terms(i.topics.join(' ')));
    const words = new Set(terms(`${i.title} ${i.by} ${i.about}`));
    let score = 0;
    for (const w of q) score += (named.has(w) ? 3 : 0) + (words.has(w) ? 2 : 0);
    i.topics.forEach((t, n) => (score += topics.includes(t) ? (n === 0 ? 4 : 2.5) : 0));
    const b = i.isbn ? ratings.books[i.isbn] : undefined;
    const rating = i.rating ?? (b && b.count >= MIN_READERS ? { ...b, from: 'Open Library', asOf } : null);
    return { i, score, rating };
  });
  const fits = all.filter((x) => x.score >= MIN_SCORE);
  const matched = fits.length > 0;
  const seen = { book: 0, audiobook: 0, course: 0 };
  const items = (matched ? fits : all)
    .sort((a, b) => b.score - a.score || (b.rating?.value ?? 0) - (a.rating?.value ?? 0))
    .filter((x) => ++seen[x.i.kind] <= MAX_KIND)
    .slice(0, MAX_ITEMS)
    .map(({ i, rating }) => ({ id: i.id, kind: i.kind, store: i.store, title: i.title, by: i.by, about: i.about, ...shopLink(i, settings), rating }));
  return { matched, items };
}

/** The shelf for this member's latest filmmaking question; null until they've asked one. */
export function shelfFor(screenplayId: number, userId: number): Shelf | null {
  const last = db
    .prepare("SELECT id, topics FROM screenplay_assistant_messages WHERE screenplay_id = ? AND user_id = ? AND role = 'assistant' AND kind IN ('advice', 'math') ORDER BY id DESC LIMIT 1")
    .get(screenplayId, userId) as { id: number; topics: string } | undefined;
  if (!last) return null;
  const asked = db
    .prepare("SELECT body FROM screenplay_assistant_messages WHERE screenplay_id = ? AND user_id = ? AND role = 'user' AND id < ? ORDER BY id DESC LIMIT 1")
    .get(screenplayId, userId, last.id) as { body: string } | undefined;
  return pickShelf(asked?.body ?? '', JSON.parse(last.topics) as string[]);
}
