// Keeps the cache of rendered pages and video frames under a size limit. Everything in it can be
// rendered again from the original files, so the least recently used images are simply deleted.

import fs from 'fs';
import path from 'path';
import { ufoConfig } from './config';

/** Files used this recently are never deleted: something may still be writing or reading them. */
const KEEP_RECENT_MS = 10 * 60_000;
const PRUNE_EVERY_MS = 10 * 60_000;

/** Marks a cached file as just used, so pruning takes others first. */
export async function touch(file: string): Promise<void> {
  const now = new Date();
  await fs.promises.utimes(file, now, now).catch(() => undefined);
}

/** Deletes the least recently used files under `dir` until it is 10% below `maxBytes`. Does nothing while under the limit. */
export async function pruneCache(dir: string, maxBytes: number, now = Date.now()): Promise<{ files: number; bytes: number }> {
  const freed = { files: 0, bytes: 0 };
  if (!(maxBytes > 0)) return freed;
  const entries = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const found: Array<{ file: string; size: number; used: number }> = [];
  let total = 0;
  for (const e of entries) {
    if (!e.isFile()) continue;
    const file = path.join(e.parentPath, e.name);
    const s = await fs.promises.stat(file).catch(() => null);
    if (!s) continue;
    total += s.size;
    found.push({ file, size: s.size, used: s.mtimeMs });
  }
  if (total <= maxBytes) return freed;
  const target = maxBytes * 0.9;
  found.sort((a, b) => a.used - b.used);
  for (const f of found) {
    if (total <= target || now - f.used < KEEP_RECENT_MS) break;
    await fs.promises.rm(f.file, { force: true });
    total -= f.size;
    freed.files++;
    freed.bytes += f.size;
  }
  return freed;
}

/** Prunes now and then every ten minutes. */
export function startCachePruning(): void {
  let busy = false;
  const run = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      const r = await pruneCache(ufoConfig.cacheDir, ufoConfig.cacheMaxBytes);
      if (r.files) console.log(`[ufo] cache over its limit: deleted ${r.files} file(s), ${(r.bytes / 1024 ** 3).toFixed(1)} GiB`);
    } catch (e) {
      console.warn('[ufo] could not prune the cache:', (e as Error).message);
    } finally {
      busy = false;
    }
  };
  void run();
  setInterval(() => void run(), PRUNE_EVERY_MS).unref();
}
