import { ensureLoaded } from '../services/lmstudio';
import { Router, Request, Response, NextFunction } from 'express';
import { authenticateApiToken } from '../middleware/apiToken';
import { adminOnly } from '../middleware/adminOnly';
import { getOllamaUrl } from '../services/appSettings';
import {
  getOptionsForModel,
  getEnabledModels,
  listModelSettings,
  upsertModelSettings,
  deleteModelSettings,
} from '../services/modelSettings';
import { logUsage } from '../services/usage';
import { listBackends, requestHasImages, routeApiRequest, runWithBackendUrl } from '../services/ollamaBackends';
import { hasModel } from '../services/ollamaBackendsCore';
import { getModelCapabilities } from '../services/chatModels';
import { openAiBackendModels, routeOpenAiModel } from '../services/openaiBackends';
import { gpuPriority } from '../services/gpuPriority';
import { gpuFetch, GpuPausedError, pauseFor, whenRunning } from '../services/gpuPauseState';
import { sendPaused } from '../middleware/holdWhilePaused';

import { feedbackMarkdown, listFeedback, updateFeedback } from '../services/screenplay/assistant/feedback';

const router = Router();
const auth = authenticateApiToken;

/**
 * Send a request that names a model to an online backend that has that model.
 * Used for requests whose model must not be swapped (embeddings, /api/show).
 */
/**
 * `X-DeadChat-Backend: <id>` pins a request to one Ollama backend: no failover to another backend
 * and no default-model substitution. Batch work (the UFO pipeline) uses it so it always runs on the
 * GPU box with the model it asked for, and fails loudly (and retryably) instead of quietly landing
 * on the Mac. Returns true when it handled routing (or answered with an error).
 */
function pinnedBackend(req: Request, res: Response, next: NextFunction): boolean {
  const pin = String(req.headers['x-deadchat-backend'] ?? '').trim();
  if (!pin) return false;
  const b = listBackends().find((x) => x.id === pin);
  if (!b) {
    res.status(400).json({ error: `Unknown backend "${pin}"`, code: 'unknown_backend' });
    return true;
  }
  if (!b.available) {
    res.status(503).json({ error: `Backend "${pin}" is offline (${b.error || 'not responding'})`, code: 'backend_offline' });
    return true;
  }
  const model = typeof req.body?.model === 'string' ? req.body.model : null;
  if (model && b.models !== null && !hasModel(b.models, model)) {
    res.status(404).json({ error: `Model "${model}" is not installed on ${pin}`, code: 'model_missing' });
    return true;
  }
  res.setHeader('X-DeadChat-Backend', b.id);
  runWithBackendUrl(b.url, next);
  return true;
}

function byModel(req: Request, res: Response, next: NextFunction): void {
  if (pinnedBackend(req, res, next)) return;
  const model = typeof req.body?.model === 'string' ? req.body.model : null;
  const route = routeApiRequest(model, false);
  res.setHeader('X-DeadChat-Backend', route.id);
  runWithBackendUrl(route.url, next);
}

/**
 * Like byModel, but for generation requests: when no online backend has the
 * requested model, use the first online backend's default model instead.
 * Requests carrying images only fall back to a default that can see images;
 * otherwise they get a 400 explaining why.
 */
async function byModelWithFallback(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (pinnedBackend(req, res, next)) return;
    const model = typeof req.body?.model === 'string' ? req.body.model : null;
    const route = routeApiRequest(model, true);
    if (route.substituted && route.model) {
      if (requestHasImages(req.body)) {
        const caps = await runWithBackendUrl(route.url, () => getModelCapabilities(route.model!));
        if (!caps.includes('vision')) {
          res.status(400).json({
            error:
              `No online backend has model "${model}", and ${route.id}'s default model ` +
              `"${route.model}" can't read images.`,
          });
          return;
        }
      }
      console.log(`[public-api] model "${model}" not on any online backend; using ${route.id}'s default "${route.model}"`);
      req.body = { ...req.body, model: route.model };
      res.setHeader('X-DeadChat-Model', route.model);
    }
    res.setHeader('X-DeadChat-Backend', route.id);
    runWithBackendUrl(route.url, next);
  } catch (err) {
    next(err);
  }
}

