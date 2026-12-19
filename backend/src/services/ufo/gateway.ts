// Model calls go through the deadchat gateway like any other client, so the pipeline gets the same
// routing (Ollama backends, LM Studio, failover) as chat. Requests are marked as batch work: the
// gateway holds them while someone is chatting or a render is using the GPU.

import { ufoConfig } from './config';

const BATCH = { 'X-DeadChat-Priority': 'batch' };

function headers(interactive: boolean): Record<string, string> {
  if (!ufoConfig.gatewayToken) throw new Error('UFO_GATEWAY_TOKEN is not set (create a dc_live_ token under API access)');
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${ufoConfig.gatewayToken}`, ...(interactive ? {} : BATCH) };
}

async function post<T>(path: string, body: unknown, timeoutMs: number, interactive = false): Promise<T> {
  const r = await fetch(`${ufoConfig.gatewayUrl}${path}`, {
    method: 'POST',
    headers: headers(interactive),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`gateway ${path} HTTP ${r.status}: ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`gateway ${path} returned non-JSON: ${text.slice(0, 200)}`);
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
}

/** One chat completion (OpenAI-compatible, so it works for Ollama and LM Studio models alike). */
export async function chat(o: ChatOpts): Promise<string> {
  const content = o.images?.length
    ? [
        { type: 'text', text: o.user },
        ...o.images.map((b64) => ({ type: 'image_url', image_url: { url: `data:image/${b64.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${b64}` } })),
      ]
    : o.user;
  const messages = [...(o.system ? [{ role: 'system', content: o.system }] : []), { role: 'user', content }];
  const resp = await post<{ choices?: Array<{ message?: { content?: string; reasoning_content?: string } }> }>(
    '/v1/chat/completions',
    {
      model: o.model,
      messages,
      stream: false,
      temperature: o.temperature ?? 0,
      max_tokens: o.maxTokens ?? 4096,
    },
    o.timeoutMs ?? 15 * 60_000,
  );
  const text = resp.choices?.[0]?.message?.content ?? '';
  return stripThinking(text);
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
