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
let wss: { close: () => void };
before(async () => {
  runMigrations();
  const app = (require('../app') as typeof import('../app')).default; // eslint-disable-line @typescript-eslint/no-require-imports
  server = app.listen(0);
  wss = (require('../ws') as typeof import('../ws')).createWebSocketServer(server); // eslint-disable-line @typescript-eslint/no-require-imports
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  wss.close();
  server.close();
});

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

test('screenplay comments: editors and the owner comment and resolve; viewers only read; authors edit; authors or the owner delete', async () => {
  const owner = mk('cm_owner');
  const editor = mk('cm_editor');
  const viewer = mk('cm_viewer');
  const id = (await call(owner, 'POST', '/api/screenplays', { title: 'Comments' })).body.screenplay.id as number;
  await call(owner, 'PUT', `/api/screenplays/${id}/shares/${editor.id}`, { role: 'editor' });
  await call(owner, 'PUT', `/api/screenplays/${id}/shares/${viewer.id}`, { role: 'viewer' });

  const made = await call(editor, 'POST', `/api/screenplays/${id}/comments`, { tab: 'script', field: 'el:abc', label: 'Scene 1 · Action', quote: 'rain', start: 4, end: 8, body: 'More rain?' });
  assert.equal(made.status, 200);
  const thread = made.body.comment.id as number;
  assert.equal((await call(viewer, 'POST', `/api/screenplays/${id}/comments`, { field: 'el:abc', body: 'Me too' })).status, 403);
  assert.equal((await call(editor, 'POST', `/api/screenplays/${id}/comments`, { body: 'No highlight' })).status, 400);

  // Resolve, then a reply reopens it.
  await call(owner, 'PATCH', `/api/screenplays/${id}/comments/${thread}`, { resolved: true });
  let list = (await call(viewer, 'GET', `/api/screenplays/${id}/comments`)).body.comments;
  assert.equal(list[0].resolvedBy, 'cm_owner');
  list = (await call(owner, 'POST', `/api/screenplays/${id}/comments`, { parentId: thread, body: 'Yes, heavier' })).body.comments;
  assert.equal(list.length, 2);
  assert.equal(list[0].resolvedAt, null);
  assert.equal(list[1].field, 'el:abc');

  // Only the author edits; the owner can delete anyone's (with its replies).
  assert.equal((await call(owner, 'PATCH', `/api/screenplays/${id}/comments/${thread}`, { body: 'Hijack' })).status, 403);
  assert.equal((await call(editor, 'PATCH', `/api/screenplays/${id}/comments/${thread}`, { body: 'More rain, please' })).body.comments[0].body, 'More rain, please');
  const reply = list[1].id as number;
  assert.equal((await call(editor, 'DELETE', `/api/screenplays/${id}/comments/${reply}`)).status, 403);
  assert.deepEqual((await call(owner, 'DELETE', `/api/screenplays/${id}/comments/${thread}`)).body.comments, []);
});

