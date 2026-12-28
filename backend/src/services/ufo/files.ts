// Files on disk: walking the data folder, telling kinds apart, hashing, and turning document pages
// into text and images. Uses poppler (pdfinfo, pdftotext, pdftoppm) and ffmpeg/ffprobe.

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import sharp from 'sharp';
import { touch } from './cache';
import { cachePath, dataPath, ufoConfig } from './config';

const run = promisify(execFile);
const BIG = { maxBuffer: 256 * 1024 * 1024 };

export type Kind = 'pdf' | 'image' | 'video' | 'audio' | 'text' | 'other';

const EXT: Record<string, Kind> = {
  '.pdf': 'pdf',
  '.jpg': 'image', '.jpeg': 'image', '.png': 'image', '.tif': 'image', '.tiff': 'image', '.gif': 'image', '.webp': 'image', '.bmp': 'image',
  '.mp4': 'video', '.mov': 'video', '.m4v': 'video', '.avi': 'video', '.mkv': 'video', '.webm': 'video', '.mpg': 'video', '.mpeg': 'video', '.wmv': 'video',
  '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio', '.flac': 'audio', '.ogg': 'audio',
  '.txt': 'text', '.md': 'text', '.csv': 'text', '.json': 'text', '.xml': 'text', '.html': 'text', '.htm': 'text',
};

export function kindOf(file: string): Kind {
  return EXT[path.extname(file).toLowerCase()] ?? 'other';
}

/**
 * A readable collection name from where the file sits, e.g. "war.gov/release-09/x.pdf" →
 * "war.gov release-09", "nara/rg-615/…" → "nara rg-615". The first two folders are enough to
 * tell batches and record groups apart.
 */
export function collectionOf(rel: string): string | null {
  const parts = rel.split(/[\\/]/).slice(0, -1).filter(Boolean);
  return parts.length ? parts.slice(0, 2).join(' ') : null;
}

export interface FoundFile {
  rel: string;
  bytes: number;
  mtime: Date;
}

/** Every file under the data folder (hidden files, partial downloads and archives skipped). */
export async function* walk(root = ufoConfig.dataDir): AsyncGenerator<FoundFile> {
  const base = path.resolve(root);
  const stack = [base];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        stack.push(full);
      } else if (e.isFile() && !/\.(part|crdownload|tmp|zip|7z|tar|gz)$/i.test(e.name)) {
        const st = await fs.promises.stat(full).catch(() => null);
        if (st) yield { rel: path.relative(base, full), bytes: st.size, mtime: st.mtime };
      }
    }
  }
}

/** Archives are skipped by walk(): count them so the UI can say "extract these first". */
export async function countArchives(root = ufoConfig.dataDir): Promise<number> {
  let n = 0;
  const stack = [path.resolve(root)];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [] as fs.Dirent[])) {
      if (e.isDirectory() && !e.name.startsWith('.')) stack.push(path.join(dir, e.name));
      else if (/\.(zip|7z|tar|gz)$/i.test(e.name)) n++;
    }
  }
  return n;
}

export function sha256(rel: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(dataPath(rel), { highWaterMark: 4 * 1024 * 1024 })
      .on('data', (b) => h.update(b))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

/** Number of pages: PDF via pdfinfo, multi-page TIFF via sharp, other images 1. */
export async function pageCount(rel: string, kind: Kind): Promise<number> {
  const file = dataPath(rel);
  if (kind === 'pdf') {
    const { stdout } = await run('pdfinfo', [file], BIG);
    const m = stdout.match(/^Pages:\s+(\d+)/m);
    if (!m) throw new Error('pdfinfo found no page count');
    return parseInt(m[1]);
  }
  if (kind === 'image') {
    const meta = await sharp(file, { limitInputPixels: false }).metadata();
    return meta.pages ?? 1;
  }
  return kind === 'text' ? 1 : 0;
}

/** The text a PDF page already carries (born-digital or previously OCR'd), if any. */
export async function pdfTextLayer(rel: string, page: number): Promise<string> {
  const { stdout } = await run('pdftotext', ['-f', String(page), '-l', String(page), '-layout', dataPath(rel), '-'], BIG);
  return stdout.replace(/\f/g, '').trim();
}

/** A plain-text file's content (only page 1). */
export async function textFile(rel: string): Promise<string> {
  const buf = await fs.promises.readFile(dataPath(rel));
  return buf.subarray(0, 2_000_000).toString('utf8');
}

/**
 * A page as a PNG, cached. PDFs are rendered with pdftoppm; images are converted with sharp
 * (one page of a multi-page TIFF). Long sides are capped so vision models get a sensible size.
 */
export async function pageImage(sourceId: number, rel: string, kind: Kind, page: number, maxSide = 2000): Promise<string> {
  const out = cachePath('pages', String(sourceId), `${page}.png`);
  if (fs.existsSync(out)) {
    await touch(out);
    return out;
  }
  await fs.promises.mkdir(path.dirname(out), { recursive: true });
  const tmp = `${out}.tmp-${process.pid}`;
  if (kind === 'pdf') {
    const prefix = `${tmp}-r`;
    await run('pdftoppm', ['-f', String(page), '-l', String(page), '-r', String(ufoConfig.ocrDpi), '-png', '-singlefile', dataPath(rel), prefix], BIG);
    await sharp(`${prefix}.png`).resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true }).png().toFile(tmp);
    await fs.promises.unlink(`${prefix}.png`).catch(() => undefined);
  } else if (kind === 'image') {
    await sharp(dataPath(rel), { page: page - 1, limitInputPixels: false })
      .rotate()
      .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
      .png()
      .toFile(tmp);
  } else {
    throw new Error(`no page images for ${kind} files`);
  }
  await fs.promises.rename(tmp, out);
  return out;
}

/** Base64 JPEG of an image file, scaled down for a model. */
export async function forModel(file: string, maxSide = 1600): Promise<string> {
  const b = await sharp(file).resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  return b.toString('base64');
}

export interface VideoInfo {
  durationS: number | null;
  fps: number | null;
  width: number | null;
  height: number | null;
  hasVideo: boolean;
}

export async function probe(rel: string): Promise<VideoInfo> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', dataPath(rel)], BIG);
  const j = JSON.parse(stdout) as {
    streams?: Array<{ codec_type?: string; width?: number; height?: number; avg_frame_rate?: string }>;
    format?: { duration?: string };
  };
  const v = j.streams?.find((s) => s.codec_type === 'video');
  const [n, d] = (v?.avg_frame_rate ?? '0/1').split('/').map(Number);
  return {
    durationS: j.format?.duration ? Number(j.format.duration) : null,
    fps: d ? n / d : null,
    width: v?.width ?? null,
    height: v?.height ?? null,
    hasVideo: !!v,
  };
}

/** `n` evenly spaced frames from a video, as cached JPEG files. */
export async function videoFrames(sourceId: number, rel: string, durationS: number, n = 4): Promise<string[]> {
  const dir = cachePath('frames', String(sourceId));
  await fs.promises.mkdir(dir, { recursive: true });
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const t = durationS > 0 ? (durationS * (i + 0.5)) / n : 0;
    const f = path.join(dir, `${i}.jpg`);
    if (!fs.existsSync(f)) {
      await run('ffmpeg', ['-v', 'error', '-ss', t.toFixed(2), '-i', dataPath(rel), '-frames:v', '1', '-vf', 'scale=1280:-2', '-q:v', '3', '-y', f], BIG);
    } else {
      await touch(f);
    }
    if (fs.existsSync(f)) out.push(f);
  }
  return out;
}
