// For routes that answer with a model's reply while the browser waits. Holding a browser request
// open for a pause that may last hours is fragile (sleeping laptops, proxies), so during a pause
// they answer 503 `gpu_paused` before doing anything, and the web app sends the request again
// when the pause is lifted (frontend/src/api/client.ts).

import type { Request, Response, NextFunction } from 'express';
import { getOllamaUrl } from '../services/appSettings';
import { GpuPausedError, pauseFor } from '../services/gpuPauseState';

export function sendPaused(res: Response, e: GpuPausedError): void {
  res.setHeader('Retry-After', '60');
  res.status(503).json({ error: e.message, code: e.code, endpoint: e.endpoint });
}

export function holdWhilePaused(_req: Request, res: Response, next: NextFunction): void {
  const p = pauseFor(getOllamaUrl());
  if (p) sendPaused(res, new GpuPausedError(p.id));
  else next();
}
