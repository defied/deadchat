import client from './client';

export interface ChatAgentRef {
  source: 'library' | 'user';
  id: number;
  name: string;
}

/** A tool call behind a stored reply. */
export interface ToolStep {
  agent: string | null;
  name: string;
  input: unknown;
  summary: string;
}

export interface ChatSession {
  id: number;
  title: string;
  created_at: string;
  updated_at: string | null;
  /** Per-chat model override; null = the backend's default model. */
  model: string | null;
  /** Per-chat Ollama backend id; null = the primary backend. */
  backend: string | null;
  message_count?: number;
  // Agent snapshot — present only when the session was created with one.
  agent_source?: 'library' | 'user' | null;
  agent_id?: number | null;
  agent_name?: string | null;
  agent_agentic?: number;
  /** UFO files chats: the agents that answer, in order. */
  agents?: ChatAgentRef[];
}

export interface Attachment {
  id: string;
  filename: string;
  url: string;
  type: string;
  size?: number;
}

export interface ChatMessage {
  id: number | string;
  session_id: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string | null;
  attachments?: Attachment[];
  tools?: ToolStep[];
  created_at: string;
  /** Client-only: message failed / is an error notice, not persisted. */
  local?: 'error' | 'pending';
}

export interface ChatModel {
  name: string;
  parameterSize: string | null;
  family: string | null;
  sizeBytes: number;
  modifiedAt: string | null;
  capabilities: string[];
  contextLength: number | null;
}

export interface ChatModelsResponse {
  models: ChatModel[];
  defaultModel: string;
  reachable: boolean;
  /** Backend these models are on. */
  backend: string;
}

export interface ChatBackend {
  id: string;
  primary: boolean;
  /** false once the backend has failed its health checks */
  available: boolean;
  defaultModel: string | null;
  /** admins only */
  url?: string;
  error?: string | null;
}

export async function getChatBackends(): Promise<{ primary: string; backends: ChatBackend[] }> {
  const { data } = await client.get<{ primary: string; backends: ChatBackend[] }>('/api/chat/backends');
  return data;
}

export async function getChatModels(backend?: string | null): Promise<ChatModelsResponse> {
  const { data } = await client.get<ChatModelsResponse>('/api/chat/models', {
    params: backend ? { backend } : undefined,
  });
  return data;
}

export async function getUfoSessions(): Promise<ChatSession[]> {
  const { data } = await client.get<{ sessions: ChatSession[] }>('/api/chat/sessions', { params: { scope: 'ufo' } });
  return data.sessions;
}

export async function getSessions(): Promise<ChatSession[]> {
  const { data } = await client.get<{ sessions: ChatSession[] }>('/api/chat/sessions');
  return data.sessions;
}

export async function createSession(input: {
  title?: string;
  agent?: { source: 'library' | 'user'; id: number } | null;
  model?: string | null;
  backend?: string | null;
  scope?: 'ufo';
  agents?: Array<{ source: 'library' | 'user'; id: number }>;
} = {}): Promise<ChatSession> {
  const body: Record<string, unknown> = {};
  if (input.title) body.title = input.title;
  if (input.agent) {
    body.agentSource = input.agent.source;
    body.agentId = input.agent.id;
  }
  if (input.model) body.model = input.model;
  if (input.backend) body.backend = input.backend;
  if (input.scope) body.scope = input.scope;
  if (input.agents) body.agents = input.agents;
  const { data } = await client.post<{ session: ChatSession }>('/api/chat/sessions', body);
  return data.session;
}

export async function updateSession(
  id: number,
  patch: { title?: string; model?: string | null; backend?: string | null; agents?: Array<{ source: 'library' | 'user'; id: number }> },
): Promise<ChatSession> {
  const { data } = await client.patch<{ session: ChatSession }>(`/api/chat/sessions/${id}`, patch);
  return data.session;
}

export async function getMessages(sessionId: number): Promise<{ messages: ChatMessage[]; generating: boolean }> {
  const { data } = await client.get<{ messages: ChatMessage[]; generating?: boolean }>(
    `/api/chat/sessions/${sessionId}/messages`
  );
  return { messages: data.messages, generating: !!data.generating };
}

export async function deleteSession(sessionId: number): Promise<void> {
  await client.delete(`/api/chat/sessions/${sessionId}`);
}

export async function uploadAttachment(file: File): Promise<Attachment> {
  const formData = new FormData();
  formData.append('file', file);
  const { data } = await client.post<{ attachment: Attachment }>('/api/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data.attachment;
}

export function isImageAttachment(a: Attachment): boolean {
  return a.type?.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(a.id);
}
