/**
 * OpenAI-compatible upstreams (e.g. LM Studio on the GPU box) next to the Ollama backends.
 *
 * OPENAI_BACKENDS="lmstudio=http://192.168.0.106:1234/v1". A background loop probes each one's
 * /models and caches the model ids. The public OpenAI-compatible API (/v1/models,
 * /v1/chat/completions, /v1/completions) sends a request to one of these when it names a model
 * that one of them serves; everything else goes to Ollama as before.
 */
import { isPaused } from './gpuPauseState';
import {
  parseOpenAiBackends,
  routeToOpenAiBackend,
  type OpenAiBackendDef,
  type OpenAiCandidate,
} from './openaiBackendsCore';

export * from './openaiBackendsCore';

interface Health {
  available: boolean;
  models: string[] | null;
  lastCheckAt: string | null;
  error: string | null;
}

const intervalMs = Math.max(1000, parseInt(process.env.OPENAI_BACKENDS_HEALTH_INTERVAL_MS || '15000'));
const timeoutMs = Math.max(500, parseInt(process.env.OLLAMA_HEALTH_TIMEOUT_MS || '3000'));
const defs: OpenAiBackendDef[] = parseOpenAiBackends(process.env.OPENAI_BACKENDS);
const health = new Map<string, Health>(
  defs.map((d) => [d.id, { available: false, models: null, lastCheckAt: null, error: null }]),
);
let timer: NodeJS.Timeout | null = null;

async function probe(d: OpenAiBackendDef): Promise<void> {
  const h = health.get(d.id)!;
  try {
    const r = await fetch(`${d.baseUrl}/models`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const body = (await r.json()) as { data?: Array<{ id?: unknown }> };
    h.models = (body.data || []).map((m) => String(m.id ?? '')).filter(Boolean);
    h.available = true;
    h.error = null;
  } catch (err) {
    h.available = false;
    h.error = err instanceof Error ? err.message : String(err);
  }
  h.lastCheckAt = new Date().toISOString();
}

export function startOpenAiBackendHealth(): void {
  if (timer || defs.length === 0) return;
  const tick = () => { for (const d of defs) void probe(d); };
  tick();
  timer = setInterval(tick, intervalMs);
  timer.unref();
}

export function listOpenAiBackends() {
  return defs.map((d) => ({ id: d.id, url: d.baseUrl, ...health.get(d.id)! }));
}

/** Backend + upstream model id for a request's model, or null if no OpenAI-compatible backend serves it. */
export function routeOpenAiModel(model: string | null | undefined): { id: string; baseUrl: string; model: string } | null {
  const candidates: OpenAiCandidate[] = defs.map((d) => ({ id: d.id, available: health.get(d.id)!.available || isPaused(d.baseUrl), models: health.get(d.id)!.models }));
  const r = routeToOpenAiBackend(candidates, model);
  if (!r) return null;
  return { id: r.id, baseUrl: defs.find((d) => d.id === r.id)!.baseUrl, model: r.model };
}

/** Model entries (OpenAI /v1/models format) from every available OpenAI-compatible backend. */
export function openAiBackendModels(): Array<{ id: string; object: string; owned_by: string }> {
  const out: Array<{ id: string; object: string; owned_by: string }> = [];
  for (const d of defs) {
    const h = health.get(d.id)!;
    if (!h.available) continue;
    for (const id of h.models || []) out.push({ id, object: 'model', owned_by: d.id });
  }
  return out;
}
