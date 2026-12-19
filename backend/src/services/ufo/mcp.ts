// A Model Context Protocol server for the UFO files (Streamable HTTP transport, JSON responses).
// Claude Code, Claude Desktop and other MCP clients use the same tools as deadchat's UFO tab.
// The transport and auth live in routes/mcp.ts; this file is the JSON-RPC handling and the tools.

import * as store from './store';

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

type Json = Record<string, unknown>;

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  annotations?: Json;
  run: (args: Json, who: string) => Promise<unknown>;
}

const n = (v: unknown, name: string): number => {
  const x = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(x)) throw new RpcError(-32602, `${name} must be a number`);
  return x;
};
const optN = (v: unknown, name: string) => (v === undefined || v === null || v === '' ? undefined : n(v, name));
const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export class RpcError extends Error {
  constructor(public code: number, message: string) {
    super(message);
  }
}

const READ = { readOnlyHint: true, openWorldHint: false };

export const TOOLS: Tool[] = [
  {
    name: 'ufo_status',
    title: 'Pipeline status',
    description: 'How far the UFO files pipeline has got: files, pages, cases, links, media, and queued/failed work per stage.',
    inputSchema: { type: 'object', properties: {} },
    annotations: READ,
    run: () => store.status(),
  },
  {
    name: 'search_cases',
    title: 'Search cases',
    description:
      'Find reported incidents. Filter by date range, shape, agency, distance from a point and whether the record gives an explanation. ' +
      'query is keywords, or a description of the sighting with semantic=true (meaning-based). Each case names its file and page.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords, or a description when semantic is true' },
        semantic: { type: 'boolean', default: false },
        from: { type: 'string', description: 'Earliest date, YYYY-MM-DD' },
        to: { type: 'string', description: 'Latest date, YYYY-MM-DD' },
        shape: { type: 'string' },
        agency: { type: 'string' },
        near_lat: { type: 'number' },
        near_lon: { type: 'number' },
        near_km: { type: 'number', default: 100 },
        explained: { type: 'string', enum: ['explained', 'unexplained'] },
        limit: { type: 'integer', default: 25, maximum: 200 },
        offset: { type: 'integer', default: 0 },
      },
    },
    annotations: READ,
    run: (a) =>
      store.searchCases({
        text: s(a.query),
        semantic: a.semantic === true,
        from: s(a.from),
        to: s(a.to),
        shape: s(a.shape),
        agency: s(a.agency),
        near: a.near_lat !== undefined && a.near_lon !== undefined ? { lat: n(a.near_lat, 'near_lat'), lon: n(a.near_lon, 'near_lon'), km: optN(a.near_km, 'near_km') ?? 100 } : undefined,
        explained: a.explained === 'explained' || a.explained === 'unexplained' ? a.explained : undefined,
        limit: optN(a.limit, 'limit'),
        offset: optN(a.offset, 'offset'),
      }),
  },
  {
    name: 'get_case',
    title: 'Get a case',
    description:
      'Everything recorded for one case: the fields, the exact quote and page behind each one (verified=false means the quote was not found ' +
      'in the transcript), linked cases in other documents, and the sky check for its time and place.',
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    annotations: READ,
    run: async (a) => (await store.getCase(n(a.id, 'id'))) ?? { error: 'no such case' },
  },
  {
    name: 'similar_cases',
    title: 'Similar cases',
    description: 'Cases in other documents whose descriptions (shape, color, movement, sound, duration…) are most like this one.',
    inputSchema: { type: 'object', properties: { id: { type: 'integer' }, limit: { type: 'integer', default: 10 } }, required: ['id'] },
    annotations: READ,
    run: (a) => store.similarCases(n(a.id, 'id'), optN(a.limit, 'limit')),
  },
  {
    name: 'search_documents',
    title: 'Search document text',
    description: 'Search the transcripts of every page (keywords, or meaning with semantic=true). Returns file, page and a snippet.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, semantic: { type: 'boolean', default: false }, limit: { type: 'integer', default: 20 } },
      required: ['query'],
    },
    annotations: READ,
    run: (a) => {
      const text = s(a.query);
      if (!text) throw new RpcError(-32602, 'query is required');
      return store.searchPages(text, a.semantic === true, optN(a.limit, 'limit'));
    },
  },
  {
    name: 'get_page',
    title: 'Read a page',
    description: 'The full transcript of one page of a file, and whether it came from the file\u2019s own text or from OCR.',
    inputSchema: { type: 'object', properties: { source_id: { type: 'integer' }, page: { type: 'integer' } }, required: ['source_id', 'page'] },
    annotations: READ,
    run: async (a) => (await store.getPage(n(a.source_id, 'source_id'), n(a.page, 'page'))) ?? { error: 'no such page' },
  },
  {
    name: 'check_sky',
    title: 'Check the sky',
    description:
      'Bright planets, stars and the Moon above the horizon at a time and place, and which of them lie within 15° of a reported direction. ' +
      'Use it to test whether a sighting could have been Venus, Jupiter, a bright star or the Moon.',
    inputSchema: {
      type: 'object',
      properties: {
        at: { type: 'string', description: 'ISO 8601 with offset, e.g. 1952-07-19T23:40:00-04:00' },
        lat: { type: 'number' },
        lon: { type: 'number' },
        azimuth: { type: 'number', description: 'Reported bearing, degrees from north' },
        elevation: { type: 'number', description: 'Reported angle above the horizon, degrees' },
      },
      required: ['at', 'lat', 'lon'],
    },
    annotations: READ,
    run: async (a) => store.skyAt(String(a.at), n(a.lat, 'lat'), n(a.lon, 'lon'), optN(a.azimuth, 'azimuth'), optN(a.elevation, 'elevation')),
  },
  {
    name: 'list_media',
    title: 'List videos and photos',
    description: 'Videos and photos with their AI description and, for tracked videos, a summary of each object\u2019s motion.',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', default: 100 }, offset: { type: 'integer', default: 0 } } },
    annotations: READ,
    run: (a) => store.listMedia(optN(a.limit, 'limit') ?? 100, optN(a.offset, 'offset') ?? 0),
  },
  {
    name: 'compare_trajectories',
    title: 'Compare flight paths',
    description:
      'Videos whose tracked object moves most like the main object in this video (speed, steadiness, turns, hovering, straightness), ' +
      'independent of camera and scale.',
    inputSchema: { type: 'object', properties: { media_id: { type: 'integer' }, limit: { type: 'integer', default: 10 } }, required: ['media_id'] },
    annotations: READ,
    run: (a) => store.compareTrajectories(n(a.media_id, 'media_id'), optN(a.limit, 'limit')),
  },
  {
    name: 'link_cases',
    title: 'Link two cases',
    description: 'Record that two cases describe the same incident, or are similar, with your reason. Shown in the UFO Files tab.',
    inputSchema: {
      type: 'object',
      properties: {
        case_a: { type: 'integer' },
        case_b: { type: 'integer' },
        kind: { type: 'string', enum: ['same_incident', 'similar'] },
        reason: { type: 'string' },
      },
      required: ['case_a', 'case_b', 'kind', 'reason'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (a, who) => {
      const kind = a.kind === 'same_incident' ? 'same_incident' : a.kind === 'similar' ? 'similar' : null;
      if (!kind) throw new RpcError(-32602, 'kind must be same_incident or similar');
      await store.addLink(n(a.case_a, 'case_a'), n(a.case_b, 'case_b'), kind, s(a.reason) ?? '', `mcp:${who}`);
      return { ok: true };
    },
  },
  {
    name: 'pipeline_control',
    title: 'Control the pipeline',
    description: 'Pause or resume processing, scan the data folder for new files, or retry failed work.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['pause', 'resume', 'scan', 'retry_failed'] } }, required: ['action'] },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: async (a) => {
      switch (a.action) {
        case 'pause':
          await store.setPaused(true);
          return { paused: true };
        case 'resume':
          await store.setPaused(false);
          return { paused: false };
        case 'scan':
          await store.startScan();
          return { scan: 'queued' };
        case 'retry_failed':
          return { requeued: await store.retryFailed() };
        default:
          throw new RpcError(-32602, 'action must be pause, resume, scan or retry_failed');
      }
    },
  },
];

