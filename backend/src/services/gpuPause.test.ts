// Pausing a machine: its work stops, its models unload, new work waits, and everything carries on
// after a resume. Two fake machines (127.0.0.2 = PC with Ollama and ComfyUI, 127.0.0.3 = Mac).

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import type { AddressInfo } from 'net';
import WebSocket from 'ws';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deadchat-pause-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.MEDIA_DIR = path.join(tmp, 'media');
const INTERNAL = `dc_internal_${'ef'.repeat(32)}`;
process.env.UFO_GATEWAY_TOKEN = INTERNAL;

const MODEL = 'qwen3.8:27b';
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => unknown, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) assert.fail(`timed out waiting for: ${what}`);
    await tick();
  }
}

/** An Ollama that starts a reply and only finishes it while `finish` is on. */
function fakeOllama(name: string) {
  const f = { server: http.createServer(), finish: true, loaded: new Set<string>(), chats: 0, hungUp: 0, unloads: [] as string[] };
  f.server.on('request', (req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const b = raw ? JSON.parse(raw) : {};
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: MODEL, digest: 'd', size: 1 }] }));
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['completion'] }));
      if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [...f.loaded].map((n) => ({ name: n })) }));
      if (req.url === '/api/generate' && b.keep_alive === 0) {
        f.loaded.delete(b.model);
        f.unloads.push(b.model);
        return res.end('{}');
      }
      if (req.url === '/api/chat') {
        f.chats++;
        f.loaded.add(b.model);
        let ended = false;
        res.on('close', () => { if (!ended) f.hungUp++; });
        if (b.stream) res.write(JSON.stringify({ model: b.model, message: { content: `half-${name}` }, done: false }) + '\n');
        const t = setInterval(() => {
          if (res.destroyed) return clearInterval(t);
          if (!f.finish) return;
          clearInterval(t);
          ended = true;
          res.end(JSON.stringify({ model: b.model, message: { content: b.stream ? '-done' : `whole-${name}` }, done: true, eval_count: 1 }) + '\n');
        }, 10);
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return f;
}

