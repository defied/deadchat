// Model calls go through the deadchat gateway like any other client, so the pipeline gets the same
// routing (Ollama backends, LM Studio, failover) as chat. Requests are marked as batch work: the
// gateway holds them while someone is chatting or a render is using the GPU.

import { ufoConfig } from './config';
import { fetchError, isTimeout } from '../../httpTimeouts';

const BATCH = { 'X-DeadChat-Priority': 'batch' };

/** A gateway refusal. `retryable` ones (backend offline, model not installed yet) wait instead of failing. */
export class GatewayError extends Error {
  constructor(message: string, public status: number, public code: string | null) {
    super(message);
  }
  get retryable(): boolean {
    return this.status === 503 || this.code === 'model_missing' || this.code === 'backend_offline';
  }
}

function headers(interactive: boolean): Record<string, string> {
  if (!ufoConfig.gatewayToken) throw new Error('UFO_GATEWAY_TOKEN is not set (deadchat-ufo-secret)');
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${ufoConfig.gatewayToken}`,
    ...(ufoConfig.backend ? { 'X-DeadChat-Backend': ufoConfig.backend } : {}),
    ...(interactive ? {} : BATCH),
  };
}

async function call<T>(method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number, interactive = false): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${ufoConfig.gatewayUrl}${path}`, {
      method,
      headers: headers(interactive),
      body: method === 'POST' ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    // Too slow is this task's problem: count the attempt, so one document can't block the queue.
    if (isTimeout(e)) throw new Error(`gateway ${path} timed out after ${Math.round(timeoutMs / 60_000)} min`);
    // The gateway itself (deadchat-backend) is restarting or unreachable: retry later.
    throw new GatewayError(`gateway ${path} unreachable: ${fetchError(e)}`, 503, 'gateway_unreachable');
  }
  let text: string;
  try {
    text = await r.text();
  } catch (e) {
    if (isTimeout(e)) throw new Error(`gateway ${path} timed out after ${Math.round(timeoutMs / 60_000)} min`);
    throw new GatewayError(`gateway ${path} dropped the connection: ${fetchError(e)}`, 503, 'gateway_unreachable');
  }
  if (!r.ok) {
    let code: string | null = null;
    try {
      code = (JSON.parse(text) as { code?: string }).code ?? null;
    } catch {
      /* not JSON */
    }
    if (!code && /model .*not found|not found, try pulling/i.test(text)) code = 'model_missing';
    throw new GatewayError(`gateway ${path} HTTP ${r.status}: ${text.slice(0, 300)}`, r.status, code);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`gateway ${path} returned non-JSON: ${text.slice(0, 200)}`);
  }
}

const post = <T>(path: string, body: unknown, timeoutMs: number, interactive = false) => call<T>('POST', path, body, timeoutMs, interactive);

export interface ModelCheck {
  model: string;
  ok: boolean;
  where: string | null; // the pinned Ollama backend, or the LM Studio-style backend serving it
  note: string;
}

/**
 * Make sure a model is available on the pinned backend: installed in its Ollama, or served by an
 * OpenAI-compatible server (LM Studio on the GPU box). Pulls it into Ollama when it's missing.
 */
export async function ensureModel(model: string): Promise<ModelCheck> {
  try {
    await post('/api/show', { model }, 30_000, true);
    return { model, ok: true, where: ufoConfig.backend, note: 'installed' };
  } catch (e) {
    if (!(e instanceof GatewayError) || e.code !== 'model_missing') {
      return { model, ok: false, where: null, note: (e as Error).message };
    }
  }
  const served = await call<{ data?: Array<{ id: string; owned_by?: string }> }>('GET', '/v1/models', undefined, 30_000, true).catch(() => ({ data: [] }));
  const other = served.data?.find((m) => m.id === model && m.owned_by && m.owned_by !== ufoConfig.backend && m.owned_by !== 'ollama' && m.owned_by !== 'library');
  if (other) return { model, ok: true, where: other.owned_by!, note: 'served by an OpenAI-compatible backend' };
  if (!ufoConfig.autoPull) return { model, ok: false, where: null, note: `not installed on ${ufoConfig.backend} (UFO_AUTO_PULL is off)` };
  console.log(`[ufo] pulling ${model} on ${ufoConfig.backend}…`);
  try {
    await post('/api/pull', { model }, 2 * 60 * 60_000, true);
    return { model, ok: true, where: ufoConfig.backend, note: 'installed now (pulled)' };
  } catch (e) {
    return { model, ok: false, where: null, note: `pull failed: ${(e as Error).message}` };
  }
}

