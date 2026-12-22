// X-DeadChat-Backend pins a request to one Ollama backend: no failover to the Mac, no substitute
// model; /api/pull installs a model there (admin only). Two fake Ollama servers stand in for the
// GPU box and the Mac.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import type { AddressInfo } from 'net';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deadchat-pin-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.MEDIA_DIR = path.join(tmp, 'media');
const INTERNAL = `dc_internal_${'cd'.repeat(32)}`;
process.env.UFO_GATEWAY_TOKEN = INTERNAL;

interface Fake {
  server: http.Server;
  models: string[];
  hits: string[];
}

function fakeOllama(models: string[]): Fake {
  const f: Fake = { server: http.createServer(), models, hits: [] };
  f.server.on('request', (req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const b = body ? JSON.parse(body) : {};
      f.hits.push(`${req.url} ${b.model ?? ''}`);
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: f.models.map((name) => ({ name })) }));
      if (req.url === '/api/pull') {
        f.models.push(b.model);
        return res.end(JSON.stringify({ status: 'success' }));
      }
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['completion'] }));
      if (b.model === 'qwen3.8:27b' && b.messages?.[0]?.content === 'slow') {
        res.on('close', () => f.hits.push('hung up'));
        return; // never answers
      }
      if (req.url === '/v1/chat/completions') return res.end(JSON.stringify({ choices: [{ message: { content: `from ${b.model}` } }] }));
      if (req.url === '/v1/embeddings') return res.end(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }));
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return f;
}

const gpu = fakeOllama(['qwen3.8:27b']);
const mac = fakeOllama(['qwen3-vl:8b', 'mlx-default']);
let app: http.Server;
let base = '';

/* eslint-disable @typescript-eslint/no-require-imports */
before(async () => {
  for (const f of [gpu, mac]) await new Promise<void>((r) => f.server.listen(0, '127.0.0.1', r));
  const port = (f: Fake) => (f.server.address() as AddressInfo).port;
  process.env.OLLAMA_URL = `http://127.0.0.1:${port(gpu)}`;
  process.env.OLLAMA_BACKENDS = `gpu-box=http://127.0.0.1:${port(gpu)},mac=http://127.0.0.1:${port(mac)}`;
  (require('../db/migrate') as typeof import('../db/migrate')).runMigrations();
  const db = (require('../db/connection') as typeof import('../db/connection')).default;
  db.prepare("INSERT INTO users (username, email, password_hash, role) VALUES ('root', 'r@t', 'x', 'admin')").run();
  const backends = require('../services/ollamaBackends') as typeof import('../services/ollamaBackends');
  backends.startBackendMonitor(() => null);
  // Wait for the first health probe to see both backends and their models.
  for (let i = 0; i < 50 && backends.listBackends().some((b) => b.models === null); i++) await new Promise((r) => setTimeout(r, 100));
  app = (require('../app') as typeof import('../app')).default.listen(0);
  await new Promise((r) => app.once('listening', r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
after(() => {
  app.close();
  gpu.server.close();
  mac.server.close();
});
/* eslint-enable @typescript-eslint/no-require-imports */

const chat = (model: string, pin?: string) =>
  fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTERNAL}`, 'Content-Type': 'application/json', ...(pin ? { 'X-DeadChat-Backend': pin } : {}) },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }),
  });

test('unpinned: a model only the Mac has goes to the Mac (the old behaviour)', async () => {
  const r = await chat('qwen3-vl:8b');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-deadchat-backend'), 'mac');
});

test('pinned: a missing model is a clear, retryable 404 and never reaches the Mac', async () => {
  const before = mac.hits.length;
  const r = await chat('qwen3-vl:8b', 'gpu-box');
  assert.equal(r.status, 404);
  assert.equal(((await r.json()) as { code: string }).code, 'model_missing');
  assert.equal(mac.hits.length, before);
});

test('pinned: an installed model runs on the GPU box', async () => {
  const r = await chat('qwen3.8:27b', 'gpu-box');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-deadchat-backend'), 'gpu-box');
  assert.deepEqual(await r.json(), { choices: [{ message: { content: 'from qwen3.8:27b' } }] });
});

test('/api/pull installs on the pinned backend; then the model routes there', async () => {
  const pull = await fetch(`${base}/api/pull`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTERNAL}`, 'Content-Type': 'application/json', 'X-DeadChat-Backend': 'gpu-box' },
    body: JSON.stringify({ model: 'qwen3-vl:8b' }),
  });
  assert.equal(pull.status, 200);
  assert.ok(gpu.hits.includes('/api/pull qwen3-vl:8b'));
  assert.ok(!mac.hits.some((h) => h.startsWith('/api/pull')));
  // The monitor re-reads model lists on its next probe.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  await (require('../services/ollamaBackends') as typeof import('../services/ollamaBackends')).probeBackendsNow();
  const r = await chat('qwen3-vl:8b', 'gpu-box');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-deadchat-backend'), 'gpu-box');
});

test('unknown backend is a 400', async () => {
  assert.equal((await chat('qwen3.8:27b', 'nope')).status, 400);
});

test('when the caller hangs up, the model request is cancelled too', async () => {
  gpu.hits.length = 0;
  await assert.rejects(
    fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${INTERNAL}`, 'Content-Type': 'application/json', 'X-DeadChat-Backend': 'gpu-box' },
      body: JSON.stringify({ model: 'qwen3.8:27b', messages: [{ role: 'user', content: 'slow' }], stream: false }),
      signal: AbortSignal.timeout(500),
    }),
  );
  for (let i = 0; i < 30 && !gpu.hits.includes('hung up'); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(gpu.hits.includes('hung up'), gpu.hits.join(', '));
});