/** A ComfyUI with one other person's prompt in its queue. */
function fakeComfy() {
  const f = { server: http.createServer(), finish: true, prompts: 0, running: null as string | null, interrupts: 0, freed: 0, deleted: [] as string[] };
  f.server.on('request', (req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = req.url!;
      if (url === '/prompt') {
        f.running = `p${++f.prompts}`;
        return res.end(JSON.stringify({ prompt_id: f.running }));
      }
      if (url.startsWith('/history/')) {
        const id = url.split('/')[2];
        if (!f.finish || id !== f.running) return res.end('{}');
        return res.end(JSON.stringify({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { 9: { images: [{ filename: 'a.png', type: 'output', subfolder: '' }] } } } }));
      }
      if (url === '/queue' && req.method === 'POST') {
        f.deleted.push(...JSON.parse(raw).delete);
        return res.end('{}');
      }
      if (url === '/queue') return res.end(JSON.stringify({ queue_running: f.running ? [[0, f.running]] : [], queue_pending: [] }));
      if (url === '/interrupt') {
        f.interrupts++;
        f.running = null;
        return res.end('{}');
      }
      if (url === '/free') {
        f.freed++;
        return res.end('{}');
      }
      if (url.startsWith('/view')) return res.end('png');
      if (url === '/system_stats') return res.end(JSON.stringify({ devices: [{ name: 'fake', vram_total: 100, vram_free: 90 }] }));
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return f;
}

const pc = fakeOllama('pc');
const mac = fakeOllama('mac');
const comfy = fakeComfy();
let app: http.Server;
let base = '';
let adminToken = '';
let userToken = '';

/* eslint-disable @typescript-eslint/no-require-imports */
let P: typeof import('./gpuPauseState');
let G: typeof import('./gpuPause');
let db: typeof import('../db/connection').default;

before(async () => {
  const listen = (s: http.Server, host: string) => new Promise<string>((r) => s.listen(0, host, () => r(`http://${host}:${(s.address() as AddressInfo).port}`)));
  const pcUrl = await listen(pc.server, '127.0.0.2');
  const macUrl = await listen(mac.server, '127.0.0.3');
  process.env.COMFYUI_URL = await listen(comfy.server, '127.0.0.2');
  process.env.TTS_URL = 'http://127.0.0.2:9';
  process.env.OLLAMA_URL = pcUrl;
  process.env.OLLAMA_MODEL = MODEL;
  process.env.OLLAMA_BACKENDS = `gpu-box=${pcUrl},mac=${macUrl}`;
  (require('../db/migrate') as typeof import('../db/migrate')).runMigrations();
  db = (require('../db/connection') as typeof import('../db/connection')).default;
  db.prepare("INSERT INTO users (username, email, password_hash, role) VALUES ('root', 'r@t', 'x', 'admin'), ('sam', 's@t', 'x', 'user')").run();
  const { signAccessToken } = require('./auth') as typeof import('./auth');
  const user = (name: string) => db.prepare('SELECT * FROM users WHERE username = ?').get(name) as { id: number; username: string; role: string };
  adminToken = signAccessToken(user('root'));
  userToken = signAccessToken(user('sam'));
  P = require('./gpuPauseState');
  G = require('./gpuPause');
  Object.assign(G.timing, { settleMs: 2000, sweepEveryMs: 20, sweepForMs: 1000 });
  const backends = require('./ollamaBackends') as typeof import('./ollamaBackends');
  backends.startBackendMonitor(() => null);
  await until('both backends probed', () => backends.listBackends().every((b) => b.models));
  app = http.createServer((require('../app') as typeof import('../app')).default);
  (require('../ws/index') as typeof import('../ws/index')).createWebSocketServer(app);
  base = await listen(app, '127.0.0.1');
});
/* eslint-enable @typescript-eslint/no-require-imports */

after(() => {
  for (const s of [app, pc.server, mac.server, comfy.server]) {
    s?.closeAllConnections();
    s?.close();
  }
  setTimeout(() => process.exit(), 200).unref();
});

beforeEach(() => {
  G.resumeEndpoint('gpu-box');
  G.resumeEndpoint('mac');
  Object.assign(pc, { finish: true, chats: 0, hungUp: 0, unloads: [] });
  Object.assign(mac, { finish: true, chats: 0 });
  Object.assign(comfy, { finish: true, prompts: 0, running: null, interrupts: 0, freed: 0, deleted: [] });
});

const api = (method: string, url: string, body?: unknown, token = adminToken) =>
  fetch(`${base}${url}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const pause = (id: string, paused = true) => api('PUT', `/api/gpu-pause/${id}`, { paused });

test('machines are grouped by host and named PC and Mac; only admins can pause', async () => {
  const { endpoints } = (await (await api('GET', '/api/gpu-pause')).json()) as { endpoints: Array<Record<string, unknown>> };
  assert.deepEqual(endpoints.map((e) => [e.id, e.label, e.paused]), [['gpu-box', 'PC', false], ['mac', 'Mac', false]]);
  assert.deepEqual(endpoints[0].services, ['Ollama', 'ComfyUI', 'Speech', 'Medical models']);
  assert.equal((await api('PUT', '/api/gpu-pause/gpu-box', { paused: true }, userToken)).status, 403);
  assert.equal((await api('PUT', '/api/gpu-pause/nope', { paused: true })).status, 404);
  const seen = (await (await api('GET', '/api/gpu-pause', undefined, userToken)).json()) as { endpoints: Array<Record<string, unknown>> };
  assert.equal(seen.endpoints[0].host, undefined);
});

test('pausing cuts off a running call and unloads; the call runs again after the resume', async () => {
  const { llmJson } = await import('./influencers/llm');
  pc.finish = false;
  const reply = llmJson('s', 'u').catch((e: Error) => e.message);
  await until('call started', () => pc.chats === 1);
  assert.equal((await pause('gpu-box')).status, 200);
  await until('call cut off', () => pc.hungUp === 1);
  assert.deepEqual([...pc.loaded], []);
  assert.ok(comfy.freed > 0);
  pc.finish = true;
  await tick(100);
  assert.equal(pc.chats, 1, 'nothing is sent while paused');
  await pause('gpu-box', false);
  assert.equal(await reply, 'The model did not return JSON'); // it got the fake's (non-JSON) answer
  assert.equal(pc.chats, 2);
});

test("the caller's time limit starts after the resume", async () => {
  await pause('gpu-box');
  const r = P.gpuFetch(`${process.env.OLLAMA_URL}/api/chat`, { method: 'POST', body: JSON.stringify({ model: MODEL }) }, { timeoutMs: 150 });
  await tick(400);
  await pause('gpu-box', false);
  assert.equal((await r).status, 200);
});

test('pausing the PC leaves the Mac working', async () => {
  await pause('gpu-box');
  const r = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTERNAL}`, 'Content-Type': 'application/json', 'X-DeadChat-Backend': 'mac' },
    body: JSON.stringify({ model: MODEL, messages: [], stream: false }),
  });
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as { message: { content: string } }).message.content, 'whole-mac');
});

