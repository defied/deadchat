// Reading the pages the assistant quotes from. Each page's text is kept for a
// month, so answers are quick and still work when a site is down; a page that
// can't be read is skipped (never answered from memory) and tried again the next day.

import db from '../../../db/connection';
import { domainOf } from '../../influencers/compliance';
import { htmlToText } from '../../influencers/factcheck';
import { researchConfigured, webSearch } from '../../influencers/research';
import { publicFetch } from '../examples/fetch';
import { LIBRARY, trustedPublisher, type LibrarySource } from './library';
import type { SourceText } from './passages';

const MAX_BYTES = 3 * 1024 * 1024;

/** Read a page anywhere on the public web; every redirect is checked, so a result can't reach the private network. */
async function fetchPage(url: string, maxChars: number): Promise<{ url: string; title?: string; text: string }> {
  const r = await publicFetch(url);
  const type = r.headers.get('content-type') ?? '';
  if (!/html|text\/plain/i.test(type)) {
    await r.body?.cancel().catch(() => undefined);
    throw new Error(`Unsupported content type ${type}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = r.body!.getReader();
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  return { url: r.url || url, ...htmlToText(Buffer.concat(chunks).toString('utf8'), maxChars) };
}

/** The assistant's own search server, so it doesn't switch on the influencers' research. */
const ownSearch = () => process.env.ASSISTANT_SEARXNG_URL?.replace(/\/+$/, '') || undefined;

/** Network calls (swapped out in tests). */
export const sourceDeps = {
  fetchPage,
  webSearch: (query: string, count: number) => webSearch(query, count, { anyTime: true, searxngUrl: ownSearch() }),
  canSearch: () => !!ownSearch() || researchConfigured(),
};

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
      console.warn(`[assistant] couldn't read ${url}: ${(e as Error).message}`);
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

export async function readLibraryPages(picked: LibrarySource[]): Promise<SourceText[]> {
  return (await Promise.all(picked.map(readLibrary))).filter((x): x is SourceText => !!x);
}

/** Sites whose pages are mostly not text, or are about people rather than craft. */
const SKIP = ['youtube.com', 'youtu.be', 'pinterest.com', 'facebook.com', 'instagram.com', 'tiktok.com', 'x.com', 'twitter.com', 'linkedin.com', 'amazon.com'];
const skipped = (url: string) => {
  const d = domainOf(url);
  return !/^https?:/i.test(url) || /\.pdf(?:$|\?)/i.test(url) || SKIP.some((x) => d === x || d.endsWith(`.${x}`));
};

/** The best-ranked pages for a search: guilds and trade press first, then the rest of the web in the search engine's order. */
export async function searchWeb(query: string, max = 5): Promise<SourceText[]> {
  if (!query || !sourceDeps.canSearch()) return [];
  const known = new Set(LIBRARY.map((s) => s.url));
  const hits = (await sourceDeps.webSearch(`${query} filmmaking`, 20)).filter((h) => !skipped(h.url) && !known.has(h.url));
  const ranked = [...hits.filter((h) => trustedPublisher(h.url)), ...hits.filter((h) => !trustedPublisher(h.url))].slice(0, max);
  const pages = await Promise.all(
    ranked.map(async (h): Promise<SourceText | null> => {
      const publisher = trustedPublisher(h.url);
      // A trade site's name must not end up on a page that redirected elsewhere.
      const row = await pageText(h.url, (final) => !publisher || !!trustedPublisher(final));
      return row ? { url: h.url, title: (row.title || h.title).slice(0, 200), who: '', publisher: publisher ?? domainOf(h.url), readAt: row.read_at!, text: row.text, ...(publisher ? {} : { web: true }) } : null;
    }),
  );
  return pages.filter((x): x is SourceText => !!x);
}
