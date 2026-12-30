// Pausing a machine: Admin's "Pause PC" / "Pause Mac" button.
//
// An endpoint is a machine DeadChat runs models on: an Ollama backend plus whatever else is
// configured on the same host (LM Studio, ComfyUI, speech, medical models). Pausing it stops the
// work DeadChat has there, unloads every model from its memory and holds new work until it's
// resumed (see gpuPauseState.ts for how callers wait).

import { getComfyuiUrl } from './comfyuiSettings';
import { getTtsUrl } from './ttsSettings';
import { medServiceUrl } from './cases/medService';
import { listBackends, probeBackendsNow } from './ollamaBackends';
import { listOpenAiBackends } from './openaiBackends';
import { loadedInstances, unloadAll as unloadLmStudio } from './lmstudio';
import { finishingOn, hostOf, pausedHosts, setPausedHost, settledOn } from './gpuPauseState';

type Kind = 'ollama' | 'lmstudio' | 'comfyui' | 'tts' | 'medical';
interface Service {
  kind: Kind;
  id: string;
  url: string;
}
export interface Endpoint {
  id: string;
  label: string;
  host: string;
  services: Service[];
}

const SERVICE_LABEL: Record<Kind, string> = {
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  comfyui: 'ComfyUI',
  tts: 'Speech',
  medical: 'Medical models',
};

export const timing = { settleMs: 8000, sweepEveryMs: 3000, sweepForMs: 60_000 };

function labelFor(id: string): string {
  if (/mac/i.test(id)) return 'Mac';
  if (/^(gpu-?box|pc|windows)$/i.test(id)) return 'PC';
  return id;
}

export function listEndpoints(): Endpoint[] {
  const services: Service[] = [
    ...listBackends().map((b): Service => ({ kind: 'ollama', id: b.id, url: b.url })),
    ...listOpenAiBackends().map((b): Service => ({ kind: 'lmstudio', id: b.id, url: b.url })),
    { kind: 'comfyui', id: 'comfyui', url: getComfyuiUrl() },
    { kind: 'tts', id: 'tts', url: getTtsUrl() },
    { kind: 'medical', id: 'medical', url: medServiceUrl() },
  ];
  const byHost = new Map<string, Endpoint>();
  for (const s of services) {
    const host = hostOf(s.url);
    const e = byHost.get(host);
    if (e) e.services.push(s);
    else byHost.set(host, { id: s.id, label: labelFor(s.id), host, services: [s] });
  }
  // A paused machine whose URL has since changed must still be resumable.
  for (const [host, r] of pausedHosts()) {
    if (!byHost.has(host)) byHost.set(host, { id: r.id, label: `${labelFor(r.id)} (${host})`, host, services: [] });
  }
  return [...byHost.values()];
}

export function pauseStatus() {
  return listEndpoints().map((e) => {
    const p = pausedHosts().get(e.host);
    return {
      id: e.id,
      label: e.label,
      host: e.host,
      services: e.services.map((s) => SERVICE_LABEL[s.kind]),
      backends: e.services.filter((s) => s.kind === 'ollama' || s.kind === 'lmstudio').map((s) => s.id),
      paused: !!p,
      since: p?.since ?? null,
      by: p?.by ?? null,
    };
  });
}

// ── what's loaded, and unloading it ──────────────────────────────────────────

async function json<T>(url: string, body?: unknown, ms = 5000): Promise<T | null> {
  try {
    const r = await fetch(url, {
      ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(ms),
    });
    return r.ok ? ((await r.json().catch(() => ({}))) as T) : null;
  } catch {
    return null;
  }
}

const base = (url: string) => url.replace(/\/$/, '');

/** Models a service has in memory, or null when it can't be asked. */
async function loadedOn(s: Service): Promise<string[] | null> {
  if (s.kind === 'ollama') {
    const d = await json<{ models?: Array<{ name: string }> }>(`${s.url}/api/ps`);
    return d ? (d.models ?? []).map((m) => m.name) : null;
  }
  if (s.kind === 'lmstudio') return (await loadedInstances(s.id, s.url))?.map((i) => i.model) ?? null;
  if (s.kind === 'tts') {
    const d = await json<{ model_loaded?: boolean }>(`${base(s.url)}/health`);
    return d ? (d.model_loaded ? ['XTTS-v2'] : []) : null;
  }
  return null; // ComfyUI and the medical service don't list loaded models
}