const INSTRUCTIONS =
  'Tools over declassified UAP/UFO records (war.gov/ufo releases and National Archives collections) that a pipeline has transcribed, ' +
  'split into cases and cross-linked. Every case field carries the quote and page it came from; treat fields listed in ' +
  'unverified_fields as unconfirmed and read the page (get_page) before relying on them. lat/lon are estimates from the place name. ' +
  'Prefer check_sky and the records\u2019 own explanations before calling anything unexplained.';

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Json;
}

/** Handle one JSON-RPC message. Returns null for notifications (no reply). */
export async function handle(msg: RpcRequest, who: string): Promise<Json | null> {
  const id = msg.id ?? null;
  const isNotification = msg.id === undefined;
  const reply = (result: unknown): Json => ({ jsonrpc: '2.0', id, result });
  const error = (code: number, message: string): Json => ({ jsonrpc: '2.0', id, error: { code, message } });
  try {
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return isNotification ? null : error(-32600, 'Invalid request');
    switch (msg.method) {
      case 'initialize': {
        const asked = String(msg.params?.protocolVersion ?? '');
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'deadchat-ufo-files', title: 'DeadChat UFO files', version: '1.0.0' },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: TOOLS.map(({ run: _run, ...t }) => t) });
      case 'tools/call': {
        const name = String(msg.params?.name ?? '');
        const tool = TOOLS.find((t) => t.name === name);
        if (!tool) return error(-32602, `Unknown tool: ${name}`);
        const args = (typeof msg.params?.arguments === 'object' && msg.params.arguments !== null ? msg.params.arguments : {}) as Json;
        try {
          const out = await tool.run(args, who);
          return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 1) }], isError: false });
        } catch (e) {
          if (e instanceof RpcError) return error(e.code, e.message);
          // Tool failures go back to the model as a result it can read and act on.
          return reply({ content: [{ type: 'text', text: `Error: ${(e as Error).message}` }], isError: true });
        }
      }
      default:
        if (msg.method.startsWith('notifications/')) return null;
        return isNotification ? null : error(-32601, `Method not found: ${msg.method}`);
    }
  } catch (e) {
    return isNotification ? null : error(-32603, (e as Error).message);
  }
}
