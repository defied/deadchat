import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pruneCache, touch } from './cache';

const HOUR = 3_600_000;

/** A cache of 100-byte files, each last used the given number of hours ago. */
function cache(ages: Record<string, number>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ufo-cache-'));
  for (const [name, hours] of Object.entries(ages)) {
    const f = path.join(dir, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, Buffer.alloc(100));
    const t = new Date(Date.now() - hours * HOUR);
    fs.utimesSync(f, t, t);
  }
  return dir;
}
const left = (dir: string) =>
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort();

test('pruneCache: under the limit, without a limit, or with no folder, nothing is deleted', async () => {
  const dir = cache({ 'pages/1/1.png': 5, 'pages/1/2.png': 4 });
  assert.deepEqual(await pruneCache(dir, 200), { files: 0, bytes: 0 });
  assert.deepEqual(await pruneCache(dir, 0), { files: 0, bytes: 0 });
  assert.deepEqual(await pruneCache(path.join(dir, 'missing'), 100), { files: 0, bytes: 0 });
  assert.equal(left(dir).length, 2);
});

test('pruneCache: deletes the least recently used files, down to 10% below the limit', async () => {
  const dir = cache({ 'pages/1/a.png': 5, 'pages/2/b.png': 4, 'frames/3/c.jpg': 3, 'pages/4/d.png': 2 });
  assert.deepEqual(await pruneCache(dir, 300), { files: 2, bytes: 200 });
  assert.deepEqual(left(dir), ['c.jpg', 'd.png']);
});

test('pruneCache: keeps files in use, even over the limit', async () => {
  const dir = cache({ 'pages/1/old.png': 5, 'pages/1/new.png': 0, 'pages/2/viewed.png': 6 });
  await touch(path.join(dir, 'pages/2/viewed.png'));
  await pruneCache(dir, 50);
  assert.deepEqual(left(dir), ['new.png', 'viewed.png']);
});
