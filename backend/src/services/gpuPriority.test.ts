// Batch requests wait for chats and renders; interactive ones never wait.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import type { Request, Response } from 'express';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deadchat-gpuprio-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.BATCH_QUIET_MS = '1000';

/* eslint-disable @typescript-eslint/no-require-imports */
const prio = require('./gpuPriority') as typeof import('./gpuPriority');
/* eslint-enable @typescript-eslint/no-require-imports */

let now = 100_000;
let render = false;
prio.deps.now = () => now;
prio.deps.heavyRenderRunning = () => render;
prio.deps.gpuHeld = () => false;
prio.deps.pause = () => null;
prio.deps.sleep = async () => {
  now += 2000;
  await new Promise((r) => setImmediate(r));
};

function fake(batch: boolean) {
  const req = { headers: batch ? { 'x-deadchat-priority': 'batch' } : {} } as unknown as Request;
  const res = Object.assign(new EventEmitter(), { headers: {} as Record<string, string>, setHeader(k: string, v: string) { this.headers[k] = v; } });
  return { req, res: res as unknown as Response & EventEmitter & { headers: Record<string, string> } };
}

test('interactive requests are counted and never wait', async () => {
  const { req, res } = fake(false);
  let called = false;
  await prio.gpuPriority(req, res, () => (called = true));
  assert.ok(called);
  assert.match(prio.batchBlockedBy() ?? '', /1 chat in progress/);
  res.emit('close');
  assert.match(prio.batchBlockedBy() ?? '', /just finished/);
  now += 1500;
  assert.equal(prio.batchBlockedBy(), null);
});

test('batch requests wait for chats, a quiet period and renders, then go', async () => {
  prio.interactiveBegin(); // a web chat starts
  render = true;
  const { req, res } = fake(true);
  let released = false;
  const done = prio.gpuPriority(req, res, () => (released = true));
  await new Promise((r) => setImmediate(r));
  assert.equal(released, false);
  assert.equal(prio.priorityStats().batchWaiting, 1);
  prio.interactiveEnd(); // chat over, but a render is running
  await new Promise((r) => setImmediate(r));
  assert.equal(released, false);
  render = false;
  await done;
  assert.equal(released, true);
  assert.equal(res.headers['X-DeadChat-Priority'], 'batch');
});

test('a batch client that disconnects while waiting is dropped', async () => {
  render = true;
  const { req, res } = fake(true);
  let released = false;
  const done = prio.gpuPriority(req, res, () => (released = true));
  res.emit('close');
  render = false;
  await done;
  assert.equal(released, false);
});
