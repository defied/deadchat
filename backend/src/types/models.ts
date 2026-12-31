export interface User {
  id: number;
  username: string;
  email: string;
  password_hash: string;
  role: 'user' | 'admin';
  must_change_password?: number;
  created_at: string;
  updated_at: string;
}

export interface Session {
  id: number;
  user_id: number;
  title: string;
  agent_source: 'library' | 'user' | null;
  agent_id: number | null;
  agent_name: string | null;
  system_prompt: string | null;
  agent_agentic: number;
  /** Per-chat model override; NULL = the backend's default model. */
  model: string | null;
  /** Per-chat Ollama backend id; NULL = the primary backend. */
  backend: string | null;
  /** 'ufo' = a chat in the UFO files tab; NULL = the Chat page. */
  scope: string | null;
  /** JSON list of agents that answer in turn (UFO files). */
  agents: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface LibraryAgent {
  id: number;
  name: string;
  description: string;
  system_prompt: string;
  agentic: number;
  scope: string | null;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface UserAgent {
  id: number;
  user_id: number;
  name: string;
  description: string;
  system_prompt: string;
  agentic: number;
  scope: string | null;
  source_library_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: number;
  session_id: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments: string | null;
  thinking: string | null;
  created_at: string;
  /** JSON: the tool calls behind a reply. */
  tools?: string | null;
}

export interface UsageRecord {
  id: number;
  user_id: number;
  session_id: number | null;
  endpoint: string;
  model: string | null;
  tokens_in: number;
  tokens_out: number;
  duration_ms: number;
  created_at: string;
}

export interface ModelPricing {
  model: string;
  input_per_mtok: number;
  output_per_mtok: number;
  currency: string;
  notes: string | null;
  updated_at: string;
}

export interface RefreshToken {
  id: number;
  user_id: number;
  token_hash: string;
  expires_at: string;
  created_at: string;
}

export type JobType = 'image' | 'video' | 'agent' | 'tts' | 'audio';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';

export interface Job {
  id: number;
  user_id: number | null;
  type: JobType;
  status: JobStatus;
  priority: number;
  heavy: number;
  provider_id: number | null;
  params: string;
  progress: number;
  result: string | null;
  error: string | null;
  attempts: number;
  agent_run_id: number | null;
  external_ref: string | null;
  asset_id: number | null;
  asset_stage: 'draft' | 'final' | null;
  /** current step of a running job, e.g. "Refining the prompt" */
  stage?: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export type ProviderKind = 'local_comfyui' | 'generic_http' | 'local_tts';
export type MediaCapability = 'image' | 'video' | 'tts';

export interface Provider {
  id: number;
  name: string;
  kind: ProviderKind;
  capability: MediaCapability;
  enabled: number;
  is_default: number;
  priority: number;
  base_url: string | null;
  config: string;
  secrets: string | null;
  created_at: string;
  updated_at: string;
}

export type MediaType = 'image' | 'video' | 'audio';

export interface Media {
  id: number;
  user_id: number | null;
  job_id: number | null;
  type: MediaType;
  filename: string;
  mime: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  duration_s: number | null;
  prompt: string | null;
  provider_id: number | null;
  meta: string | null;
  created_at: string;
}

export type AssetStage =
  | 'draft_queued' | 'draft_running' | 'awaiting_review' | 'revision_requested'
  | 'approved' | 'final_queued' | 'final_running' | 'final_ready' | 'failed' | 'canceled';

export interface CreativeAsset {
  id: number;
  user_id: number | null;
  asset_type: string;
  name: string | null;
  stage: AssetStage;
  quality_tier: string | null;
  params: string;
  draft_media_id: number | null;
  final_media_id: number | null;
  parent_asset_id: number | null;
  latest_job_id: number | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface AssetRevision {
  id: number;
  asset_id: number;
  job_id: number | null;
  note: string;
  params_before: string;
  params_after: string | null;
  created_by: number | null;
  created_at: string;
}

export interface DurationEstimate {
  id: number;
  bucket_key: string;
  sample_count: number;
  avg_duration_s: number | null;
  last_duration_s: number | null;
  updated_at: string;
}

export type CharacterAssetRole = 'portrait' | 'voice';

export interface Character {
  id: number;
  user_id: number | null;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string;
}

export interface CharacterAsset {
  id: number;
  character_id: number;
  asset_id: number;
  role: CharacterAssetRole;
  created_at: string;
}

export interface Schedule {
  id: number;
  user_id: number;
  name: string;
  cron: string;
  agent_source: string | null;
  agent_id: number | null;
  goal: string;
  enabled: number;
  last_run_at: string | null;
  next_run_at: string | null;
  created_at: string;
}
