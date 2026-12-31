// The pipeline's work queue, in Postgres. Workers claim with SKIP LOCKED, so the queue survives
// restarts and more than one worker can run without taking the same task.

import { q, one } from './db';

/** Stages in pipeline order. GPU stages call models through the gateway and run one at a time. */
export const STAGES = ['scan', 'register', 'split', 'ocr', 'triage', 'extract', 'compare', 'embed_pages', 'embed_case', 'link', 'known', 'media', 'catalog', 'similar', 'track'] as const;
export type Stage = (typeof STAGES)[number];
/** Which stage to pick first: later ones, so documents finish, except that tracking a video can take an hour and waits for the rest, and scoring comes first because it decides what extraction reads. */
const PICK_ORDER = ['track', ...STAGES.filter((s) => s !== 'track' && s !== 'triage'), 'triage'];
export const GPU_STAGES: ReadonlySet<Stage> = new Set(['ocr', 'triage', 'extract', 'compare', 'embed_pages', 'embed_case', 'media']);

export interface Task {
  id: number;
  stage: Stage;
  ref_id: number;
  attempts: number;
}

const MAX_ATTEMPTS = 3;

/** Queue a task (no-op if the same stage+ref is already queued or running; a finished one is re-queued only with `again`). */
export async function enqueue(stage: Stage, refId = 0, priority = 0, again = false): Promise<void> {
  await q(
    `INSERT INTO tasks (stage, ref_id, priority) VALUES ($1, $2, $3)
     ON CONFLICT (stage, ref_id) DO UPDATE
       SET status = 'queued', attempts = 0, error = NULL, run_after = now(), priority = EXCLUDED.priority
       WHERE tasks.status = 'failed' OR ($4 AND tasks.status = 'done')`,
    [stage, refId, priority, again],
  );
}

export async function enqueueMany(stage: Stage, refIds: number[], priority = 0): Promise<void> {
  if (!refIds.length) return;
  await q(
    `INSERT INTO tasks (stage, ref_id, priority) SELECT $1, unnest($2::bigint[]), $3 ON CONFLICT (stage, ref_id) DO NOTHING`,
    [stage, refIds, priority],
  );
}

/**
 * Claim the next task from `stages`. Later pipeline stages go first, so a document is finished
 * (and useful) before the next one is started, then by priority and age.
 */
export async function claim(stages: readonly Stage[]): Promise<Task | null> {
  if (!stages.length) return null;
  return one<Task>(
    `UPDATE tasks SET status = 'running', started_at = now(), attempts = attempts + 1
     WHERE id = (
       SELECT id FROM tasks
       WHERE status = 'queued' AND run_after <= now() AND stage = ANY($1)
       ORDER BY array_position($2::text[], stage) DESC, priority DESC, id
       LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING id, stage, ref_id::int AS ref_id, attempts`,
    [stages, PICK_ORDER],
  );
}

export async function done(id: number): Promise<void> {
  await q(`UPDATE tasks SET status = 'done', error = NULL, finished_at = now() WHERE id = $1`, [id]);
}

/** Retry later with backoff, or give up after MAX_ATTEMPTS. */
export async function failed(t: Task, error: string): Promise<void> {
  const final = t.attempts >= MAX_ATTEMPTS;
  await q(
    `UPDATE tasks SET status = $2, error = $3, finished_at = CASE WHEN $2 = 'failed' THEN now() END,
       run_after = now() + ($4 || ' seconds')::interval
     WHERE id = $1`,
    [t.id, final ? 'failed' : 'queued', error.slice(0, 2000), String(30 * 4 ** (t.attempts - 1))],
  );
}

/** Put a task back without counting an attempt (e.g. the GPU is busy). */
export async function defer(t: Task, seconds: number): Promise<void> {
  await q(`UPDATE tasks SET status = 'queued', attempts = attempts - 1, run_after = now() + ($2 || ' seconds')::interval WHERE id = $1`, [
    t.id,
    String(seconds),
  ]);
}

/** Anything left 'running' by a crashed worker goes back in the queue. */
export async function resetStale(): Promise<number> {
  const r = await q(`UPDATE tasks SET status = 'queued', run_after = now() WHERE status = 'running' RETURNING id`);
  return r.length;
}

export async function retryFailed(stage?: Stage): Promise<number> {
  const r = await q(
    `UPDATE tasks SET status = 'queued', attempts = 0, error = NULL, run_after = now() WHERE status = 'failed' AND ($1::text IS NULL OR stage = $1) RETURNING id`,
    [stage ?? null],
  );
  return r.length;
}

export interface StageCount {
  stage: string;
  queued: number;
  running: number;
  done: number;
  failed: number;
}

export async function counts(): Promise<StageCount[]> {
  const rows = await q<StageCount>(
    `SELECT stage,
       count(*) FILTER (WHERE status = 'queued')::int AS queued,
       count(*) FILTER (WHERE status = 'running')::int AS running,
       count(*) FILTER (WHERE status = 'done')::int AS done,
       count(*) FILTER (WHERE status = 'failed')::int AS failed
     FROM tasks GROUP BY stage`,
  );
  return STAGES.map((s) => rows.find((r) => r.stage === s) ?? { stage: s, queued: 0, running: 0, done: 0, failed: 0 });
}

export async function recentFailures(limit = 20): Promise<Array<{ stage: string; ref_id: number; error: string; finished_at: string }>> {
  return q(`SELECT stage, ref_id::int AS ref_id, error, finished_at FROM tasks WHERE status = 'failed' ORDER BY finished_at DESC LIMIT $1`, [limit]);
}
