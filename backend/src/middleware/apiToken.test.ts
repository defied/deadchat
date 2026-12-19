// The UFO worker's internal gateway token: accepted only when it matches exactly.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deadchat-apitoken-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.MEDIA_DIR = path.join(tmp, 'media');
const INTERNAL = `dc_internal_${'ab'.repeat(32)}`;
process.env.UFO_GATEWAY_TOKEN = INTERNAL;

/* eslint-disable @typescript-eslint/no-require-imports */
let server: Server;
let base = '';
before(async () => {
  (require('../db/migrate') as typeof import('../db/migrate')).runMigrations();
  const db = (require('../db/connection') as typeof import('../db/connection')).default;
  db.prepare("INSERT INTO users (username, email, password_hash, role) VALUES ('root', 'r@t', 'x', 'admin')").run();
  server = (require('../app') as typeof import('../app')).default.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());
/* eslint-enable @typescript-eslint/no-require-imports */

const call = (token: string) => fetch(`${base}/api/version`, { headers: { Authorization: `Bearer ${token}` } });

test('internal token signs in; near misses and other dc_internal_ tokens do not', async () => {
  const ok = await call(INTERNAL);
  assert.notEqual(ok.status, 401); // reaches the upstream (which isn't running in tests)
  assert.notEqual(ok.status, 403);
  assert.equal((await call(`${INTERNAL.slice(0, -1)}c`)).status, 401);
  assert.equal((await call('dc_internal_short')).status, 401);
  assert.equal((await call('dc_live_nope')).status, 401);
});

test('a weak configured value is never accepted', async () => {
  process.env.UFO_GATEWAY_TOKEN = 'dc_internal_x';
  try {
    assert.equal((await call('dc_internal_x')).status, 401);
  } finally {
    process.env.UFO_GATEWAY_TOKEN = INTERNAL;
  }
});
