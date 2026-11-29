// Sharing screenplays with other members.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deadchat-spshare-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.MEDIA_DIR = path.join(tmp, 'media');
fs.mkdirSync(process.env.MEDIA_DIR, { recursive: true });

/* eslint-disable @typescript-eslint/no-require-imports */
const { runMigrations } = require('../db/migrate') as typeof import('../db/migrate');
const db = (require('../db/connection') as typeof import('../db/connection')).default;
const { signAccessToken, hashPassword } = require('../services/auth') as typeof import('../services/auth');
const { createToken } = require('../services/apiTokens') as typeof import('../services/apiTokens');
/* eslint-enable @typescript-eslint/no-require-imports */

let server: Server;
let base = '';
before(async () => {
  runMigrations();
  const app = (require('../app') as typeof import('../app')).default; // eslint-disable-line @typescript-eslint/no-require-imports
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const mk = (name: string, role = 'user', tabs: string | null = null) => {
  const id = Number(db.prepare('INSERT INTO users (username, email, password_hash, role, tabs) VALUES (?, ?, ?, ?, ?)').run(name, `${name}@t`, hashPassword('x'), role, tabs).lastInsertRowid);
  return { id, auth: `Bearer ${signAccessToken({ id, username: name, role: role as 'user' })}` };
};
const call = async (u: { auth: string }, method: string, path: string, body?: unknown) => {
  const r = await fetch(`${base}${path}`, { method, headers: { Authorization: u.auth, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
};


test('screenplays: owner shares with view or edit; viewers read, editors write, only the owner shares or deletes; shared media opens', async () => {
  const owner = mk('sp_owner');
  const viewer = mk('sp_viewer');
  const editor = mk('sp_editor');
  const stranger = mk('sp_stranger');
  const noTab = mk('sp_notab', 'user', JSON.stringify(['chat']));
  const made = await call(owner, 'POST', '/api/screenplays', { title: 'Shared film' });
  const id = made.body.screenplay.id as number;

  // Who can be added: members with the Screenplay section.
  const members = (await call(owner, 'GET', '/api/screenplays/members')).body.members.map((m: { username: string }) => m.username);
  assert.ok(members.includes('sp_viewer') && !members.includes('sp_owner') && !members.includes('sp_notab'));

  assert.equal((await call(stranger, 'GET', `/api/screenplays/${id}`)).status, 404);
  assert.equal((await call(editor, 'PUT', `/api/screenplays/${id}/shares/${viewer.id}`, { role: 'viewer' })).status, 404, 'not shared yet');
  let d = await call(owner, 'PUT', `/api/screenplays/${id}/shares/${viewer.id}`, { role: 'viewer' });
  assert.equal(d.status, 200);
  d = await call(owner, 'PUT', `/api/screenplays/${id}/shares/${editor.id}`, { role: 'editor' });
  assert.deepEqual(d.body.shares.map((s: { username: string; role: string }) => [s.username, s.role]), [['sp_editor', 'editor'], ['sp_viewer', 'viewer']]);

  // Listed for them, with the owner's name and their role.
  const vlist = (await call(viewer, 'GET', '/api/screenplays')).body.screenplays;
  assert.deepEqual(vlist.map((p: { id: number; role: string; sharedBy: string }) => [p.id, p.role, p.sharedBy]), [[id, 'viewer', 'sp_owner']]);
  assert.equal((await call(owner, 'GET', '/api/screenplays')).body.screenplays[0].sharedWith, 2);

  // Viewer reads, can't write.
  const vget = await call(viewer, 'GET', `/api/screenplays/${id}`);
  assert.equal(vget.body.access, 'viewer');
  const version = vget.body.screenplay.version;
  assert.equal((await call(viewer, 'PUT', `/api/screenplays/${id}`, { version, title: 'Nope' })).status, 403);
  // Editor writes.
  assert.equal((await call(editor, 'PUT', `/api/screenplays/${id}`, { version, title: 'Edited by editor' })).status, 200);
  // Only the owner shares or deletes.
  assert.equal((await call(editor, 'PUT', `/api/screenplays/${id}/shares/${stranger.id}`, { role: 'viewer' })).status, 403);
  assert.equal((await call(editor, 'DELETE', `/api/screenplays/${id}`)).status, 403);

  // The screenplay's media opens for members, not for strangers.
  const mediaId = Number(db.prepare("INSERT INTO media (user_id, type, filename, mime, size_bytes) VALUES (?, 'image', 'sp.png', 'image/png', 3)").run(owner.id).lastInsertRowid);
  fs.writeFileSync(path.join(process.env.MEDIA_DIR!, 'sp.png'), Buffer.from([1, 2, 3]));
  db.prepare("INSERT INTO screenplay_media (screenplay_id, role, target, status, media_id) VALUES (?, 'reference', '', 'ready', ?)").run(id, mediaId);
  const open = async (u: { auth: string }) => (await fetch(`${base}/api/media/${mediaId}`, { headers: { Authorization: u.auth } })).status;
  assert.equal(await open(viewer), 200);
  assert.equal(await open(stranger), 403);

  // A viewer can leave; then it's gone for them.
  assert.deepEqual((await call(viewer, 'DELETE', `/api/screenplays/${id}/shares/${viewer.id}`)).body, { left: true });
  assert.equal((await call(viewer, 'GET', `/api/screenplays/${id}`)).status, 404);
  assert.equal(await open(viewer), 403);
  void noTab;
  void createToken;
});
