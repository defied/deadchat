// UFO Files tab API (signed-in users with the "ufo" tab).

import { Router, Request, Response, NextFunction } from 'express';
import fs from 'fs';
import { ufoEnabled, dataPath } from '../services/ufo/config';
import { migrate } from '../services/ufo/db';
import * as store from '../services/ufo/store';
import { STAGES, type Stage } from '../services/ufo/tasks';
import { graph, connections, searchNodes, fileInfo, caseMedia, clearGraphCache, EDGE_KINDS, type EdgeKind } from '../services/ufo/graph';
import { linkFiles } from '../services/ufo/correlate';

const router = Router();

/** Every route needs the UFO database; create its tables on first use. */
router.use(async (_req: Request, res: Response, next: NextFunction) => {
  if (!ufoEnabled()) {
    res.status(503).json({ error: 'The UFO files database is not set up (UFO_DATABASE_URL).', code: 'ufo_disabled' });
    return;
  }
  try {
    await migrate();
    next();
  } catch (e) {
    res.status(503).json({ error: `UFO database unavailable: ${(e as Error).message}` });
  }
});

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).then(
      (out) => {
        if (!res.headersSent) res.json(out);
      },
      next,
    );
  };

const int = (v: unknown, d?: number): number | undefined => {
  const x = parseInt(String(v ?? ''), 10);
  return Number.isFinite(x) ? x : d;
};
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

router.get('/status', wrap(() => store.status()));

router.post('/pipeline/:action', wrap(async (req, res) => {
  switch (req.params.action) {
    case 'pause':
      await store.setPaused(true);
      return { paused: true };
    case 'resume':
      await store.setPaused(false);
      return { paused: false };
    case 'scan':
      await store.startScan();
      return { scan: 'queued' };
    case 'read-skipped':
      return { requeued: await store.readSkipped() };
    case 'retry': {
      const stage = str(req.body?.stage) as Stage | undefined;
      if (stage && !(STAGES as readonly string[]).includes(stage)) {
        res.status(400).json({ error: 'unknown stage' });
        return;
      }
      return { requeued: await store.retryFailed(stage) };
    }
    default:
      res.status(404).json({ error: 'unknown action' });
      return;
  }
}));

router.get('/cases', wrap(async (req) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  return store.searchCases({
    text: str(req.query.q),
    semantic: req.query.semantic === '1' || req.query.semantic === 'true',
    from: str(req.query.from),
    to: str(req.query.to),
    shape: str(req.query.shape),
    agency: str(req.query.agency),
    near: Number.isFinite(lat) && Number.isFinite(lon) && req.query.lat !== undefined ? { lat, lon, km: int(req.query.km, 100)! } : undefined,
    explained: req.query.explained === 'explained' || req.query.explained === 'unexplained' ? req.query.explained : undefined,
    limit: int(req.query.limit, 50),
    offset: int(req.query.offset, 0),
  });
}));

router.get('/cases/:id', wrap(async (req, res) => {
  const c = await store.getCase(int(req.params.id, 0)!);
  if (!c) res.status(404).json({ error: 'Case not found' });
  return c;
}));

router.get('/cases/:id/similar', wrap((req) => store.similarCases(int(req.params.id, 0)!, int(req.query.limit, 10))));

router.post('/cases/:id/links', wrap(async (req, res) => {
  const other = int(req.body?.caseId);
  const kind = req.body?.kind === 'same_incident' ? 'same_incident' : req.body?.kind === 'similar' ? 'similar' : null;
  if (!other || !kind) {
    res.status(400).json({ error: 'caseId and kind (same_incident | similar) are required' });
    return;
  }
  await store.addLink(int(req.params.id, 0)!, other, kind, String(req.body?.reason ?? ''), `user:${req.user!.username}`);
  return { ok: true };
}));

router.post('/cases/:id/recheck', wrap(async (req) => {
  const id = int(req.params.id, 0)!;
  await store.requeue('known', id);
  await store.requeue('link', id);
  return { ok: true };
}));

router.get('/search/pages', wrap(async (req, res) => {
  const text = str(req.query.q);
  if (!text) {
    res.status(400).json({ error: 'q is required' });
    return;
  }
  return store.searchPages(text, req.query.semantic === '1' || req.query.semantic === 'true', int(req.query.limit, 30));
}));

