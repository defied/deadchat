// Which machines are paused (Admin → "Pause PC / Pause Mac"), and how model calls honour it.
//
// While a machine is paused DeadChat sends it no work that would load a model. Every call that
// could goes through whenRunning() (or gpuFetch()), which:
//   - waits, before starting, until the machine is resumed
//   - is cut off when a pause starts, and runs again from the beginning after it
// so callers see one slow call, not an error. Time limits belong inside the call (gpuFetch's
// `timeoutMs`), where they start counting once the machine is available.
//
// Pauses are per host: Ollama, LM Studio, ComfyUI and speech on one machine share its GPU.
// This file has no imports from the backends, so they can all use it. Orchestration (finding a
// machine's services, unloading them) is in gpuPause.ts.

import { EventEmitter } from 'node:events';
import db from '../db/connection';

const KEY = 'gpu_paused';

export interface PauseRecord {
  /** Endpoint id shown to people, e.g. "gpu-box". */
  id: string;
  since: string;
  by: string | null;
}

export class GpuPausedError extends Error {
  readonly code = 'gpu_paused';
  constructor(public endpoint: string) {
    super(`${endpoint} is paused in DeadChat (Admin). Try again once it's resumed.`);
    this.name = 'GpuPausedError';
  }
}

let paused: Map<string, PauseRecord> | null = null;
const events = new EventEmitter();
events.setMaxListeners(0);

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return url;
  }
}

function state(): Map<string, PauseRecord> {
  if (!paused) {
    paused = new Map();
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY) as { value: string } | undefined;
    if (row) {
      try {
        for (const [host, r] of Object.entries(JSON.parse(row.value) as Record<string, PauseRecord>)) paused.set(host, r);
      } catch {
        /* unreadable: start with nothing paused */
      }
    }
  }
  return paused;
}

export function setPausedHost(host: string, record: PauseRecord | null): void {
  const s = state();
  if (record) s.set(host, record);
  else s.delete(host);
  // Kept in the database, so a restart or deploy doesn't lift a pause.
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')",
  ).run(KEY, JSON.stringify(Object.fromEntries(s)));
  if (record) for (const c of inflight) if (c.host === host && c.abort) c.abort();
  events.emit('change');
}

export const pausedHosts = (): ReadonlyMap<string, PauseRecord> => state();
export const pauseFor = (url: string): PauseRecord | null => state().get(hostOf(url)) ?? null;
export const isPaused = (url: string): boolean => state().has(hostOf(url));

/** Called on every pause and resume. Returns an unsubscribe function. */
export function onPauseChange(fn: () => void): () => void {
  events.on('change', fn);
  return () => void events.off('change', fn);
}

/** Resolves once the machine serving `url` isn't paused (straight away if it isn't now). */
export async function waitUntilResumed(url: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!isPaused(url)) return;
  await new Promise<void>((resolve, reject) => {
    const finish = () => {
      events.off('change', check);
      signal?.removeEventListener('abort', aborted);
    };
    const check = () => {
      if (isPaused(url)) return;
      finish();
      resolve();
    };
    const aborted = () => {
      finish();
      reject(signal!.reason);
    };
    events.on('change', check);
    signal?.addEventListener('abort', aborted, { once: true });
  });
}

// ── calls in progress ────────────────────────────────────────────────────────

interface Call {
  host: string;
  /** Absent for work that can't be cut off; the pause waits for it to finish by itself. */
  abort?: () => void;
  label?: string;
  settled: Promise<void>;
}
const inflight = new Set<Call>();

function track(host: string, abort?: () => void, label?: string): () => void {
  let settle!: () => void;
  const call: Call = { host, abort, label, settled: new Promise((r) => (settle = r)) };
  inflight.add(call);
  return () => {
    inflight.delete(call);
    settle();
  };
}

/** Work on `host` that a pause can't cut off, by label. */
export function finishingOn(host: string): string[] {
  return [...new Set([...inflight].filter((c) => c.host === host && !c.abort).map((c) => c.label ?? 'A task'))];
}

/** Everything in progress on `host` right now. `cutOff`: only the calls a pause aborts. */
export async function settledOn(host: string, cutOff: boolean): Promise<void> {
  await Promise.all([...inflight].filter((c) => c.host === host && (!cutOff || c.abort)).map((c) => c.settled));
}

export interface RunOptions {
  /** The caller's own cancel (Stop button, client hung up). Ends the wait too. */
  signal?: AbortSignal;
  /** 'wait' (default) holds the call; 'throw' raises GpuPausedError, for API clients that retry themselves. */
  whenPaused?: 'wait' | 'throw';
  /** A pause cut the call off; it will run again from the beginning. */
  onInterrupted?: () => void;
  /** Let a call that has started finish during a pause, described as `label`. New ones still wait. */
  uninterruptible?: string;
}

/** Run `fn`, which uses a model on the machine serving `url`, honouring pauses. */
export async function whenRunning<T>(url: string, fn: (signal: AbortSignal) => Promise<T>, opts: RunOptions = {}): Promise<T> {
  const host = hostOf(url);
  for (;;) {
    const p = state().get(host);
    if (p) {
      if (opts.whenPaused === 'throw') throw new GpuPausedError(p.id);
      await waitUntilResumed(url, opts.signal);
    }
    opts.signal?.throwIfAborted();
    const cut = new AbortController();
    const done = opts.uninterruptible
      ? track(host, undefined, opts.uninterruptible)
      : track(host, () => cut.abort(new GpuPausedError(state().get(host)?.id ?? host)));
    try {
      return await fn(opts.signal ? AbortSignal.any([opts.signal, cut.signal]) : cut.signal);
    } catch (e) {
      if (!cut.signal.aborted || opts.signal?.aborted) throw e;
      if (opts.whenPaused === 'throw') throw cut.signal.reason;
      opts.onInterrupted?.();
    } finally {
      done();
    }
  }
}

/**
 * fetch() for a request that uses a model. The whole reply is read here, so a pause part-way
 * through is retried too; for a streamed reply use whenRunning() around the stream.
 */
export function gpuFetch(url: string, init: RequestInit = {}, opts: Omit<RunOptions, 'signal'> & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs, ...run } = opts;
  return whenRunning(
    url,
    async (signal) => {
      const r = await fetch(url, { ...init, signal: timeoutMs ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : signal });
      const body = await r.arrayBuffer();
      return new Response(body.byteLength ? body : null, { status: r.status, statusText: r.statusText, headers: r.headers });
    },
    { ...run, signal: init.signal ?? undefined },
  );
}
