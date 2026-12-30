import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware/auth';
import { adminOnly } from '../middleware/adminOnly';
import { endpointDetails, pauseEndpoint, pauseStatus, resumeEndpoint } from '../services/gpuPause';

const router = Router();
router.use(authenticate);

// GET /api/gpu-pause: which machines are paused. Everyone signed in sees it, so pages can say
// why work is waiting; hosts and who paused it are for admins.
router.get('/', (req: Request, res: Response): void => {
  const endpoints = pauseStatus();
  if (req.user!.role === 'admin') {
    res.json({ endpoints });
    return;
  }
  res.json({ endpoints: endpoints.map(({ id, label, backends, paused, since }) => ({ id, label, backends, paused, since })) });
});

router.get('/:id/details', adminOnly, async (req: Request, res: Response): Promise<void> => {
  const d = await endpointDetails(String(req.params.id));
  if (!d) res.status(404).json({ error: 'Unknown endpoint' });
  else res.json(d);
});

// PUT /api/gpu-pause/:id: Body { paused: boolean }. Pausing an already paused machine unloads again.
router.put('/:id', adminOnly, async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  if (typeof req.body?.paused !== 'boolean') {
    res.status(400).json({ error: 'paused must be true or false' });
    return;
  }
  const ok = req.body.paused ? await pauseEndpoint(id, req.user!.username) : resumeEndpoint(id);
  if (!ok) res.status(404).json({ error: 'Unknown endpoint' });
  else res.json({ endpoints: pauseStatus() });
});

export default router;
