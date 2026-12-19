// Batch work yields the GPU to people. A request that carries `X-DeadChat-Priority: batch` (the UFO
// pipeline, other long-running jobs) waits while anyone is chatting, for a short quiet period after
// the last chat, while a heavy render (ComfyUI) runs, and while a screenplay AI call holds the GPU.
// Interactive requests never wait on batch work; a batch request already running isn't interrupted.

import type { Request, Response, NextFunction } from 'express';
import db from '../db/connection';
import { gpuHeld } from './screenplay/gpuGate';

const QUIET_MS = parseInt(process.env.BATCH_QUIET_MS || '20000');

let interactive = 0;
let lastInteractive = 0;
let batchWaiting = 0;

export function interactiveBegin(): void {
  interactive++;
  lastInteractive = deps.now();
}

export function interactiveEnd(): void {
  interactive = Math.max(0, interactive - 1);
  lastInteractive = deps.now();
}

export const deps = {
  heavyRenderRunning(): boolean {
    const row = db.prepare("SELECT 1 FROM jobs WHERE heavy = 1 AND status = 'running' LIMIT 1").get();
    return !!row;
  },
  gpuHeld,
  now: () => Date.now(),
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
};

/** Why batch work has to wait right now, or null if it may go. */
export function batchBlockedBy(): string | null {
  if (interactive > 0) return `${interactive} chat${interactive === 1 ? '' : 's'} in progress`;
  if (deps.now() - lastInteractive < QUIET_MS) return 'a chat just finished';
  if (deps.gpuHeld()) return 'a screenplay AI call is using the GPU';
  if (deps.heavyRenderRunning()) return 'an image/video render is using the GPU';
  return null;
}

export function isBatch(req: Request): boolean {
  return String(req.headers['x-deadchat-priority'] ?? '').toLowerCase() === 'batch';
}

/**
 * Middleware for the public model API: interactive requests are counted (so batch work waits for
 * them); batch requests wait their turn. A batch client that disconnects while waiting is dropped.
 */
export async function gpuPriority(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!isBatch(req)) {
    interactiveBegin();
    res.on('close', interactiveEnd);
    next();
    return;
  }
  // res 'close' (not req's, which fires once the body is read) means the client went away.
  let gone = false;
  res.on('close', () => {
    gone = true;
  });
  batchWaiting++;
  try {
    let why = batchBlockedBy();
    let waited = 0;
    while (why && !gone) {
      if (waited % 30 === 0) console.log(`[gpu-priority] batch request waiting: ${why}`);
      await deps.sleep(2000);
      waited++;
      why = batchBlockedBy();
    }
  } finally {
    batchWaiting--;
  }
  if (gone) return;
  res.setHeader('X-DeadChat-Priority', 'batch');
  next();
}

export function priorityStats() {
  return { interactive, batchWaiting, blockedBy: batchBlockedBy() };
}
