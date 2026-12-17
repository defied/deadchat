import client from './client';

export interface OllamaModel {
  name: string;
  model: string;
  modified_at: string;
  size: number;
  digest: string;
  details: {
    parent_model: string;
    format: string;
    family: string;
    families: string[];
    parameter_size: string;
    quantization_level: string;
  };
}

export interface RunningModel {
  name: string;
  model: string;
  size: number;
  digest: string;
  expires_at: string;
  size_vram: number;
}

export interface ModelInfo {
  modelfile: string;
  parameters: string;
  template: string;
  details: Record<string, unknown>;
}

export interface LiveRequestEvent {
  id: number;
  userId: number;
  username: string;
  model: string;
  endpoint: 'chat' | 'generate';
  startedAt: number;
  firstTokenAt?: number;
  finishedAt: number;
  wallDurationMs: number;
  promptTokens: number;
  evalTokens: number;
  totalDurationNs?: number;
  loadDurationNs?: number;
  promptEvalDurationNs?: number;
  evalDurationNs?: number;
  error?: string;
}

export interface NginxStatus {
  active: number;
  accepts: number;
  handled: number;
  requests: number;
  reading: number;
  writing: number;
  waiting: number;
}

export interface LiveStats {
  running: RunningModel[];
  ollamaError?: string;
  recent: LiveRequestEvent[];
  rolling: {
    windowMs: number;
    requests: number;
    totalPromptTokens: number;
    totalEvalTokens: number;
    avgTokensPerSec: number;
    p50TokensPerSec: number;
    p95TokensPerSec: number;
    avgTtftMs: number;
    errors: number;
  };
  backend: {
    processRssMB: number;
    processHeapUsedMB: number;
    uptimeSec: number;
    nodeVersion: string;
  };
  frontend: {
    status: NginxStatus | null;
    error?: string;
  };
  node: {
    loadavg: number[];
    cpus: number;
    totalMemMB: number;
    freeMemMB: number;
    platform: string;
  };
  gpu: {
    source: string;
    totalVramMB: number;
    models: Array<{ name: string; vramMB: number; totalMB: number; vramPct: number }>;
    reachable: boolean;
  };
}

// Single-model offload status. Returned by GET /api/ollama/model-status.
// Accessible to all authenticated users (chat-header chip).
export type ModelStatusKind = 'gpu' | 'partial' | 'cpu' | 'cold' | 'unreachable';

export interface ModelStatus {
  name: string;
  status: ModelStatusKind;
  reachable: boolean;
  vramPct?: number;   // present when status is gpu/partial/cpu
  vramMB?: number;
  totalMB?: number;
}

export async function getLiveStats(): Promise<LiveStats> {
  const { data } = await client.get('/api/ollama/live-stats');
  return data;
}

export async function getActiveModel(): Promise<string> {
  const { data } = await client.get('/api/ollama/active-model');
  return data.model;
}

export async function getModelStatus(name: string, backend?: string | null): Promise<ModelStatus> {
  const { data } = await client.get('/api/ollama/model-status', {
    params: backend ? { name, backend } : { name },
  });
  return data;
}

export interface OllamaBackendInfo {
  id: string;
  url: string;
  primary: boolean;
  available: boolean;
  healthy: boolean | null;
  defaultModel: string | null;
  models: string[] | null;
  lastCheckAt: string | null;
  error: string | null;
}

export async function listBackends(): Promise<OllamaBackendInfo[]> {
  const { data } = await client.get<{ backends: OllamaBackendInfo[] }>('/api/ollama/backends');
  return data.backends;
}

export async function setBackendDefaultModel(id: string, model: string | null): Promise<OllamaBackendInfo[]> {
  const { data } = await client.put<{ backends: OllamaBackendInfo[] }>(
    `/api/ollama/backends/${encodeURIComponent(id)}/default-model`,
    { model },
  );
  return data.backends;
}

export async function setActiveModel(model: string): Promise<void> {
  await client.put('/api/ollama/active-model', { model });
}

export interface BackendUrlInfo {
  url: string;
  default: string;
  isOverride: boolean;
}

export async function getBackendUrl(): Promise<BackendUrlInfo> {
  const { data } = await client.get('/api/ollama/backend-url');
  return data;
}

export async function setBackendUrl(url: string | null): Promise<BackendUrlInfo> {
  const { data } = await client.put('/api/ollama/backend-url', { url });
  return data;
}

export async function listModels(): Promise<OllamaModel[]> {
  const { data } = await client.get('/api/ollama/models');
  return data.models || [];
}

export async function listRunning(): Promise<RunningModel[]> {
  const { data } = await client.get('/api/ollama/running');
  return data.models || [];
}

/** Pull `name` onto one backend (its id from listBackends); the primary when omitted. */
export async function pullModel(
  name: string,
  onProgress: (line: string) => void,
  backend?: string
): Promise<void> {
  const query = backend ? `?backend=${encodeURIComponent(backend)}` : '';
  const response = await fetch(
    `${import.meta.env.VITE_API_URL || ''}/api/ollama/pull${query}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${localStorage.getItem('accessToken')}`,
      },
      body: JSON.stringify({ name }),
    }
  );

  if (!response.ok || !response.body) {
    const text = await response.text();
    let message = text;
    try { message = JSON.parse(text).error || text; } catch { /* not JSON */ }
    throw new Error(message || 'Pull failed');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  // Ollama reports a failed pull as {"error": "..."} inside a 200 stream.
  const handle = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let error: string | undefined;
    try { error = JSON.parse(trimmed).error; } catch { /* progress text */ }
    if (error) throw new Error(error);
    onProgress(trimmed);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) handle(line);
  }
  handle(buffer);
}

export async function deleteModel(name: string): Promise<void> {
  await client.delete(`/api/ollama/models/${encodeURIComponent(name)}`);
}

export async function getModelInfo(name: string): Promise<ModelInfo> {
  const { data } = await client.get(`/api/ollama/model/${encodeURIComponent(name)}`);
  return data;
}

export async function copyModel(source: string, destination: string): Promise<void> {
  await client.post('/api/ollama/copy', { source, destination });
}

export async function createModel(
  name: string,
  modelfile: string,
  onProgress: (line: string) => void
): Promise<void> {
  const response = await fetch(
    `${import.meta.env.VITE_API_URL || ''}/api/ollama/create`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${localStorage.getItem('accessToken')}`,
      },
      body: JSON.stringify({ name, modelfile }),
    }
  );

  if (!response.ok || !response.body) {
    const text = await response.text();
    throw new Error(text || 'Create failed');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (line.trim()) onProgress(line.trim());
    }
  }
  if (buffer.trim()) onProgress(buffer.trim());
}