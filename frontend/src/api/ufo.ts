// UFO files: pipeline status, cases, document search, media.

import client from './client';

export interface StageCount {
  stage: string;
  queued: number;
  running: number;
  done: number;
  failed: number;
}

interface ModeResult {
  seconds: number;
  incidents: number;
  verified: number;
}

export interface UfoStatus {
  paused: boolean;
  dataDir: string;
  archivesToExtract: number;
  models: { ocr: string; extract: string; embed: string; vision: string; tracker: string | null };
  backend: string;
  trackerDown: { at: string; error: string } | null;
  modelCheck: { at: string; backend: string; ok: boolean; results: Array<{ model: string; ok: boolean; where: string | null; note: string }> } | null;
  totals: {
    sources: number;
    duplicates: number;
    documents: number;
    videos: number;
    pages: number;
    pages_ocr: number;
    cases: number;
    links: number;
    media: number;
    bytes: string;
  };
  extracting: { path: string; part: number; parts: number; pages: number; started: string; partStarted: string } | null;
  thinking: boolean;
  thinkingCheck: { at: string; passages: number; off: ModeResult; on: ModeResult } | null;
  skipped: { documents: number; pages: number; readAll: boolean };
  stages: StageCount[];
  failures: Array<{ stage: string; ref_id: number; error: string; finished_at: string }>;
}

export interface CaseSummary {
  id: number;
  title: string;
  summary: string | null;
  occurred_at: string | null;
  occurred_precision: string | null;
  location_text: string | null;
  lat: number | null;
  lon: number | null;
  shape: string | null;
  official_explanation: string | null;
  agency: string | null;
  source_id: number;
  source_path: string;
  page_from: number | null;
  score?: number | null;
}

export interface Evidence {
  quote: string;
  page: number | null;
  verified: boolean;
}

export interface SkyObject {
  body: string;
  altitude: number;
  azimuth: number;
  magnitude: number;
  separation?: number;
}

export interface SkyResult {
  skipped?: boolean;
  note: string;
  sky?: 'day' | 'twilight' | 'night';
  sunAltitude?: number;
  visible?: SkyObject[];
  matches?: SkyObject[];
}

export interface CaseDetail extends CaseSummary {
  page_to: number | null;
  occurred_text: string | null;
  location_estimated: boolean;
  duration_s: number | null;
  object_count: number | null;
  color: string | null;
  size_text: string | null;
  speed_text: string | null;
  movement: string | null;
  sound: string | null;
  direction_text: string | null;
  azimuth_deg: number | null;
  elevation_deg: number | null;
  witnesses_count: number | null;
  witness_types: string | null;
  sensors: string | null;
  weather: string | null;
  evidence: Record<string, Evidence>;
  unverified_fields: string[];
  extract_model: string | null;
  collection: string | null;
  source_pages: number | null;
  source_kind: string;
  links: Array<{ kind: string; score: number | null; reason: string | null; created_by: string; id: number; title: string; occurred_at: string | null; location_text: string | null; source_path: string }>;
  knownChecks: Array<{ kind: string; result: SkyResult; created_at: string }>;
}

export interface CaseFilters {
  q?: string;
  semantic?: boolean;
  from?: string;
  to?: string;
  shape?: string;
  explained?: '' | 'explained' | 'unexplained';
  limit?: number;
  offset?: number;
}

export interface PageHit {
  source_id: number;
  source_path: string;
  page_no: number;
  snippet: string;
  score: number | null;
}

export interface PageText {
  source_id: number;
  source_path: string;
  page_no: number;
  pages: number | null;
  text: string | null;
  text_from: string | null;
  ocr_model: string | null;
}

export interface MotionFeature {
  id: number;
  summary: string;
  duration: number;
  speed: number;
}

export interface MediaItem {
  id: number;
  source_id: number;
  source_path: string;
  kind: string;
  duration_s: number | null;
  width: number | null;
  height: number | null;
  description: string | null;
  features: MotionFeature[] | null;
  /** Title in the government's index, when the file is in it. */
  title: string | null;
  /** Reports linked to it (officially or by someone here). */
  reports: number;
}

// ---------- correlations ----------

export type EdgeKind =
  | 'official' | 'related' | 'reported_in' | 'same_incident' | 'similar_case' | 'similar_file'
  | 'similar_motion' | 'similar_video' | 'possible_report' | 'place' | 'object';
export type NodeType = 'case' | 'document' | 'video' | 'photo' | 'audio' | 'place' | 'object';