/** GET `path` from every available backend and merge the model lists (first backend wins on duplicates). */
type JsonObject = Record<string, unknown>;

async function mergedModelLists(
  path: string,
  listKey: 'models' | 'data',
  nameKey: 'name' | 'id',
): Promise<{ status: number; body: JsonObject }> {
  const up = listBackends().filter((b) => b.available);
  const results: Array<JsonObject | null> = await Promise.all(
    up.map(async (b) => {
      try {
        const r = await fetch(`${b.url}${path}`, { signal: AbortSignal.timeout(5000) });
        return r.ok ? ((await r.json()) as JsonObject) : null;
      } catch {
        return null;
      }
    }),
  );
  const ok = results.filter((x): x is JsonObject => x !== null);
  if (ok.length === 0) throw new Error('no Ollama backend reachable');
  const seen = new Set<string>();
  const merged: Array<Record<string, unknown>> = [];
  for (const body of ok) {
    for (const item of (body[listKey] as Array<Record<string, unknown>> | undefined) ?? []) {
      const name = String(item[nameKey] ?? '');
      if (seen.has(name)) continue;
      seen.add(name);
      merged.push(item);
    }
  }
  return { status: 200, body: { ...ok[0], [listKey]: merged } };
}

/**
 * Aborts when the client hangs up before we've answered. Without it the model keeps writing a reply
 * nobody will read, and every later request waits behind it.
 */
function whileConnected(res: Response): AbortSignal {
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });
  return ac.signal;
}

/**
 * The machine is paused (Admin). API clients get a 503 they can retry rather than a connection held
 * open for as long as the pause lasts. A reply already streaming ends with an error event.
 */
function pausedReply(err: unknown, res: Response): boolean {
  if (!(err instanceof GpuPausedError)) return false;
  if (!res.headersSent) {
    sendPaused(res, err);
  } else {
    const line = JSON.stringify({ error: err.message, code: err.code });
    const sse = String(res.getHeader('Content-Type') ?? '').includes('event-stream');
    if (!res.writableEnded) res.end(sse ? `data: ${line}\n\n` : `${line}\n`);
  }
  return true;
}

async function proxyJson(
  upstreamPath: string,
  method: 'GET' | 'POST' | 'DELETE',
  body: unknown,
  res: Response,
  usesModel = false
): Promise<void> {
  try {
    const send = usesModel ? (url: string, init: RequestInit) => gpuFetch(url, init, { whenPaused: 'throw' }) : fetch;
    const resp = await send(`${getOllamaUrl()}${upstreamPath}`, {
      method,
      signal: whileConnected(res),
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    res.status(resp.status);
    const ct = resp.headers.get('content-type');
    if (ct) res.setHeader('Content-Type', ct);
    res.send(text);
  } catch (err) {
    if (pausedReply(err, res)) return;
    const msg = err instanceof Error ? err.message : String(err);
    res.status(502).json({ error: `Upstream Ollama unreachable: ${msg}` });
  }
}

async function proxyStream(
  upstreamPath: string,
  body: unknown,
  req: Request,
  res: Response,
  onDone?: (stats: { promptTokens: number; evalTokens: number; model: string }) => void
): Promise<void> {
  const started = Date.now();
  let promptTokens = 0;
  let evalTokens = 0;
  let model = '';

  const stream = async (signal: AbortSignal): Promise<void> => {
    const upstream = await fetch(`${getOllamaUrl()}${upstreamPath}`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    res.status(upstream.status);
    const ct = upstream.headers.get('content-type') || 'application/x-ndjson';
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'no-cache');

    if (!upstream.ok || !upstream.body) {
      const text = await upstream.text();
      res.send(text);
      return;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let clientClosed = false;
    req.on('close', () => {
      clientClosed = true;
      reader.cancel().catch(() => undefined);
    });

    while (true) {
      const { done, value } = await reader.read();
      if (done || clientClosed) break;
      const chunk = decoder.decode(value, { stream: true });
      buffer += chunk;
      res.write(chunk);

      // Parse NDJSON lines to extract final token counts for usage logging
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed.model) model = parsed.model;
          if (parsed.prompt_eval_count) promptTokens = parsed.prompt_eval_count;
          if (parsed.eval_count) evalTokens = parsed.eval_count;
        } catch {
          // non-JSON, ignore
        }
      }
    }
    if (buffer.trim()) {
      try {
        // A reply that isn't streamed is one JSON object without a newline.
        const parsed = JSON.parse(buffer);
        model = parsed.model || model;
        promptTokens = parsed.prompt_eval_count || promptTokens;
        evalTokens = parsed.eval_count || evalTokens;
      } catch {
        // not JSON, ignore
      }
    }
    res.end();
  };

  try {
    await whenRunning(getOllamaUrl(), stream, { signal: whileConnected(res), whenPaused: 'throw' });
  } catch (err) {
    if (pausedReply(err, res)) {
      // answered
    } else if (!res.headersSent) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(502).json({ error: `Upstream Ollama unreachable: ${msg}` });
    } else {
      res.end();
    }
  } finally {
    const duration = Date.now() - started;
    try {
      logUsage(req.user!.id, null, `public:${upstreamPath}`, model || null, promptTokens, evalTokens, duration);
    } catch {
      // never fail request on logging failure
    }
    if (onDone) onDone({ promptTokens, evalTokens, model });
  }
}

