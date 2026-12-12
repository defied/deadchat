/**
 * Pure helpers for running LM Studio next to Ollama on one GPU.
 *
 * LM Studio fixes a model's context window when it loads the model (Ollama takes num_ctx on every
 * request). To keep both at the same settings, DeadChat loads LM Studio models with the context it
 * would have sent Ollama: the model's num_ctx from Admin → Models, else the LMSTUDIO_PIN value, else
 * CHAT_NUM_CTX.
 */

export interface LmInstance {
  id: string;
  config?: { context_length?: number; flash_attention?: boolean; [k: string]: unknown };
}

export interface LmModel {
  key: string;
  type?: string;
  display_name?: string;
  params_string?: string | null;
  size_bytes?: number;
  max_context_length?: number;
  capabilities?: { vision?: boolean; trained_for_tool_use?: boolean; reasoning?: unknown };
  loaded_instances?: LmInstance[];
}

/** LMSTUDIO_PIN="andy-4.2=16384,other-model" → models DeadChat keeps loaded (context optional). */
export function parsePins(spec: string | undefined): Array<{ model: string; context: number | null }> {
  if (!spec) return [];
  return spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [model, ctx] = s.split('=').map((x) => x.trim());
      const n = Number(ctx);
      return { model, context: ctx && Number.isFinite(n) && n > 0 ? Math.floor(n) : null };
    })
    .filter((p) => p.model);
}

/** Native API root for an OpenAI-compatible base URL: http://h:1234/v1 → http://h:1234 */
export function nativeRoot(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

const norm = (s: string) => s.toLowerCase();

/** The downloaded LLM a request's model name refers to (exact key, then publisher/key, then prefix). */
export function findModel(models: LmModel[], name: string): LmModel | null {
  const llms = models.filter((m) => (m.type || 'llm') === 'llm');
  const n = norm(name);
  return (
    llms.find((m) => norm(m.key) === n) ||
    llms.find((m) => norm(m.key).endsWith('/' + n) || n.endsWith('/' + norm(m.key))) ||
    llms.find((m) => norm(m.key).startsWith(n)) ||
    null
  );
}

export type LoadPlan =
  | { action: 'ok'; key: string; context: number }
  | { action: 'load'; key: string; unload: string[] }
  | { action: 'missing' };

/**
 * What to do so `name` is loaded with at least `context` tokens. A loaded instance with a smaller
 * window is unloaded and the model loaded again: requests longer than the window would be cut off.
 */
export function planLoad(models: LmModel[], name: string, context: number): LoadPlan {
  const m = findModel(models, name);
  if (!m) return { action: 'missing' };
  const want = m.max_context_length ? Math.min(context, m.max_context_length) : context;
  const inst = m.loaded_instances || [];
  const good = inst.find((i) => (i.config?.context_length ?? 0) >= want);
  if (good) return { action: 'ok', key: m.key, context: good.config?.context_length ?? want };
  return { action: 'load', key: m.key, unload: inst.map((i) => i.id) };
}

export interface OllamaLoaded {
  name: string;
  size_vram?: number;
}

/** Ollama models to unload to make room, largest first, never the ones in `keep`. */
export function evictionOrder(loaded: OllamaLoaded[], keep: string[]): string[] {
  const k = new Set(keep.map(norm));
  const base = (s: string) => norm(s).replace(/:latest$/, '');
  return loaded
    .filter((m) => !k.has(norm(m.name)) && !k.has(base(m.name)))
    .sort((a, b) => (b.size_vram ?? 0) - (a.size_vram ?? 0))
    .map((m) => m.name);
}

export function sameHost(a: string, b: string): boolean {
  try {
    return new URL(a).hostname === new URL(b).hostname;
  } catch {
    return false;
  }
}
