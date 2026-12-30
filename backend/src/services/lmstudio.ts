/**
 * Keeps LM Studio models loaded with the same context window DeadChat would give them on Ollama,
 * and makes room on a shared GPU when LM Studio can't load one.
 *
 * - LMSTUDIO_PIN="andy-4.2=16384": models kept loaded on every LM Studio backend, checked every
 *   LMSTUDIO_PIN_INTERVAL_MS (default 60s). A model loaded with a smaller window is reloaded.
 * - Context for a model: Admin → Models num_ctx for it, else its LMSTUDIO_PIN value, else CHAT_NUM_CTX.
 * - When a load fails (usually: not enough GPU memory), Ollama models on the same host are unloaded,
 *   largest first, one at a time, until it loads. Models in LMSTUDIO_KEEP_OLLAMA are never unloaded.
 *   Unloading only frees memory; Ollama loads the model again on its next request.
 */
import { config } from '../config';
import { isPaused, whenRunning } from './gpuPauseState';
import { getModelSettings } from './modelSettings';
import { listBackends } from './ollamaBackends';
import { listOpenAiBackends } from './openaiBackends';
import {
  parsePins,
  nativeRoot,
  planLoad,
  findModel,
  evictionOrder,
  sameHost,
  type LmModel,
  type OllamaLoaded,
} from './lmstudioCore';

export * from './lmstudioCore';

const pins = parsePins(process.env.LMSTUDIO_PIN);
const keepOllama = (process.env.LMSTUDIO_KEEP_OLLAMA || '').split(',').map((s) => s.trim()).filter(Boolean);
const pinIntervalMs = Math.max(10_000, parseInt(process.env.LMSTUDIO_PIN_INTERVAL_MS || '60000'));
const loadTimeoutMs = Math.max(30_000, parseInt(process.env.LMSTUDIO_LOAD_TIMEOUT_MS || '300000'));

/** Per backend: is it LM Studio (has the native API), and its model listing. */
const native = new Map<string, { isLmStudio: boolean; models: LmModel[]; at: number; lastAction: string | null }>();
const locks = new Map<string, Promise<unknown>>();
/** backend|model → until when not to try again after LM Studio loaded it with less than asked. */
const backoff = new Map<string, number>();
const backoffMs = Math.max(60_000, parseInt(process.env.LMSTUDIO_SHORT_BACKOFF_MS || '1800000'));
let timer: NodeJS.Timeout | null = null;

export function contextFor(model: string): number {
  const fromSettings = Number(getModelSettings(model)?.options?.num_ctx);
  if (Number.isFinite(fromSettings) && fromSettings > 0) return fromSettings;
  const pin = pins.find((p) => p.model.toLowerCase() === model.toLowerCase());
  if (pin?.context) return pin.context;
  return config.chatNumCtx > 0 ? config.chatNumCtx : 16384;
}

async function listNative(id: string, baseUrl: string): Promise<LmModel[] | null> {
  try {
    const r = await fetch(`${nativeRoot(baseUrl)}/api/v1/models`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const body = (await r.json()) as { models?: LmModel[] };
    const prev = native.get(id);
    native.set(id, { isLmStudio: true, models: body.models || [], at: Date.now(), lastAction: prev?.lastAction ?? null });
    return body.models || [];
  } catch {
    const prev = native.get(id);
    native.set(id, { isLmStudio: prev?.isLmStudio ?? false, models: prev?.models ?? [], at: Date.now(), lastAction: prev?.lastAction ?? null });
    return null;
  }
}

/** Loaded instances, or null when this isn't LM Studio or it can't be reached. */
export async function loadedInstances(id: string, baseUrl: string): Promise<Array<{ model: string; instance: string }> | null> {
  const models = await listNative(id, baseUrl);
  return models && models.flatMap((m) => (m.loaded_instances || []).map((i) => ({ model: m.key, instance: i.id })));
}

/** Unload everything LM Studio has in memory (its machine is being paused). */
export async function unloadAll(id: string, baseUrl: string): Promise<void> {
  for (const { instance } of (await loadedInstances(id, baseUrl)) ?? []) {
    await post(`${nativeRoot(baseUrl)}/api/v1/models/unload`, { instance_id: instance }, 30_000);
    note(id, `unloaded ${instance} (paused)`);
  }
  await listNative(id, baseUrl); // so ensureLoaded doesn't trust the old listing after a resume
}

async function post(url: string, body: unknown, ms: number): Promise<{ ok: boolean; status: number; text: string }> {
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    });
    return { ok: r.ok, status: r.status, text: (await r.text()).slice(0, 500) };
  } catch (err) {
    return { ok: false, status: 0, text: err instanceof Error ? err.message : String(err) };
  }
}

/** Ollama models loaded on the same machine as this LM Studio, with the Ollama URL serving each. */
async function ollamaOnSameHost(baseUrl: string): Promise<Array<OllamaLoaded & { url: string }>> {
  const out: Array<OllamaLoaded & { url: string }> = [];
  const urls = [...new Set(listBackends().map((b) => b.url).filter((u) => sameHost(u, baseUrl)))];
  for (const url of urls) {
    try {
      const r = await fetch(`${url}/api/ps`, { signal: AbortSignal.timeout(5000) });
      const body = (await r.json()) as { models?: OllamaLoaded[] };
      for (const m of body.models || []) out.push({ ...m, url });
    } catch {
      // that Ollama is down: nothing of it to unload
    }
  }
  return out;
}

function note(id: string, msg: string): void {
  console.log(`[lmstudio] ${id}: ${msg}`);
  const n = native.get(id);
  if (n) n.lastAction = `${new Date().toISOString()} ${msg}`;
}

