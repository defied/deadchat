// The assistant's shop sidebar: real ISBNs, links that pay only with an id, and picks that ignore commission.

import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deadchat-shelf-'));
process.env.DB_PATH = path.join(tmp, 'test.db');

/* eslint-disable @typescript-eslint/no-require-imports */
const { runMigrations } = require('../../../db/migrate') as typeof import('../../../db/migrate');
const db = (require('../../../db/connection') as typeof import('../../../db/connection')).default;
const { TOPICS } = require('./library') as typeof import('./library');
const s = require('./shelf') as typeof import('./shelf');
/* eslint-enable @typescript-eslint/no-require-imports */

before(() => runMigrations());
beforeEach(() => {
  db.prepare("DELETE FROM settings WHERE key LIKE 'shelf.%'").run();
  s.shelfDeps.fetchRatings = async () => ({ docs: [] });
});

test('the catalogue: unique, known topics, valid ISBNs, https pages on the right shop', () => {
  assert.equal(new Set(s.SHELF.map((i) => i.id)).size, s.SHELF.length);
  const host = { librofm: 'libro.fm', masterclass: 'www.masterclass.com', udemy: 'www.udemy.com', bookshop: '' };
  for (const i of s.SHELF) {
    assert.ok(i.topics.length && i.topics.every((t) => TOPICS.includes(t)), i.id);
    if (i.store === 'bookshop') {
      assert.match(i.isbn!, /^97[89]\d{10}$/);
      assert.equal([...i.isbn!].reduce((n, d, at) => n + Number(d) * (at % 2 ? 3 : 1), 0) % 10, 0, i.isbn);
    } else assert.equal(new URL(i.url!).host, host[i.store]);
  }
});

test('links are plain until an id is set, then carry it and are marked paid', () => {
  const urls = () => Object.fromEntries(s.SHELF.map((i) => [i.store, s.shopLink(i, s.getShelfSettings())]));
  assert.ok(Object.values(urls()).every((l) => !l.paid));
  s.updateShelfSettings({ bookshopId: ' 123 ', awinId: '456', udemyLink: 'https://track.example/c?u={url}' });
  const l = urls();
  assert.match(l.bookshop.url, /^https:\/\/bookshop\.org\/a\/123\/97\d{11}$/);
  assert.match(l.librofm.url, /^https:\/\/www\.awin1\.com\/cread\.php\?awinmid=25361&awinaffid=456&ued=https%3A%2F%2Flibro\.fm%2F/);
  assert.match(l.udemy.url, /^https:\/\/track\.example\/c\?u=https%3A%2F%2Fwww\.udemy\.com/);
  assert.deepEqual([l.bookshop.paid, l.librofm.paid, l.udemy.paid, l.masterclass.paid], [true, true, true, false]);
  assert.equal(s.updateShelfSettings({ awinId: '' }).awinId, '');
  assert.equal(s.getShelfSettings().bookshopId, '123', 'the others stay');
});

test('bad ids are refused, and nothing is half saved', () => {
  for (const bad of [{ bookshopId: '1/../x' }, { udemyLink: 'https://a.example/' }, { masterclassLink: 'javascript:{url}' }]) assert.throws(() => s.updateShelfSettings({ awinId: '9', ...bad }));
  assert.equal(s.getShelfSettings().awinId, '');
});

test('picks fit the question, mix kinds, and do not change when links pay', () => {
  const plain = s.pickShelf('How do I light a night interior?', ['lighting']);
  assert.ok(plain.matched);
  assert.equal(plain.items[0].title, 'Painting with Light');
  assert.ok(new Set(plain.items.map((i) => i.kind)).size > 1);
  s.updateShelfSettings({ udemyLink: 'https://t.example/{url}' });
  assert.deepEqual(s.pickShelf('How do I light a night interior?', ['lighting']).items.map((i) => i.id), plain.items.map((i) => i.id));
  assert.equal(s.pickShelf('zzz', []).matched, false);
  assert.ok(s.pickShelf('zzz', []).items.length > 0);
});

test('book ratings: shown with enough readers, refreshed weekly, and a failure keeps the old ones', async () => {
  let n = 0;
  s.shelfDeps.fetchRatings = async () => (n++, { docs: [{ isbn: ['x', '9781879505629'], ratings_average: 4.26, ratings_count: 40 }, { isbn: ['9780941188265'], ratings_average: 5, ratings_count: 1 }] });
  await s.refreshRatings();
  const get = (q: string, t: string) => s.pickShelf(q, [t]).items.find((i) => i.kind === 'book')!.rating;
  assert.deepEqual([get('cutting', 'editing')!.value, get('cutting', 'editing')!.count], [4.3, 40]);
  assert.equal(get('foley', 'sound'), null);
  assert.equal(n, 1);
  const k = "SELECT value FROM settings WHERE key = 'shelf.book_ratings'";
  const old = JSON.parse((db.prepare(k).get() as { value: string }).value);
  db.prepare("UPDATE settings SET value = ? WHERE key = 'shelf.book_ratings'").run(JSON.stringify({ ...old, at: 1, tried: 1 }));
  s.shelfDeps.fetchRatings = async () => (n++, Promise.reject(new Error('down')));
  await s.refreshRatings();
  await s.refreshRatings();
  assert.equal(n, 2, 'not retried at once');
  assert.equal(get('cutting', 'editing')!.count, 40);
});
