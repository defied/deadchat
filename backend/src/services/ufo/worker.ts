// The UFO pipeline worker: claims tasks and runs them. CPU stages (hashing, splitting PDFs, sky
// checks, linking) run a few at a time; stages that call a model run one at a time, since they
// share one GPU. Pausing (from the UFO Files tab or MCP) is checked between tasks.

import { migrate, getSetting, setSetting, q } from './db';
import { claim, done, enqueue, failed, defer, resetStale, GPU_STAGES, STAGES, type Stage, type Task } from './tasks';
import { runStage } from './pipeline';
import { startCachePruning } from './cache';
import { ufoConfig } from './config';
import { TRIAGE_KEY } from './relevance';
import { CATALOG_KEY } from './catalog';
import { ensureModel, GatewayError, type ModelCheck } from './gateway';

const CPU_STAGES = STAGES.filter((s) => !GPU_STAGES.has(s));
const GPU = [...GPU_STAGES] as Stage[];
let running = false;
let lastGpuStage: Stage | null = null;
let stageSince = 0;
/** After this long on one GPU stage, look at the others too, so quick later stages aren't stuck behind thousands of slow ones. */
const STAGE_TURN_MS = 30 * 60_000;
let trackerWarnedAt = 0;

/** The GPU box is paused in DeadChat (Admin): when to look again. */
let gpuPausedUntil = 0;
const PAUSE_RECHECK_MS = 15_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function isPaused(): Promise<boolean> {
  return getSetting('paused', false);
}

// ---------- models on the pinned backend ----------

const CHECK_EVERY_MS = 15 * 60_000;
let modelsOkAt = 0;
let checking: Promise<boolean> | null = null;

/** Every model the pipeline uses is on the pinned backend (pulling what's missing). */
export function checkModels(force = false): Promise<boolean> {
  if (!force && Date.now() - modelsOkAt < CHECK_EVERY_MS) return Promise.resolve(true);
  if (checking) return checking;
  checking = (async () => {
    const wanted = [...new Set([ufoConfig.ocrModel, ufoConfig.extractModel, ufoConfig.embedModel, ufoConfig.visionModel])];
    const results: ModelCheck[] = [];
    for (const m of wanted) results.push(await ensureModel(m));
    const ok = results.every((r) => r.ok);
    await setSetting('model_check', { at: new Date().toISOString(), backend: ufoConfig.backend, ok, results }).catch(() => undefined);
    if (ok) modelsOkAt = Date.now();
    else console.warn(`[ufo] models not ready on ${ufoConfig.backend}: ${results.filter((r) => !r.ok).map((r) => `${r.model} (${r.note})`).join('; ')}`);
    return ok;
  })().finally(() => {
    checking = null;
  });
  return checking;
}

/**
 * Tasks that failed before the pipeline was pinned to the GPU box (model missing, substituted
 * model that can't see images, backend offline): put them back in the queue once.
 */
async function requeueRoutingFailures(): Promise<number> {
  const r = await q(
    `UPDATE tasks SET status = 'queued', attempts = 0, error = NULL, run_after = now()
     WHERE status = 'failed' AND (error ~* '(gateway .*HTTP (400|404|500|502|503)|not found|can''t read images|unreachable|fetch failed|timed out|aborted|offline)')
     RETURNING id`,
  );
  return r.length;
}

