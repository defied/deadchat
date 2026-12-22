// Which pages are worth sending to the big extraction model? Most of the archive is routing slips,
// indexes and correspondence. A page is kept when its embedding is closer to example sighting
// reports than to example paperwork, or when its text says someone saw something. Neighbouring
// pages are kept too, since reports run over page breaks. Nothing is deleted: skipped pages stay
// searchable, and "Read skipped pages too" in the UFO tab sends them later.

import { q, one, getSetting, setSetting, vec } from './db';
import { ufoConfig } from './config';
import * as gateway from './gateway';

/** Bump when the examples change, so stored scores are recomputed. */
const VERSION = 1;

const SIGHTINGS = [
  'At 2115 hours the witness observed a bright round object hovering over the field. It was silver, made no sound, and after about five minutes moved away to the northwest at high speed.',
  'The pilot reported sighting an unidentified disc-shaped object at approximately 20,000 feet. It paced the aircraft for several minutes and then climbed out of sight.',
  'Radar operators tracked an unknown target at high speed. Ground observers at the same time saw an orange light moving in the same direction.',
  'Observer states that he and his wife saw a formation of glowing lights pass overhead from south to north. Duration of the sighting was ten seconds. Weather was clear.',
  'A green fireball was seen falling in the eastern sky by several people. It left a trail and disappeared near the horizon.',
  'The sensor operator observed an area of contrast moving against the wind over the water. The object had no visible wings, exhaust or markings.',
  'Questionnaire: what did the object look like, how long did you see it, what was its color, shape, size and speed, and in what direction did it disappear?',
  'Conclusion: the object sighted on this date was probably a weather balloon or the planet Venus, based on the time and direction of observation.',
];

const PAPERWORK = [
  'Memorandum. Subject: distribution list. Copies to the following offices. Please acknowledge receipt and return the attached routing slip.',
  'Table of contents. Index of files, folder titles, box numbers and declassification dates.',
  'Dear Sir: Thank you for your letter requesting information. We regret that no records are available. A list of publications may be purchased from the Government Printing Office.',
  'Freedom of Information Act request. The following exemptions apply. Fees, processing time and appeal procedures are described below.',
  'Budget, contract and personnel matters: appropriations, travel vouchers, staffing, security clearances and office equipment.',
  'Minutes of the meeting. Attendees discussed the organization, responsibilities, policy and reporting procedures of the program.',
  'Press release and newspaper subscription. Book review and advertising. Radio and television schedule.',
  'Declassified by authority of the National Archives. Withdrawal notice. This page intentionally left blank.',
];

const SAW = '(?:saw|seen|observ\\w+|sight(?:ed|ing)|witness\\w*|notic\\w+|spotted|tracked|pick(?:ed)? up|watched)';
const THING = '(?:objects?|lights?|dis[ck]s?|saucers?|fireballs?|fire balls?|crafts?|spheres?|orbs?|globes?|cigar\\w*|meteors?|balloons?|targets?|blips?|contacts?|u\\.?f\\.?o\\.?s?|uaps?|phenomen\\w+)';
const GAP = '(?:\\W+\\w+){0,12}?\\W+';
const SIGHTING_RE = new RegExp(`\\b${SAW}\\b${GAP}${THING}\\b|\\b${THING}\\b${GAP}${SAW}\\b`, 'i');

/** The text itself says somebody saw (or tracked) something. */
export const readsLikeSighting = (text: string): boolean => SIGHTING_RE.test(text);

export interface ScoredPage {
  page_no: number;
  text: string | null;
  relevance: number | null;
}

/** Page numbers to send: relevant ones and their neighbours. No score (not embedded) counts as relevant. */
export function pagesToRead(pages: ScoredPage[], margin: number): Set<number> {
  const keep = new Set<number>();
  for (const p of pages) {
    const text = (p.text ?? '').trim();
    if (text.replace(/\[[^\]]*\]|\s+/g, '').length <= 20) continue; // blank
    if (p.relevance === null || p.relevance >= margin || readsLikeSighting(text)) for (const n of [p.page_no - 1, p.page_no, p.page_no + 1]) keep.add(n);
  }
  return keep;
}

interface Examples {
  key: string;
  sightings: number[][];
  paperwork: number[][];
}
let examples: Examples | null = null;

async function loadExamples(): Promise<Examples> {
  const key = `${VERSION}:${ufoConfig.embedModel}`;
  if (examples?.key === key) return examples;
  const saved = await getSetting<Examples | null>('relevance_examples', null);
  if (saved?.key === key) return (examples = saved);
  const v = await gateway.embed([...SIGHTINGS, ...PAPERWORK]);
  examples = { key, sightings: v.slice(0, SIGHTINGS.length), paperwork: v.slice(SIGHTINGS.length) };
  await setSetting('relevance_examples', examples);
  return examples;
}

/** Score embedded pages that have none yet: best match to a sighting minus best match to paperwork. */
export async function scorePages(sourceId?: number): Promise<number> {
  const todo = `FROM pages p WHERE p.embedding IS NOT NULL AND ($1::bigint IS NULL OR p.source_id = $1)
    AND NOT EXISTS (SELECT 1 FROM page_scores s WHERE s.page_id = p.id)`;
  if (!(await one(`SELECT 1 ${todo} LIMIT 1`, [sourceId ?? null]))) return 0;
  const ex = await loadExamples();
  const best = (list: number[][]) => `GREATEST(${list.map((v) => `1 - (p.embedding <=> '${vec(v)}'::vector)`).join(', ')})`;
  const r = await one<{ n: number }>(
    `WITH i AS (INSERT INTO page_scores (page_id, relevance)
       SELECT p.id, ${best(ex.sightings)} - ${best(ex.paperwork)} ${todo} AND vector_dims(p.embedding) = $2
       ON CONFLICT (page_id) DO NOTHING RETURNING 1) SELECT count(*)::int AS n FROM i`,
    [sourceId ?? null, ex.sightings[0].length],
  );
  return r?.n ?? 0;
}

/** Once per version: score every page, and read the most promising documents first. */
export async function triage(): Promise<void> {
  if ((await getSetting<string | null>('relevance_key', null)) !== TRIAGE_KEY()) {
    await q('DELETE FROM page_scores');
    await setSetting('relevance_key', TRIAGE_KEY());
  }
  const n = await scorePages();
  await q(
    `UPDATE tasks t SET priority = LEAST(100, GREATEST(-100, round(r.best * 100)))::int
     FROM (SELECT p.source_id, max(s.relevance) AS best FROM page_scores s JOIN pages p ON p.id = s.page_id GROUP BY 1) r
     WHERE t.stage = 'extract' AND t.status = 'queued' AND t.ref_id = r.source_id`,
  );
  console.log(`[ufo] scored ${n} pages; extraction queue ordered by likely sightings`);
}
export const TRIAGE_KEY = (): string => `${VERSION}:${ufoConfig.embedModel}`;
