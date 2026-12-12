/**
 * Pure logic for openaiBackends.ts (no I/O, unit-tested).
 *
 * OpenAI-compatible upstreams (e.g. LM Studio) serve models that Ollama can't run well, such as
 * Andy-4.2 (its makers recommend LM Studio). They only take part in the OpenAI-compatible public
 * API: /v1/models and /v1/chat/completions, /v1/completions.
 */

export interface OpenAiBackendDef {
  id: string;
  /** base URL including /v1, without a trailing slash, e.g. http://192.168.0.106:1234/v1 */
  baseUrl: string;
}

/** Parse "id=url,id=url". A URL without a path gets /v1. Bad entries are skipped. */
export function parseOpenAiBackends(spec: string | undefined): OpenAiBackendDef[] {
  const out: OpenAiBackendDef[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of (spec || '').split(',').entries()) {
    const entry = raw.trim();
    if (!entry) continue;
    const eq = entry.indexOf('=');
    const id = (eq > 0 ? entry.slice(0, eq) : `openai-${i + 1}`).trim();
    const url = (eq > 0 ? entry.slice(eq + 1) : entry).trim();
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      continue;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    const path = u.pathname.replace(/\/+$/, '') || '/v1';
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, baseUrl: `${u.protocol}//${u.host}${path}` });
  }
  return out;
}

/**
 * Which model id on this backend a request means. Exact match first, then case-insensitive, then a
 * namespaced id ("mindcraft-ce/andy-4.2" for "andy-4.2"), then a quantization suffix
 * ("andy-4.2@q4_k_m" or "andy-4.2-gguf" for "andy-4.2"). Null when the backend doesn't serve it.
 */
export function matchModel(requested: string | null | undefined, served: string[] | null): string | null {
  if (!requested || !served || served.length === 0) return null;
  if (served.includes(requested)) return requested;
  const want = requested.toLowerCase();
  const lower = served.map((s) => s.toLowerCase());
  let i = lower.indexOf(want);
  if (i >= 0) return served[i];
  i = lower.findIndex((s) => s.endsWith(`/${want}`));
  if (i >= 0) return served[i];
  const base = (s: string) => s.split('/').pop()!.replace(/@.*$/, '').replace(/[-_.]gguf$/, '');
  i = lower.findIndex((s) => base(s) === want);
  return i >= 0 ? served[i] : null;
}

export interface OpenAiCandidate {
  id: string;
  available: boolean;
  models: string[] | null;
}

/** The first available OpenAI-compatible backend that serves the model, with its own model id. */
export function routeToOpenAiBackend(
  candidates: OpenAiCandidate[],
  requested: string | null | undefined,
): { id: string; model: string } | null {
  for (const c of candidates) {
    if (!c.available) continue;
    const model = matchModel(requested, c.models);
    if (model) return { id: c.id, model };
  }
  return null;
}