async function runOne(t: Task): Promise<void> {
  const started = Date.now();
  try {
    await runStage(t.stage, t.ref_id);
    await done(t.id);
    if (t.stage === 'track') await setSetting('tracker_down', null).catch(() => undefined);
    console.log(`[ufo] ${t.stage} ${t.ref_id} done in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } catch (e) {
    if (e instanceof GatewayError && e.code === 'gpu_paused') {
      if (Date.now() - gpuPausedUntil > PAUSE_RECHECK_MS) console.log(`[ufo] waiting: ${ufoConfig.backend || 'the GPU box'} is paused in DeadChat`);
      gpuPausedUntil = Date.now() + PAUSE_RECHECK_MS;
      await defer(t, 0).catch(() => undefined);
      return;
    }
    if (e instanceof GatewayError && e.retryable) {
      // The GPU box is offline, lacks a model, or the tracker isn't running: not this task's
      // fault. Wait (the tracker longer: it may not be installed yet) and re-check models.
      const tracker = e.code === 'tracker_unreachable';
      if (!tracker || Date.now() - trackerWarnedAt > 15 * 60_000) {
        console.warn(`[ufo] ${t.stage} ${t.ref_id} waiting: ${e.message}`);
        if (tracker) trackerWarnedAt = Date.now();
      }
      if (!tracker) modelsOkAt = 0;
      await defer(t, tracker ? 15 * 60 : 120).catch(() => undefined);
      if (tracker) await setSetting('tracker_down', { at: new Date().toISOString(), error: e.message }).catch(() => undefined);
      return;
    }
    const msg = e instanceof Error ? e.message : String(e);
    console.warn(`[ufo] ${t.stage} ${t.ref_id} failed (attempt ${t.attempts}): ${msg}`);
    await failed(t, msg).catch(() => undefined);
  }
}

async function loop(stages: Stage[], name: string): Promise<void> {
  while (running) {
    try {
      if (await isPaused()) {
        await sleep(5000);
        continue;
      }
      if (name === 'gpu' && Date.now() < gpuPausedUntil) {
        await sleep(2000);
        continue;
      }
      // GPU stages only run once their models are on the pinned backend.
      if (name === 'gpu' && !(await checkModels())) {
        await sleep(60_000);
        continue;
      }
      // Stay on the same stage (same model) while it has work: switching models on a 24 GB card
      // means unloading one and loading another, which costs more than the work itself.
      // After STAGE_TURN_MS the next task is picked from every stage (later stages first).
      const stay = name === 'gpu' && lastGpuStage && Date.now() - stageSince < STAGE_TURN_MS;
      const t = (stay ? await claim([lastGpuStage!]) : null) ?? (await claim(stages));
      if (name === 'gpu' && (!stay || t?.stage !== lastGpuStage)) stageSince = Date.now();
      if (name === 'gpu') lastGpuStage = t?.stage ?? null;
      if (!t) {
        await sleep(3000);
        continue;
      }
      await runOne(t);
    } catch (e) {
      console.error(`[ufo] ${name} loop error:`, (e as Error).message);
      await sleep(10_000);
    }
  }
}

/** Queue a one-off task, again only when what it depends on changes. */
async function enqueueOnce(stage: Stage, key: string): Promise<void> {
  if ((await getSetting<string | null>(`once_${stage}`, null)) === key) return;
  await enqueue(stage, 0, 0, true);
  await setSetting(`once_${stage}`, key);
}

export async function startUfoWorker(): Promise<void> {
  if (running) return;
  await migrate();
  const n = await resetStale();
  if (n) console.log(`[ufo] put ${n} interrupted task(s) back in the queue`);
  const r = await requeueRoutingFailures();
  if (r) console.log(`[ufo] re-queued ${r} task(s) that failed on model routing`);
  running = true;
  startCachePruning();
  console.log(
    `[ufo] worker started: data ${ufoConfig.dataDir}, OCR ${ufoConfig.ocrModel}, extract ${ufoConfig.extractModel}, ` +
      `embed ${ufoConfig.embedModel}, vision ${ufoConfig.visionModel}, tracker ${ufoConfig.trackerUrl || 'off'}, ` +
      `pinned to ${ufoConfig.backend || 'any backend'}`,
  );
  await enqueueOnce('triage', TRIAGE_KEY());
  await enqueueOnce('catalog', CATALOG_KEY);
  await enqueueOnce('similar', '1');
  await enqueueOnce('compare', `1:${ufoConfig.extractModel}`);
  for (let i = 0; i < ufoConfig.cpuConcurrency; i++) {
    // The tracker takes one video at a time, so one loop is enough; the others stay free for quick work.
    void loop(i === 0 ? CPU_STAGES : CPU_STAGES.filter((s) => s !== 'track'), `cpu${i}`);
  }
  void loop(GPU, 'gpu');
}

export function stopUfoWorker(): void {
  running = false;
}