export interface ChatOpts {
  model: string;
  system?: string;
  user: string;
  /** Base64 JPEG/PNG images (no data: prefix). */
  images?: string[];
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  /** Let the model think first (default: UFO_THINKING). */
  thinking?: boolean;
}

/** Models served by LM Studio rather than Ollama: only reachable through /v1. */
const v1Only = new Set<string>();

/** If a server or model doesn't know the option that turns thinking off, ask again without it. */
async function withoutThinking<T>(thinking: boolean, off: Record<string, unknown>, send: (extra: Record<string, unknown>) => Promise<T>): Promise<T> {
  if (thinking) return send({});
  try {
    return await send(off);
  } catch (e) {
    if (e instanceof GatewayError && e.status === 400 && /reasoning|think/i.test(e.message)) return send({});
    throw e;
  }
}

/**
 * One chat reply. Ollama models go through its own /api/chat, the only endpoint that accepts a context
 * size (/v1 has no such option). LM Studio models go through /v1; deadchat sets their window on load.
 */
export async function chat(o: ChatOpts): Promise<string> {
  const thinking = o.thinking ?? ufoConfig.thinking;
  const timeoutMs = o.timeoutMs ?? 30 * 60_000;
  const system = o.system ? [{ role: 'system', content: o.system }] : [];
  if (!v1Only.has(o.model)) {
    try {
      const resp = await withoutThinking(thinking, { think: false }, (extra) =>
        post<{ message?: { content?: string } }>('/api/chat', {
          model: o.model,
          messages: [...system, { role: 'user', content: o.user, ...(o.images?.length ? { images: o.images } : {}) }],
          stream: false,
          options: { num_ctx: ufoConfig.numCtx, temperature: o.temperature ?? 0, num_predict: o.maxTokens ?? 4096 },
          ...extra,
        }, timeoutMs));
      return stripThinking(resp.message?.content ?? '');
    } catch (e) {
      if (!(e instanceof GatewayError) || e.code !== 'model_missing') throw e;
      const served = await call<{ data?: Array<{ id: string }> }>('GET', '/v1/models', undefined, 30_000, true).catch(() => ({ data: [] }));
      if (!served.data?.some((m) => m.id === o.model)) throw e;
      v1Only.add(o.model);
    }
  }
  const content = o.images?.length
    ? [
        { type: 'text', text: o.user },
        ...o.images.map((b64) => ({ type: 'image_url', image_url: { url: `data:image/${b64.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${b64}` } })),
      ]
    : o.user;
  const resp = await withoutThinking(thinking, { reasoning_effort: 'none' }, (extra) =>
    post<{ choices?: Array<{ message?: { content?: string } }> }>('/v1/chat/completions', {
      model: o.model,
      messages: [...system, { role: 'user', content }],
      stream: false,
      temperature: o.temperature ?? 0,
      max_tokens: o.maxTokens ?? 4096,
      ...extra,
    }, timeoutMs));
  return stripThinking(resp.choices?.[0]?.message?.content ?? '');
}

/** Thinking models sometimes leave their reasoning in the reply. */
export function stripThinking(s: string): string {
  return s.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/** Embeddings for one or more texts. `interactive` (a search someone is waiting on) skips the batch queue. */
export async function embed(texts: string[], interactive = false): Promise<number[][]> {
  if (!texts.length) return [];
  const resp = await post<{ data?: Array<{ embedding: number[]; index: number }> }>(
    '/v1/embeddings',
    { model: ufoConfig.embedModel, input: texts.map((t) => t.slice(0, 8000)) },
    interactive ? 60_000 : 5 * 60_000,
    interactive,
  );
  const data = (resp.data ?? []).slice().sort((a, b) => a.index - b.index);
  if (data.length !== texts.length) throw new Error(`embedding model returned ${data.length} vectors for ${texts.length} texts`);
  return data.map((d) => d.embedding);
}
