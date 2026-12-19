// The UFO pipeline worker: claims tasks and runs them. CPU stages (hashing, splitting PDFs, sky
// checks, linking) run a few at a time; stages that call a model run one at a time, since they
// share one GPU. Pausing (from the UFO Files tab or MCP) is checked between tasks.

import { migrate, getSetting } from './db';
import { claim, done, failed, resetStale, GPU_STAGES, STAGES, type Stage, type Task } from './tasks';
import { runStage } from './pipeline';
import { ufoConfig } from './config';

const CPU_STAGES = STAGES.filter((s) => !GPU_STAGES.has(s));
const GPU = [...GPU_STAGES] as Stage[];
let running = false;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function isPaused(): Promise<boolean> {
  return getSetting('paused', false);
}

async function runOne(t: Task): Promise<void> {
  const started = Date.now();
  try {
    await runStage(t.stage, t.ref_id);
    await done(t.id);
    console.log(`[ufo] ${t.stage} ${t.ref_id} done in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } catch (e) {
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
      const t = await claim(stages);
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

export async function startUfoWorker(): Promise<void> {
  if (running) return;
  await migrate();
  const n = await resetStale();
  if (n) console.log(`[ufo] put ${n} interrupted task(s) back in the queue`);
  running = true;
  console.log(
    `[ufo] worker started: data ${ufoConfig.dataDir}, OCR ${ufoConfig.ocrModel}, extract ${ufoConfig.extractModel}, ` +
      `embed ${ufoConfig.embedModel}, vision ${ufoConfig.visionModel}, tracker ${ufoConfig.trackerUrl || 'off'}`,
  );
  for (let i = 0; i < ufoConfig.cpuConcurrency; i++) void loop(CPU_STAGES, `cpu${i}`);
  void loop(GPU, 'gpu');
}

export function stopUfoWorker(): void {
  running = false;
}