test('screenplay rooms: who is here, and saves reach everyone else', async () => {
  const { WebSocket } = await import('ws');
  const owner = mk('rm_owner');
  const editor = mk('rm_editor');
  const stranger = mk('rm_stranger');
  const id = (await call(owner, 'POST', '/api/screenplays', { title: 'Rooms' })).body.screenplay.id as number;
  await call(owner, 'PUT', `/api/screenplays/${id}/shares/${editor.id}`, { role: 'editor' });
  const open = async (u: { auth: string }) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${encodeURIComponent(u.auth.slice(7))}`);
    const got: Array<Record<string, unknown>> = [];
    ws.on('message', (m) => got.push(JSON.parse(String(m))));
    await new Promise((r) => ws.once('open', r));
    const wait = async (pred: (m: Record<string, unknown>) => boolean) => {
      for (let i = 0; i < 50; i++) {
        const hit = got.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error('timed out');
    };
    return { ws, got, wait };
  };
  const a = await open(owner);
  const b = await open(editor);
  const c = await open(stranger);
  a.ws.send(JSON.stringify({ type: 'sp:join', id, clientId: 'a1', tab: 'script' }));
  b.ws.send(JSON.stringify({ type: 'sp:join', id, clientId: 'b1', tab: 'characters' }));
  c.ws.send(JSON.stringify({ type: 'sp:join', id, clientId: 'c1', tab: 'script' }));
  await c.wait((m) => m.type === 'sp:denied');
  const seen = await a.wait((m) => m.type === 'sp:presence' && (m.people as unknown[]).length === 2);
  assert.deepEqual((seen.people as Array<{ username: string }>).map((p) => p.username).sort(), ['rm_editor', 'rm_owner']);
  b.ws.send(JSON.stringify({ type: 'sp:where', id, clientId: 'b1', tab: 'characters', field: 'char:k1:backstory' }));
  await a.wait((m) => m.type === 'sp:presence' && (m.people as Array<{ field: string | null }>).some((p) => p.field === 'char:k1:backstory'));

  const v = (await call(owner, 'GET', `/api/screenplays/${id}`)).body.screenplay.version;
  await call(owner, 'PUT', `/api/screenplays/${id}`, { version: v, title: 'Rooms 2' });
  const changed = await b.wait((m) => m.type === 'sp:changed');
  assert.equal(changed.version, v + 1);
  assert.ok(!c.got.some((m) => m.type === 'sp:changed'), 'strangers hear nothing');
  b.ws.close();
  await a.wait((m) => m.type === 'sp:presence' && (m.people as unknown[]).length === 1);
  a.ws.close();
  c.ws.close();
});

test('the assistant: a viewer has their own private chat; only admins read the ideas, in the app or with a token', async () => {
  const owner = mk('as-owner');
  const viewer = mk('as-viewer');
  const stranger = mk('as-stranger');
  const admin = mk('as-admin', 'admin');
  const { body } = await call(owner, 'POST', '/api/screenplays', { title: 'Night Bus' });
  const id = body.screenplay.id as number;
  await call(owner, 'PUT', `/api/screenplays/${id}/shares/${viewer.id}`, { access: 'viewer' });

  const asked = await call(viewer, 'POST', `/api/screenplays/${id}/assistant?tab=script`, { text: 'Generate an image of a bus' });
  assert.equal(asked.status, 200);
  assert.equal(asked.body.messages.length, 2);
  assert.equal(asked.body.messages[1].role, 'assistant');
  assert.equal((await call(owner, 'GET', `/api/screenplays/${id}/assistant`)).body.messages.length, 0);
  assert.equal((await call(stranger, 'GET', `/api/screenplays/${id}/assistant`)).status, 404);
  assert.equal((await call(viewer, 'POST', `/api/screenplays/${id}/assistant/feedback`, { body: 'Bigger type', tab: 'script' })).status, 200);

  assert.equal((await call(viewer, 'GET', '/api/screenplays/feedback')).status, 403);
  assert.equal((await call(viewer, 'PATCH', '/api/screenplays/feedback/1', { status: 'done' })).status, 403);
  const ideas = await call(admin, 'GET', '/api/screenplays/feedback?status=new');
  assert.equal(ideas.body.feedback[0].body, 'Bigger type');
  const token = (u: { id: number }) => ({ auth: `Bearer ${createToken(u.id, 't').token}` });
  assert.equal((await call(token(viewer), 'GET', '/v1/screenplay-feedback')).status, 403);
  const viaApi = await call(token(admin), 'PATCH', `/v1/screenplay-feedback/${ideas.body.feedback[0].id}`, { status: 'planned' });
  assert.equal(viaApi.body.feedback.status, 'planned');
  assert.equal((await call(token(admin), 'GET', '/v1/screenplay-feedback?status=bogus')).status, 400);
});