// ---------- correlations ----------

const kindsOf = (v: unknown): EdgeKind[] | undefined => {
  const asked = str(v)?.split(',');
  return asked ? ((EDGE_KINDS as readonly string[]).filter((k) => asked.includes(k)) as EdgeKind[]) : undefined;
};
const day = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : undefined);

router.get('/graph', wrap((req) => graph({
  focus: str(req.query.focus)?.split('|'),
  depth: int(req.query.depth, 1),
  kinds: kindsOf(req.query.kinds),
  minScore: Number(req.query.min) || 0,
  from: day(req.query.from),
  to: day(req.query.to),
  limit: int(req.query.limit, 150),
})));

router.get('/graph/search', wrap((req) => searchNodes(str(req.query.q) ?? '', int(req.query.limit, 20))));

router.get('/graph/node/:id', wrap(async (req, res) => {
  const c = await connections(String(req.params.id));
  if (!c) res.status(404).json({ error: 'Not found' });
  return c;
}));

router.get('/files/:id/info', wrap(async (req, res) => {
  const f = await fileInfo(int(req.params.id, 0)!);
  if (!f) res.status(404).json({ error: 'File not found' });
  return f;
}));

router.post('/files/:id/links', wrap(async (req, res) => {
  const other = int(req.body?.fileId);
  if (!other) {
    res.status(400).json({ error: 'fileId is required' });
    return;
  }
  await linkFiles(int(req.params.id, 0)!, other, String(req.body?.reason ?? 'linked by hand'), `user:${req.user!.username}`);
  clearGraphCache();
  return { ok: true };
}));

router.get('/cases/:id/media', wrap((req) => caseMedia(int(req.params.id, 0)!)));

router.get('/timeline', wrap(() => store.timeline()));
router.get('/map', wrap(() => store.mapPoints()));

router.get('/sources/:id', wrap(async (req, res) => {
  const s = await store.getSource(int(req.params.id, 0)!);
  if (!s) res.status(404).json({ error: 'File not found' });
  return s;
}));

router.get('/sources/:id/pages/:page', wrap(async (req, res) => {
  const p = await store.getPage(int(req.params.id, 0)!, int(req.params.page, 1)!);
  if (!p) res.status(404).json({ error: 'Page not found' });
  return p;
}));

router.get('/sources/:id/pages/:page/image', async (req, res, next) => {
  try {
    const f = await store.pageImagePath(int(req.params.id, 0)!, int(req.params.page, 1)!);
    if (!f) {
      res.status(404).json({ error: 'No page image for this file' });
      return;
    }
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(f);
  } catch (e) {
    next(e);
  }
});

/** The original file (videos stream with Range support). */
router.get('/sources/:id/file', async (req, res, next) => {
  try {
    const s = await store.getSource(int(req.params.id, 0)!);
    if (!s) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    const full = dataPath(s.path);
    if (!fs.existsSync(full)) {
      res.status(404).json({ error: 'The file is no longer in the data folder' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.sendFile(full, { dotfiles: 'deny' });
  } catch (e) {
    next(e);
  }
});

router.get('/media', wrap((req) => store.listMedia(int(req.query.limit, 100), int(req.query.offset, 0))));

router.get('/media/:id', wrap(async (req, res) => {
  const m = await store.getMedia(int(req.params.id, 0)!);
  if (!m) res.status(404).json({ error: 'Not found' });
  return m;
}));

router.get('/media/:id/similar-motion', wrap((req) => store.compareTrajectories(int(req.params.id, 0)!, int(req.query.limit, 10))));

router.get('/sky', wrap(async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!str(req.query.at) || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    res.status(400).json({ error: 'at, lat and lon are required' });
    return;
  }
  const az = req.query.azimuth !== undefined ? Number(req.query.azimuth) : undefined;
  const el = req.query.elevation !== undefined ? Number(req.query.elevation) : undefined;
  return store.skyAt(String(req.query.at), lat, lon, Number.isFinite(az) ? az : undefined, Number.isFinite(el) ? el : undefined);
}));

export default router;
