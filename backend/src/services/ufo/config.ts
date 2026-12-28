// Settings for the UFO files pipeline, all from the environment (deploy/k8s/ufo.yaml).
// Models are names the deadchat gateway knows: an Ollama model, or one LM Studio serves.

import path from 'path';

const env = (k: string, d = '') => (process.env[k] ?? d).trim();

export const ufoConfig = {
  /** Postgres with pgvector. Empty = the UFO tab and MCP tools are off. */
  databaseUrl: env('UFO_DATABASE_URL'),
  /** Where the downloaded files are (read-only is fine). */
  dataDir: env('UFO_DATA_DIR', '/ufo-data'),
  /** Rendered page images and video frames. */
  cacheDir: env('UFO_CACHE_DIR', '/ufo-cache'),
  /** Size limit for that cache; the least recently used images go first. 0 = no limit. */
  cacheMaxBytes: parseFloat(env('UFO_CACHE_MAX_GB', '50')) * 1024 ** 3,

  /** The deadchat gateway the worker calls (OpenAI-compatible /v1 and Ollama /api). */
  gatewayUrl: env('UFO_GATEWAY_URL', 'http://127.0.0.1:3000').replace(/\/+$/, ''),
  /**
   * The Ollama backend every pipeline call is pinned to (an id from OLLAMA_BACKENDS). No failover
   * and no substitute models: if the GPU box is down or lacks a model, work waits instead of
   * running on the Mac with a different model.
   */
  backend: env('UFO_BACKEND', 'gpu-box'),
  /** Install missing models on that backend automatically (ollama pull). */
  autoPull: env('UFO_AUTO_PULL', 'true') !== 'false',
  /** A dc_live_ API token for the gateway. */
  gatewayToken: env('UFO_GATEWAY_TOKEN'),

  /** Vision model that transcribes scanned pages (e.g. a dots.mocr / olmOCR / PaddleOCR-VL build in LM Studio). */
  ocrModel: env('UFO_OCR_MODEL', 'qwen3-vl:8b'),
  /** Text model that pulls case details out of the transcripts. */
  extractModel: env('UFO_EXTRACT_MODEL', 'qwen3.8:27b'),
  /** Embedding model for similarity search. */
  embedModel: env('UFO_EMBED_MODEL', 'qwen3-embedding:0.6b'),
  /** Vision model that describes video frames and photos. */
  visionModel: env('UFO_VISION_MODEL', 'qwen3-vl:8b'),
  /** Object-tracking service on the GPU box (deploy/gpu-box/ufo-vision). Empty = skip tracking. */
  trackerUrl: env('UFO_TRACKER_URL').replace(/\/+$/, ''),

  /** Minimum characters a PDF page's own text layer needs before OCR is skipped. */
  textLayerMinChars: parseInt(env('UFO_TEXT_LAYER_MIN_CHARS', '200')),
  /** Page images are rendered at this DPI for OCR. */
  ocrDpi: parseInt(env('UFO_OCR_DPI', '150')),
  /** Characters of transcript sent to the extraction model at once. */
  extractWindowChars: parseInt(env('UFO_EXTRACT_WINDOW_CHARS', '14000')),
  /**
   * Context window for the pipeline's models. Without one Ollama loads a model's full window (262k for
   * qwen3.8), which doesn't fit a 24 GB GPU and spills most of the model to the CPU. Same as
   * CHAT_NUM_CTX, so switching between chat and batch work doesn't reload the model.
   */
  numCtx: parseInt(env('UFO_NUM_CTX', process.env.CHAT_NUM_CTX || '32768')),
  /** Let models "think" before they answer. Slower by a lot, and extraction checks every quote anyway. */
  thinking: env('UFO_THINKING', 'false') === 'true',
  /** Send every page to the extraction model, not only those that look like sightings. */
  extractAllPages: env('UFO_EXTRACT_ALL_PAGES', 'false') === 'true',
  /** How much closer to a sighting report than to paperwork a page must be. Lower keeps more pages. */
  relevanceMargin: parseFloat(env('UFO_RELEVANCE_MARGIN', '-0.02')),
  /** Also embed every page, for full-text semantic search (more GPU time). */
  embedPages: env('UFO_EMBED_PAGES', 'true') !== 'false',
  /** Worker concurrency for CPU stages (hashing, splitting PDFs). GPU stages always run one at a time. */
  cpuConcurrency: Math.max(1, parseInt(env('UFO_CPU_CONCURRENCY', '2'))),
};

export const ufoEnabled = (): boolean => !!ufoConfig.databaseUrl;

/** A path inside the data folder, refusing anything that escapes it. */
export function dataPath(rel: string): string {
  const root = path.resolve(ufoConfig.dataDir);
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error('path outside the UFO data folder');
  return full;
}

export function cachePath(...parts: string[]): string {
  return path.join(path.resolve(ufoConfig.cacheDir), ...parts);
}