export interface GraphNode {
  id: string;
  type: NodeType;
  label: string;
  sub?: string;
  year?: number | null;
}
export interface GraphEdge {
  a: string;
  b: string;
  kind: EdgeKind;
  score: number | null;
  reason: string;
  by: string;
}
export interface Connection {
  node: GraphNode;
  kind: EdgeKind;
  score: number | null;
  reason: string;
  by: string;
}
export interface GraphQuery {
  focus?: string[];
  depth?: number;
  kinds?: EdgeKind[];
  min?: number;
  from?: string;
  to?: string;
}
export interface FileInfo {
  id: number;
  path: string;
  kind: string;
  pages: number | null;
  catalog_id: string | null;
  media_id: number | null;
  title: string;
  index: { id: string; title: string; date: string | null; location: string | null; agency: string | null; description: string | null; url: string | null; pairedWith: string[] } | null;
  connections: Connection[];
}

export const getStatus = async (): Promise<UfoStatus> => (await client.get('/api/ufo/status')).data;
export const pipeline = async (action: 'pause' | 'resume' | 'scan' | 'retry' | 'read-skipped'): Promise<unknown> => (await client.post(`/api/ufo/pipeline/${action}`, {})).data;

export async function searchCases(f: CaseFilters): Promise<{ total: number; cases: CaseSummary[] }> {
  const params: Record<string, string> = {};
  if (f.q) params.q = f.q;
  if (f.semantic) params.semantic = '1';
  if (f.from) params.from = f.from;
  if (f.to) params.to = f.to;
  if (f.shape) params.shape = f.shape;
  if (f.explained) params.explained = f.explained;
  params.limit = String(f.limit ?? 50);
  params.offset = String(f.offset ?? 0);
  return (await client.get('/api/ufo/cases', { params })).data;
}

export const getCase = async (id: number): Promise<CaseDetail> => (await client.get(`/api/ufo/cases/${id}`)).data;
export const similarCases = async (id: number): Promise<CaseSummary[]> => (await client.get(`/api/ufo/cases/${id}/similar`)).data;
export const linkCases = async (id: number, caseId: number, kind: 'same_incident' | 'similar', reason: string) =>
  (await client.post(`/api/ufo/cases/${id}/links`, { caseId, kind, reason })).data;
export const recheckCase = async (id: number) => (await client.post(`/api/ufo/cases/${id}/recheck`, {})).data;

export const searchPages = async (q: string, semantic: boolean): Promise<PageHit[]> =>
  (await client.get('/api/ufo/search/pages', { params: { q, semantic: semantic ? '1' : '0' } })).data;
export const getPage = async (sourceId: number, page: number): Promise<PageText> => (await client.get(`/api/ufo/sources/${sourceId}/pages/${page}`)).data;
export const pageImageUrl = (sourceId: number, page: number) => `/api/ufo/sources/${sourceId}/pages/${page}/image`;
export const fileUrl = (sourceId: number) => `/api/ufo/sources/${sourceId}/file`;

export const timeline = async (): Promise<Array<{ year: number; n: number }>> => (await client.get('/api/ufo/timeline')).data;
export const listMedia = async (): Promise<MediaItem[]> => (await client.get('/api/ufo/media', { params: { limit: 500 } })).data;
export const similarMotion = async (id: number): Promise<{ motion?: string; error?: string; matches: Array<{ media_id: number; source_path: string; similarity: number; motion: string }> }> =>
  (await client.get(`/api/ufo/media/${id}/similar-motion`)).data;

export async function getGraph(g: GraphQuery): Promise<{ nodes: GraphNode[]; edges: GraphEdge[]; focus: string[]; more: number }> {
  const params: Record<string, string> = {};
  if (g.focus?.length) params.focus = g.focus.join('|');
  if (g.depth) params.depth = String(g.depth);
  if (g.kinds) params.kinds = g.kinds.join(',');
  if (g.min) params.min = String(g.min);
  if (g.from) params.from = g.from;
  if (g.to) params.to = g.to;
  return (await client.get('/api/ufo/graph', { params })).data;
}
export const searchGraph = async (q: string): Promise<GraphNode[]> => (await client.get('/api/ufo/graph/search', { params: { q } })).data;
export const getNode = async (id: string): Promise<{ node: GraphNode; connections: Connection[] }> => (await client.get(`/api/ufo/graph/node/${encodeURIComponent(id)}`)).data;
export const getFileInfo = async (id: number): Promise<FileInfo> => (await client.get(`/api/ufo/files/${id}/info`)).data;
export const caseMedia = async (id: number): Promise<Connection[]> => (await client.get(`/api/ufo/cases/${id}/media`)).data;