async function doEnsure(id: string, baseUrl: string, model: string, context: number): Promise<string> {
  const models = await listNative(id, baseUrl);
  if (!models) return 'not-lmstudio';
  const plan = planLoad(models, model, context);
  if (plan.action === 'ok') return 'ok';
  if (plan.action === 'missing') return 'missing';

  const root = nativeRoot(baseUrl);
  for (const inst of plan.unload) {
    await post(`${root}/api/v1/models/unload`, { instance_id: inst }, 60_000);
    note(id, `unloaded ${inst} (window smaller than ${context})`);
  }
  const load = () =>
    post(`${root}/api/v1/models/load`, { model: plan.key, context_length: context, flash_attention: true }, loadTimeoutMs);

  let r = await load();
  if (!r.ok) {
    // Most likely the GPU is full. Make room from Ollama models on the same machine and retry.
    const loaded = await ollamaOnSameHost(baseUrl);
    for (const name of evictionOrder(loaded, keepOllama)) {
      if (isPaused(baseUrl)) break;
      const url = loaded.find((m) => m.name === name)!.url;
      await post(`${url}/api/generate`, { model: name, keep_alive: 0 }, 60_000);
      note(id, `unloaded Ollama ${name} to make room for ${plan.key}`);
      r = await load();
      if (r.ok) break;
    }
  }
  const after = await listNative(id, baseUrl);
  if (!r.ok) {
    backoff.set(`${id}|${model.toLowerCase()}`, Date.now() + backoffMs);
    note(id, `could not load ${plan.key} at ${context}: ${r.status} ${r.text}`);
    return 'failed';
  }
  // LM Studio may lower the context to fit memory. Don't reload in a loop; try again later.
  if (after && planLoad(after, model, context).action !== 'ok') {
    backoff.set(`${id}|${model.toLowerCase()}`, Date.now() + backoffMs);
    note(id, `LM Studio loaded ${plan.key} with less than ${context} tokens (not enough GPU memory); retrying in ${Math.round(backoffMs / 60000)} min`);
    return 'short';
  }
  note(id, `loaded ${plan.key} at context ${context}`);
  return 'loaded';
}

/**
 * Make sure `model` is loaded on LM Studio backend `id` with at least the configured context.
 * Concurrent callers for the same model share one load. Non-LM Studio backends are left alone.
 */
export function ensureLoaded(id: string, baseUrl: string, model: string): Promise<string> {
  const context = contextFor(model);
  const n = native.get(id);
  if (n && n.isLmStudio && Date.now() - n.at < 10_000 && planLoad(n.models, model, context).action === 'ok') {
    return Promise.resolve('ok');
  }
  const key = `${id}|${model.toLowerCase()}`;
  if ((backoff.get(key) ?? 0) > Date.now()) return Promise.resolve('short');
  const running = locks.get(key);
  if (running) return running as Promise<string>;
  const p = whenRunning(baseUrl, () => doEnsure(id, baseUrl, model, context), { uninterruptible: 'LM Studio is loading a model' }).finally(() => locks.delete(key));
  locks.set(key, p);
  return p;
}

async function pinTick(): Promise<void> {
  for (const b of listOpenAiBackends()) {
    if (!b.available || isPaused(b.url)) continue; // pins load again after a resume
    await listNative(b.id, b.url);
    for (const pin of pins) {
      try {
        await ensureLoaded(b.id, b.url, pin.model);
      } catch (err) {
        console.warn(`[lmstudio] ${b.id}: pin ${pin.model} failed:`, err instanceof Error ? err.message : err);
      }
    }
  }
}

export function startLmStudioPins(): void {
  if (timer || listOpenAiBackends().length === 0) return;
  setTimeout(() => void pinTick(), 5000).unref();
  timer = setInterval(() => void pinTick(), pinIntervalMs);
  timer.unref();
}

/** Loaded instances and context per LM Studio backend, for admin status. */
export function lmStudioStatus() {
  return [...native.entries()]
    .filter(([, v]) => v.isLmStudio)
    .map(([id, v]) => ({
      id,
      checkedAt: new Date(v.at).toISOString(),
      lastAction: v.lastAction,
      pins: pins.map((p) => ({ model: p.model, context: contextFor(p.model) })),
      loaded: v.models
        .filter((m) => (m.loaded_instances || []).length > 0)
        .map((m) => ({ model: m.key, contexts: (m.loaded_instances || []).map((i) => i.config?.context_length ?? null) })),
    }));
}

/** Capabilities of an LM Studio model in Ollama's vocabulary, from the last listing. */
export function lmStudioModelInfo(id: string, model: string): LmModel | null {
  const n = native.get(id);
  return n ? findModel(n.models, model) : null;
}

/** LLMs on available LM Studio backends, for the chat model picker. */
export function lmStudioChatModels(): Array<{
  name: string; backend: string; parameterSize: string | null; sizeBytes: number;
  capabilities: string[]; contextLength: number | null;
}> {
  const out = [];
  for (const b of listOpenAiBackends()) {
    if (!b.available) continue;
    const n = native.get(b.id);
    if (!n?.isLmStudio) continue;
    for (const m of n.models) {
      if ((m.type || 'llm') !== 'llm') continue;
      const caps = ['completion'];
      if (m.capabilities?.vision) caps.push('vision');
      if (m.capabilities?.trained_for_tool_use) caps.push('tools');
      if (m.capabilities?.reasoning) caps.push('thinking');
      out.push({
        name: m.key,
        backend: b.id,
        parameterSize: m.params_string ?? null,
        sizeBytes: m.size_bytes ?? 0,
        capabilities: caps,
        contextLength: contextFor(m.key),
      });
    }
  }
  return out;
}