function mergeOptions(
  model: string | undefined,
  clientOptions: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!model) return clientOptions;
  const serverOptions = getOptionsForModel(model);
  if (Object.keys(serverOptions).length === 0 && !clientOptions) return undefined;
  return { ...serverOptions, ...(clientOptions || {}) };
}

function filterTags(data: unknown): unknown {
  const enabled = getEnabledModels();
  if (enabled.length === 0) return data;
  if (typeof data !== 'object' || data === null) return data;
  const obj = data as { models?: Array<{ name?: string; model?: string }> };
  if (!Array.isArray(obj.models)) return data;
  const filtered = obj.models.filter((m) => {
    const name = m.model || m.name;
    return typeof name === 'string' && (enabled.includes(name) || enabled.includes(name.split(':')[0]));
  });
  return { ...obj, models: filtered };
}

// ========== Ollama-native ==========

router.get('/api/tags', auth, async (_req, res) => {
  try {
    const merged = await mergedModelLists('/api/tags', 'models', 'name');
    res.status(merged.status).json(filterTags(merged.body));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(502).json({ error: `Upstream Ollama unreachable: ${msg}` });
  }
});

router.get('/api/version', auth, (_req, res) => {
  proxyJson('/api/version', 'GET', undefined, res);
});

router.get('/api/ps', auth, (_req, res) => {
  proxyJson('/api/ps', 'GET', undefined, res);
});

/**
 * Install a model on one backend (admin tokens only): `X-DeadChat-Backend` names it. Waits until the
 * download is done. The UFO worker uses it to install its own models on the GPU box.
 */
