// Bringing a shot example in from the web: a direct image or video link, a
// page that names one (og:video / og:image), or a video site that yt-dlp can
// read. Every address is checked before it's fetched, redirects included, so a
// link can't reach the server's own network.

import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const MAX_EXAMPLE_BYTES = 200 * 1024 * 1024;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

export interface Fetched {
  /** A temp file holding the download; the caller moves or removes it. */
  tmpPath: string;
  mime: string;
  filename: string;
}

export class LinkError extends Error {
  status = 400;
}

/** Private, loopback, link-local and other non-public addresses. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped) return isPrivateAddress(mapped[1]);
    return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
  }
  return true;
}

export const lookupDeps = { lookup: (host: string) => dns.lookup(host, { all: true, verbatim: true }) };

/** Throws unless the URL is http(s) on a public address. */
export async function checkPublicUrl(raw: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new LinkError('That isn’t a web address. Paste a link that starts with https://');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new LinkError('Only http and https links can be used');
  if (u.username || u.password) throw new LinkError('Links with a user name or password can’t be used');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await lookupDeps.lookup(host).catch(() => []);
  if (!addrs.length) throw new LinkError(`Couldn’t find ${u.hostname}`);
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new LinkError('That link points inside a private network');
  return u;
}

/** fetch, following up to five redirects, each checked. */
export async function publicFetch(url: string): Promise<Response> {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    const u = await checkPublicUrl(current);
    const r = await fetch(u, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DeadChat shot example)', Accept: 'image/*,video/*,text/html;q=0.8,*/*;q=0.5' },
    });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      current = new URL(r.headers.get('location')!, u).toString();
      continue;
    }
    if (!r.ok) throw new LinkError(`The link answered ${r.status}`);
    return r;
  }
  throw new LinkError('The link redirects too many times');
}

const MEDIA = /^(image\/(png|jpe?g|webp|gif)|video\/(mp4|webm|quicktime))$/;

async function saveBody(r: Response, mime: string, name: string): Promise<Fetched> {
  const len = Number(r.headers.get('content-length') ?? 0);
  if (len > MAX_EXAMPLE_BYTES) throw new LinkError('That file is over 200 MB');
  const tmpPath = path.join(os.tmpdir(), `example-${randomUUID()}`);
  const out = fs.createWriteStream(tmpPath);
  let size = 0;
  try {
    const reader = r.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_EXAMPLE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new LinkError('That file is over 200 MB');
      }
      if (!out.write(value)) await new Promise<void>((res) => out.once('drain', () => res()));
    }
  } catch (e) {
    out.destroy();
    fs.rmSync(tmpPath, { force: true });
    throw e;
  }
  await new Promise<void>((res, rej) => out.end((err?: Error | null) => (err ? rej(err) : res())));
  return { tmpPath, mime, filename: name };
}

function nameFrom(u: string, mime: string): string {
  const base = path.basename(new URL(u).pathname) || 'example';
  return path.extname(base) ? base.slice(0, 120) : `${base.slice(0, 100)}.${mime.split('/')[1].replace('quicktime', 'mov').replace('jpeg', 'jpg')}`;
}

/** og:video / og:image (and twitter:image) from a page's HTML. */
export function pageMedia(html: string, base: string): string[] {
  const out: string[] = [];
  const re = /<meta\s+[^>]*>/gi;
  const want = ['og:video:secure_url', 'og:video:url', 'og:video', 'og:image:secure_url', 'og:image', 'twitter:image'];
  const found = new Map<string, string>();
  for (const tag of html.match(re) ?? []) {
    const key = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    const val = /content\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (key && val && want.includes(key) && !found.has(key)) found.set(key, val.replace(/&amp;/g, '&'));
  }
  for (const k of want) {
    const v = found.get(k);
    if (!v) continue;
    try {
      out.push(new URL(v, base).toString());
    } catch {
      /* skip */
    }
  }
  return [...new Set(out)];
}

export const ytDlpDeps = {
  run: (args: string[]) =>
    new Promise<void>((resolve, reject) =>
      execFile('yt-dlp', args, { timeout: 5 * 60_000 }, (err, _out, stderr) => (err ? reject(new Error((stderr || err.message).toString().trim().split('\n').pop() || 'yt-dlp failed')) : resolve())),
    ),
};

/** A video page (YouTube, Vimeo…) through yt-dlp, when it's installed. */
async function viaYtDlp(url: string): Promise<Fetched | null> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'example-yt-'));
  try {
    await ytDlpDeps.run([
      '--no-playlist',
      '--no-progress',
      '--max-filesize', '200M',
      '-f', 'best[ext=mp4][height<=1080]/best[height<=1080]/best',
      '-o', path.join(dir, 'clip.%(ext)s'),
      '--', url,
    ]);
    const file = fs.readdirSync(dir).find((f) => /^clip\./.test(f));
    if (!file) return null;
    const ext = path.extname(file).slice(1).toLowerCase();
    const mime = ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4';
    const tmpPath = path.join(os.tmpdir(), `example-${randomUUID()}`);
    fs.renameSync(path.join(dir, file), tmpPath);
    return { tmpPath, mime, filename: `clip.${ext}` };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; // not installed
    throw new LinkError(`Couldn’t download the video: ${(e as Error).message}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Download the image or video a link points to (directly, or from the page it opens). */
export async function fetchExample(url: string): Promise<Fetched> {
  const r = await publicFetch(url);
  const mime = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (MEDIA.test(mime)) return saveBody(r, mime === 'image/jpg' ? 'image/jpeg' : mime, nameFrom(r.url || url, mime));
  if (mime !== 'text/html' && mime !== 'application/xhtml+xml') {
    await r.body?.cancel().catch(() => {});
    throw new LinkError('That link isn’t an image or a video (JPG, PNG, WebP, GIF, MP4, WebM or MOV)');
  }
  const html = (await r.text()).slice(0, MAX_PAGE_BYTES);
  // A video page: the clip itself, when yt-dlp is there to get it.
  const viaYt = await viaYtDlp((await checkPublicUrl(url)).toString());
  if (viaYt) return viaYt;
  for (const m of pageMedia(html, r.url || url)) {
    try {
      const inner = await publicFetch(m);
      const im = (inner.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (MEDIA.test(im)) return saveBody(inner, im, nameFrom(inner.url || m, im));
      await inner.body?.cancel().catch(() => {});
    } catch (e) {
      if (e instanceof LinkError && /private network/.test(e.message)) throw e;
    }
  }
  throw new LinkError('Couldn’t find an image or video on that page. Link to the file itself, or download it and drop it here.');
}
