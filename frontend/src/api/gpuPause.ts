import client from './client';

/** A machine DeadChat runs models on. `host`, `services` and `by` are only sent to admins. */
export interface GpuEndpoint {
  id: string;
  label: string;
  backends: string[];
  paused: boolean;
  since: string | null;
  host?: string;
  services?: string[];
  by?: string | null;
}

export interface GpuEndpointDetails {
  models: Array<{ service: string; name: string }>;
  vram: { total: number; used: number } | null;
  /** Work that can't be cut off and is still finishing. */
  finishing: string[];
}

export async function getEndpoints(): Promise<GpuEndpoint[]> {
  const { data } = await client.get<{ endpoints: GpuEndpoint[] }>('/api/gpu-pause');
  return data.endpoints;
}

export async function setPaused(id: string, paused: boolean): Promise<GpuEndpoint[]> {
  const { data } = await client.put<{ endpoints: GpuEndpoint[] }>(`/api/gpu-pause/${encodeURIComponent(id)}`, { paused });
  return data.endpoints;
}

export async function getEndpointDetails(id: string): Promise<GpuEndpointDetails> {
  const { data } = await client.get<GpuEndpointDetails>(`/api/gpu-pause/${encodeURIComponent(id)}/details`);
  return data;
}