async function unload(s: Service): Promise<void> {
  if (s.kind === 'ollama') {
    const names = (await loadedOn(s)) ?? [];
    await Promise.all(names.map((model) => json(`${s.url}/api/generate`, { model, keep_alive: 0 }, 15_000)));
  } else if (s.kind === 'lmstudio') {
    await unloadLmStudio(s.id, s.url);
  } else if (s.kind === 'comfyui') {
    await json(`${base(s.url)}/free`, { unload_models: true, free_memory: true }, 10_000);
  } else if (s.kind === 'tts') {
    await json(`${base(s.url)}/unload`, {}, 10_000);
  }
  // The medical service unloads each model as soon as its run ends.
}

const unloadEndpoint = (e: Endpoint) => Promise.all(e.services.map(unload));

/** Loaded models and GPU memory per service, for the admin card. */
export async function endpointDetails(id: string) {
  const e = listEndpoints().find((x) => x.id === id);
  if (!e) return null;
  const comfy = e.services.find((s) => s.kind === 'comfyui');
  const [services, stats] = await Promise.all([
    Promise.all(e.services.map(async (s) => ({ kind: s.kind, label: SERVICE_LABEL[s.kind], loaded: await loadedOn(s) }))),
    comfy ? json<{ devices?: Array<{ name?: string; vram_total?: number; vram_free?: number }> }>(`${base(comfy.url)}/system_stats`) : null,
  ]);
  const gpu = stats?.devices?.[0];
  return {
    id,
    models: services.flatMap((s) => (s.loaded ?? []).map((name) => ({ service: s.label, name }))),
    /** Measured by the driver, so it includes other programs' use. */
    vram: gpu?.vram_total ? { total: gpu.vram_total, used: gpu.vram_total - (gpu.vram_free ?? 0) } : null,
    finishing: finishingOn(e.host),
  };
}

// ── pause / resume ───────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sweeping = new Map<string, symbol>();

/**
 * A model that was still loading when its request was cut off shows up a little later, so keep
 * unloading until nothing has been loaded for a few checks. It then stops: during a pause the
 * person may well load a model there themselves.
 */
async function sweep(e: Endpoint): Promise<void> {
  const mine = Symbol(e.id);
  sweeping.set(e.host, mine);
  const current = () => sweeping.get(e.host) === mine && pausedHosts().has(e.host);
  const until = Date.now() + timing.sweepForMs;
  for (let clear = 0; clear < 3 && Date.now() < until; ) {
    await sleep(timing.sweepEveryMs);
    if (!current()) return;
    const loaded = (await Promise.all(e.services.map(loadedOn))).flatMap((x) => x ?? []);
    if (!current()) return;
    if (loaded.length) {
      clear = 0;
      await unloadEndpoint(e);
    } else clear++;
  }
  // Work that couldn't be cut off (e.g. an LM Studio load) can leave a model behind when it ends.
  if (finishingOn(e.host).length) {
    await settledOn(e.host, false);
    if (current()) await unloadEndpoint(e);
  }
}

export async function pauseEndpoint(id: string, by: string | null): Promise<boolean> {
  const e = listEndpoints().find((x) => x.id === id);
  if (!e) return false;
  if (!pausedHosts().has(e.host)) {
    setPausedHost(e.host, { id: e.label, since: new Date().toISOString(), by });
    console.log(`[gpu-pause] ${e.id} (${e.host}) paused by ${by ?? 'unknown'}`);
  }
  // Let the calls that were cut off end (renders cancel themselves in ComfyUI) before unloading.
  await Promise.race([settledOn(e.host, true), sleep(timing.settleMs)]);
  if (!pausedHosts().has(e.host)) return true; // resumed meanwhile
  await unloadEndpoint(e);
  void sweep(e).catch((err) => console.warn(`[gpu-pause] ${e.id}: ${(err as Error).message}`));
  return true;
}

export function resumeEndpoint(id: string): boolean {
  const e = listEndpoints().find((x) => x.id === id);
  if (!e) return false;
  if (pausedHosts().has(e.host)) {
    sweeping.delete(e.host);
    setPausedHost(e.host, null);
    console.log(`[gpu-pause] ${e.id} (${e.host}) resumed`);
    void probeBackendsNow();
  }
  return true;
}
