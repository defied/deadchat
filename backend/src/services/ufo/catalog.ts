// The government's own index of the released files (war.gov/UFO). It says which video belongs to
// which report, which the files themselves don't. catalogData.json is built by
// backend/scripts/build-ufo-catalog.py.

import path from 'path';
import data from './catalogData.json';

export interface CatalogRecord {
  title: string;
  type: string; // PDF | VID | IMG | AUD
  released?: string;
  date?: string;
  location?: string;
  agency?: string;
  blurb?: string;
  dvids?: string;
  /** DOD_######### file name of a recording. */
  file?: string;
  stem?: string;
  pairs?: string[];
  groups?: string[];
}

export const CATALOG = data as unknown as Record<string, CatalogRecord>;

const byFile = new Map<string, string>();
const byStem = new Map<string, string>();
for (const [id, r] of Object.entries(CATALOG)) {
  if (r.file && r.type !== 'PDF' && !byFile.has(r.file)) byFile.set(r.file, id);
  if (r.stem) byStem.set(r.stem, id);
}

/** "DoW-UAP-D79", "CIA-UAP-005" → "DOW-UAP-D079", "CIA-UAP-D005". */
export function recordId(text: string): string | null {
  const m = /(?:^|[^A-Za-z])([A-Za-z]{3,4})[ -]?UAP-(D|PR|VM)?-?0*(\d{1,3})(?!\d)/i.exec(text);
  return m ? `${m[1].toUpperCase()}-UAP-${(m[2] || 'D').toUpperCase()}${m[3].padStart(3, '0')}` : null;
}

/** Which index record a file on disk is, or null (National Archives files aren't in this index). */
export function matchFile(file: string): string | null {
  const base = path.basename(file).replace(/\.[^.]+$/, '');
  const dod = /DOD_\d{9}/i.exec(base);
  if (dod) return byFile.get(dod[0].toUpperCase()) ?? null;
  const exact = byStem.get(base.toLowerCase().replace(/[^a-z0-9]/g, ''));
  if (exact) return exact;
  const id = recordId(base);
  return id && CATALOG[id] && !CATALOG[`${id}#2`] ? id : null;
}

export const record = (id: string | null | undefined): CatalogRecord | null => (id && CATALOG[id]) || null;

export const yearOf = (r: CatalogRecord): number | null => {
  const m = /\b(19|20)\d{2}\b/.exec(`${r.date ?? ''} ${r.title}`);
  if (m) return Number(m[0]);
  const short = /\/(\d{2})$/.exec(r.date ?? ''); // 7/19/52
  return short ? (Number(short[1]) > 30 ? 1900 : 2000) + Number(short[1]) : null;
};

/** Bump when catalogData.json or the matching changes, so files are matched again. */
export const CATALOG_KEY = `1:${Object.keys(CATALOG).length}`;