test('API clients get a retryable 503, batch or not, and nothing reaches the machine', async () => {
  await pause('gpu-box');
  for (const extra of [{}, { 'X-DeadChat-Priority': 'batch' }] as Array<Record<string, string>>) {
    const r = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${INTERNAL}`, 'Content-Type': 'application/json', 'X-DeadChat-Backend': 'gpu-box', ...extra },
      body: JSON.stringify({ model: MODEL, messages: [], stream: false }),
    });
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('retry-after'), '60');
    assert.equal(((await r.json()) as { code: string }).code, 'gpu_paused');
  }
  const claude = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTERNAL}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(claude.status, 503);
  assert.equal(((await claude.json()) as { error: { type: string } }).error.type, 'overloaded_error');
  assert.equal(pc.chats, 0);
});

test('pages that wait for a model answer 503 gpu_paused before doing anything', async () => {
  await pause('gpu-box');
  const r = await api('POST', '/api/generate/refine', { prompt: 'a cat' });
  assert.equal(r.status, 503);
  assert.equal(((await r.json()) as { code: string }).code, 'gpu_paused');
  await pause('gpu-box', false);
  assert.equal((await api('POST', '/api/generate/refine', { prompt: 'a cat' })).status, 200);
});

async function chatSocket(sessionBackend = 'gpu-box') {
  const id = Number(db.prepare("INSERT INTO sessions (user_id, title, model, backend) VALUES ((SELECT id FROM users WHERE username = 'root'), 'New Chat', ?, ?)").run(MODEL, sessionBackend).lastInsertRowid);
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${adminToken}`);
  const events: Array<{ type: string; content?: string; cancelled?: boolean }> = [];
  ws.on('message', (m) => events.push(JSON.parse(String(m))));
  await until('connected', () => events.some((e) => e.type === 'connected'));
  return { id, ws, events, has: (t: string) => events.some((e) => e.type === t) };
}
const lastReply = (id: number) => (db.prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'assistant'").all(id) as Array<{ content: string }>).map((m) => m.content);

test('a chat reply cut off by a pause starts over and is saved once, whole', async () => {
  const c = await chatSocket();
  pc.finish = false;
  c.ws.send(JSON.stringify({ type: 'chat', sessionId: c.id, content: 'hi' }));
  await until('streaming', () => c.has('token'));
  await pause('gpu-box');
  await until('restart sent', () => c.has('restart'));
  assert.ok(c.has('gpu_pause'));
  pc.finish = true;
  await pause('gpu-box', false);
  await until('done', () => c.has('done'));
  assert.ok(!c.has('error'), JSON.stringify(c.events));
  assert.deepEqual(lastReply(c.id), ['half-pc-done']);
  c.ws.close();
});

test('a message sent during a pause is answered after it; Stop works while it waits', async () => {
  await pause('gpu-box');
  const c = await chatSocket();
  c.ws.send(JSON.stringify({ type: 'chat', sessionId: c.id, content: 'first' }));
  await until('accepted', () => c.has('start'));
  await tick(60);
  assert.equal(pc.chats, 0);
  c.ws.send(JSON.stringify({ type: 'cancel', sessionId: c.id }));
  await until('stopped', () => c.events.some((e) => e.type === 'done' && e.cancelled));
  c.events.length = 0;
  c.ws.send(JSON.stringify({ type: 'chat', sessionId: c.id, content: 'second' }));
  await until('accepted', () => c.has('start'));
  await pause('gpu-box', false);
  await until('done', () => c.has('done'));
  assert.ok(!c.has('error'));
  assert.deepEqual(lastReply(c.id), ['half-pc-done']);
  c.ws.close();
});

test('a render is taken out of ComfyUI on pause and rendered again after', async () => {
  const { runGraph } = await import('./media/runner');
  const { MEDIA_MODELS } = await import('./media/catalog');
  const model = MEDIA_MODELS.find((m) => m.id === 'z-image-turbo')!;
  comfy.finish = false;
  const out = runGraph(model, {});
  await until('prompt queued', () => comfy.prompts === 1);
  await pause('gpu-box');
  assert.equal(comfy.interrupts, 1);
  assert.deepEqual(comfy.deleted, ['p1']);
  comfy.finish = true;
  await pause('gpu-box', false);
  assert.equal((await out).length, 1);
  assert.equal(comfy.prompts, 2);
});

test('a hosted render that has started is never cut off (it is billed)', async () => {
  const { runGraph } = await import('./media/runner');
  const { MEDIA_MODELS } = await import('./media/catalog');
  const { setComfyApiKey } = await import('./media/settings');
  setComfyApiKey('comfyui-test');
  const model = MEDIA_MODELS.find((m) => m.backend === 'api' && m.kind === 'image')!;
  comfy.finish = false;
  const out = runGraph(model, {});
  await until('prompt queued', () => comfy.prompts === 1);
  await pause('gpu-box');
  assert.equal(comfy.interrupts, 0);
  const d = (await (await api('GET', '/api/gpu-pause/gpu-box/details')).json()) as { finishing: string[]; vram: { used: number } };
  assert.match(d.finishing[0], /hosted/);
  assert.equal(d.vram.used, 10);
  comfy.finish = true;
  assert.equal((await out).length, 1);
  assert.equal(comfy.prompts, 1);
});

test('renders stay queued while paused, and waiting for one does not time out', async () => {
  const { enqueue, claimNext, awaitJob, complete } = await import('./jobQueue');
  await pause('gpu-box');
  const id = enqueue('image', { prompt: 'x' }, { heavy: true });
  assert.equal(claimNext(), null);
  const done = awaitJob(id, 100, 20);
  await tick(300);
  await pause('gpu-box', false);
  assert.equal(claimNext()?.id, id);
  complete(id, {});
  assert.equal((await done).status, 'succeeded');
});

test('a model that finishes loading after the pause is unloaded too', async () => {
  await pause('gpu-box');
  pc.loaded.add('late:1b');
  await until('late model unloaded', () => pc.loaded.size === 0);
});

test('a pause survives a restart', async () => {
  await pause('mac');
  const row = db.prepare("SELECT value FROM settings WHERE key = 'gpu_paused'").get() as { value: string };
  assert.deepEqual(Object.keys(JSON.parse(row.value)), ['127.0.0.3']);
});
