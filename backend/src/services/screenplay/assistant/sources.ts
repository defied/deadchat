// Reading the pages the assistant quotes from. Each page's text is kept for a
// month, so answers are quick and still work when a site is down; a page that
// can't be read is skipped (never answered from memory) and tried again the next day.

import db from '../../../db/connection';
import { fetchPage, researchConfigured, webSearch } from '../../influencers/research';
import { LIBRARY, trustedPublisher, type LibrarySource } from './library';
import type { SourceText } from './passages';

/** Network calls (swapped out in tests). */
export const sourceDeps = { fetchPage, webSearch, researchConfigured };

const KEEP_DAYS = 30;
const RETRY_DAYS = 1;
/** Enough for an hour-long podcast transcript. */
const MAX_CHARS = 90_000;
const MIN_CHARS = 400;

interface PageRow {
  url: string;
  title: string;
  text: string;
  error: string | null;
  read_at: string | null;
  fresh: number;
}

async function pageText(url: string, publisherOk: (finalUrl: string) => boolean): Promise<PageRow | null> {
  const get = () =>
    db
      .prepare(`SELECT *, checked_at > datetime('now', CASE WHEN error IS NULL THEN '-${KEEP_DAYS} days' ELSE '-${RETRY_DAYS} days' END) AS fresh FROM screenplay_source_pages WHERE url = ?`)
      .get(url) as PageRow | undefined;
  const had = get();
  if (!had?.fresh) {
    try {
      const p = await sourceDeps.fetchPage(url, MAX_CHARS);
      if (!publisherOk(p.url)) throw new Error('The page moved to another site');
      if (p.text.length < MIN_CHARS) throw new Error('No readable text on the page');
      db.prepare(
        `INSERT INTO screenplay_source_pages (url, title, text, error, read_at, checked_at) VALUES (?, ?, ?, NULL, datetime('now'), datetime('now'))
         ON CONFLICT(url) DO UPDATE SET title = excluded.title, text = excluded.text, error = NULL, read_at = excluded.read_at, checked_at = excluded.checked_at`,
      ).run(url, p.title?.trim().slice(0, 300) ?? '', p.text);
    } catch (e) {
      // Text read earlier stays usable; its date says when.
      db.prepare(
        `INSERT INTO screenplay_source_pages (url, error, checked_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(url) DO UPDATE SET error = excluded.error, checked_at = excluded.checked_at`,
      ).run(url, (e as Error).message.slice(0, 300));
    }
  }
  const now = get();
  return now?.text ? now : null;
}

const site = (url: string) => new URL(url).hostname.replace(/^www\./, '');

async function readLibrary(s: LibrarySource): Promise<SourceText | null> {
  const row = await pageText(s.url, (final) => site(final) === site(s.url) || !!trustedPublisher(final));
  return row ? { url: s.url, title: s.title, who: s.who, publisher: s.publisher, readAt: row.read_at!, text: row.text } : null;
}

/** Library pages, plus trusted trade sites found by web search when Admin has a search provider. */
export async function readSources(picked: LibrarySource[], search: string): Promise<SourceText[]> {
  const found: Array<Promise<SourceText | null>> = picked.map(readLibrary);
  if (search && sourceDeps.researchConfigured()) {
    const known = new Set(LIBRARY.map((s) => s.url));
    const hits = (await sourceDeps.webSearch(`${search} filmmaking interview advice`, 20, { anyTime: true }).catch(() => []))
      .filter((h) => trustedPublisher(h.url) && !known.has(h.url))
      .slice(0, 3);
    for (const h of hits) {
      found.push(
        pageText(h.url, (final) => !!trustedPublisher(final)).then((row) =>
          row ? { url: h.url, title: (row.title || h.title).slice(0, 200), who: '', publisher: trustedPublisher(h.url)!, readAt: row.read_at!, text: row.text } : null,
        ),
      );
    }
  }
  return (await Promise.all(found)).filter((x): x is SourceText => !!x);
}