router.post('/api/pull', auth, adminOnly, async (req, res) => {
  const pin = String(req.headers['x-deadchat-backend'] ?? '').trim();
  const name = typeof req.body?.model === 'string' ? req.body.model : typeof req.body?.name === 'string' ? req.body.name : '';
  const b = listBackends().find((x) => x.id === pin);
  if (!b || !name) {
    res.status(400).json({ error: 'X-DeadChat-Backend (a backend id) and model are required' });
    return;
  }
  if (!b.available) {
    res.status(503).json({ error: `Backend "${pin}" is offline`, code: 'backend_offline' });
    return;
  }
  try {
    const r = await fetch(`${b.url}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name, stream: false }),
      signal: AbortSignal.timeout(2 * 60 * 60_000),
    });
    const text = await r.text();
    res.status(r.status).type('application/json').send(text || '{}');
  } catch (err) {
    res.status(502).json({ error: `Pull on ${pin} failed: ${err instanceof Error ? err.message : String(err)}` });
  }
});

router.post('/api/show', auth, byModel, (req, res) => {
  proxyJson('/api/show', 'POST', req.body, res);
});

router.post('/api/chat', auth, gpuPriority, byModelWithFallback, (req, res) => {
  const body = { ...req.body, options: mergeOptions(req.body?.model, req.body?.options) };
  if (body.options === undefined) delete body.options;
  proxyStream('/api/chat', body, req, res);
});

router.post('/api/generate', auth, gpuPriority, byModelWithFallback, (req, res) => {
  const body = { ...req.body, options: mergeOptions(req.body?.model, req.body?.options) };
  if (body.options === undefined) delete body.options;
  proxyStream('/api/generate', body, req, res);
});

router.post('/api/embeddings', auth, gpuPriority, byModel, (req, res) => {
  proxyJson('/api/embeddings', 'POST', req.body, res, true);
});

router.post('/api/embed', auth, gpuPriority, byModel, (req, res) => {
  proxyJson('/api/embed', 'POST', req.body, res, true);
});

// ========== OpenAI-compatible upstreams (LM Studio etc.) ==========

/**
 * A request for a model that an OpenAI-compatible backend (OPENAI_BACKENDS, e.g. LM Studio)
 * serves goes there, unchanged except for the backend's own model id. Anything else continues to
 * the Ollama routing (byModelWithFallback).
 */
function toOpenAiBackend(upstreamPath: '/chat/completions' | '/completions' | '/embeddings') {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const route = routeOpenAiModel(typeof req.body?.model === 'string' ? req.body.model : null);
    if (!route) { next(); return; }
    const started = Date.now();
    const paused = pauseFor(route.baseUrl);
    if (paused) { sendPaused(res, new GpuPausedError(paused.id)); return; }
    // Same context window as on Ollama: LM Studio sets it at load time, not per request.
    try { await ensureLoaded(route.id, route.baseUrl, route.model); } catch { /* request still goes through */ }
    let promptTokens = 0;
    let evalTokens = 0;
    const stream = async (signal: AbortSignal): Promise<void> => {
      const upstream = await fetch(`${route.baseUrl}${upstreamPath}`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...req.body, model: route.model }),
      });
      res.status(upstream.status);
      res.setHeader('X-DeadChat-Backend', route.id);
      if (route.model !== req.body.model) res.setHeader('X-DeadChat-Model', route.model);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
      res.setHeader('Cache-Control', 'no-cache');
      if (!upstream.body) { res.send(await upstream.text()); return; }
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let tail = '';
      let clientClosed = false;
      req.on('close', () => { clientClosed = true; reader.cancel().catch(() => undefined); });
      while (true) {
        const { done, value } = await reader.read();
        if (done || clientClosed) break;
        const chunk = decoder.decode(value, { stream: true });
        res.write(chunk);
        tail = (tail + chunk).slice(-4000);  // usage is in the last JSON object / SSE event
      }
      res.end();
      const m = tail.match(/"prompt_tokens"\s*:\s*(\d+)[\s\S]*?"completion_tokens"\s*:\s*(\d+)/);
      if (m) { promptTokens = Number(m[1]); evalTokens = Number(m[2]); }
    };
    try {
      await whenRunning(route.baseUrl, stream, { signal: whileConnected(res), whenPaused: 'throw' });
    } catch (err) {
      if (pausedReply(err, res)) {
        // answered
      } else if (!res.headersSent) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(502).json({ error: `Upstream ${route.id} unreachable: ${msg}` });
      } else {
        res.end();
      }
    } finally {
      try {
        logUsage(req.user!.id, null, `public:/v1${upstreamPath}`, route.model, promptTokens, evalTokens, Date.now() - started);
      } catch {
        // never fail a request on logging failure
      }
    }
  };
}

// ========== OpenAI-compatible (passthrough to Ollama's /v1/*) ==========

router.get('/v1/models', auth, async (_req, res) => {
  try {
    const merged = await mergedModelLists('/v1/models', 'data', 'id');
    const data: unknown = merged.body;
    const resp = { status: merged.status };
    const enabled = getEnabledModels();
    if (enabled.length > 0 && typeof data === 'object' && data !== null) {
      const obj = data as { data?: Array<{ id?: string }> };
      if (Array.isArray(obj.data)) {
        obj.data = obj.data.filter((m) =>
          typeof m.id === 'string' && (enabled.includes(m.id) || enabled.includes(m.id.split(':')[0]))
        );
      }
    }
    // models served by OpenAI-compatible backends (LM Studio), not filtered by the Ollama enable-list
    if (typeof data === 'object' && data !== null && Array.isArray((data as { data?: unknown[] }).data)) {
      const list = (data as { data: Array<{ id?: string }> }).data;
      const have = new Set(list.map((m) => m.id));
      for (const m of openAiBackendModels()) if (!have.has(m.id)) list.push(m);
    }
    res.status(resp.status).json(data);
  } catch (err) {
    // Ollama down: still list what the OpenAI-compatible backends serve
    const extra = openAiBackendModels();
    if (extra.length) { res.json({ object: 'list', data: extra }); return; }
    const msg = err instanceof Error ? err.message : String(err);
    res.status(502).json({ error: `Upstream Ollama unreachable: ${msg}` });
  }
});

router.post('/v1/chat/completions', auth, gpuPriority, toOpenAiBackend('/chat/completions'), byModelWithFallback, (req, res) => {
  const serverOptions = req.body?.model ? getOptionsForModel(req.body.model) : {};
  const body = { ...serverOptions, ...req.body };
  proxyStream('/v1/chat/completions', body, req, res);
});

router.post('/v1/completions', auth, gpuPriority, toOpenAiBackend('/completions'), byModelWithFallback, (req, res) => {
  const serverOptions = req.body?.model ? getOptionsForModel(req.body.model) : {};
  const body = { ...serverOptions, ...req.body };
  proxyStream('/v1/completions', body, req, res);
});

router.post('/v1/embeddings', auth, gpuPriority, toOpenAiBackend('/embeddings'), byModel, (req, res) => {
  proxyJson('/v1/embeddings', 'POST', req.body, res, true);
});

// Improvement ideas for the screenplay section, so Claude can review them with an admin's token:
//   GET /v1/screenplay-feedback?status=new[&format=md]   PATCH /v1/screenplay-feedback/:id {status, note}
const feedbackRoute = (fn: (req: Request, res: Response) => void) => (req: Request, res: Response) => {
  try {
    fn(req, res);
  } catch (e) {
    res.status((e as { status?: number }).status ?? 500).json({ error: (e as Error).message });
  }
};
router.get('/v1/screenplay-feedback', auth, adminOnly, feedbackRoute((req, res) => {
  const list = listFeedback(typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined);
  if (req.query.format === 'md') res.type('text/markdown').send(feedbackMarkdown(list));
  else res.json({ feedback: list });
}));
router.patch('/v1/screenplay-feedback/:id', auth, adminOnly, feedbackRoute((req, res) => {
  res.json({ feedback: updateFeedback(Number(req.params.id), req.body ?? {}) });
}));

// ========== Admin (API token + admin role) ==========
// These mirror /api/admin/model-settings and /api/ollama/models but accept
// the long-lived dc_live_* API token instead of a JWT session, so external
// tools (e.g. the vs-dead-claude extension) can manage the enable-list
// without a separate login flow. Mounted under /api/admin-ext/* so the
// ingress (which only routes /api, /v1, /ws to the backend) reaches them
// without colliding with the SPA's /admin page route.

router.get('/api/admin-ext/ollama-models', auth, adminOnly, async (_req, res) => {
  try {
    const resp = await fetch(`${getOllamaUrl()}/api/tags`);
    const data = await resp.json();
    res.status(resp.status).json(data);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(502).json({ error: `Upstream Ollama unreachable: ${msg}` });
  }
});

router.get('/api/admin-ext/model-settings', auth, adminOnly, (_req, res) => {
  res.json({ settings: listModelSettings() });
});

router.put('/api/admin-ext/model-settings/:model', auth, adminOnly, (req, res) => {
  const model = req.params.model as string;
  const { options, enabled } = req.body || {};
  const opts = (typeof options === 'object' && options !== null && !Array.isArray(options))
    ? options as Record<string, unknown>
    : {};
  const s = upsertModelSettings(model, opts, enabled !== false);
  res.json({ settings: s });
});

router.delete('/api/admin-ext/model-settings/:model', auth, adminOnly, (req, res) => {
  const ok = deleteModelSettings(req.params.model as string);
  if (!ok) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.json({ message: 'Deleted' });
});

export default router;
