// MCP endpoint (Streamable HTTP): POST /mcp with JSON-RPC. Signed in with a deadchat API token
// (Authorization: Bearer dc_live_…) whose owner has the UFO Files tab.
//
//   claude mcp add --transport http deadchat-ufo https://deadchat.deadplanet.net/mcp \
//     --header "Authorization: Bearer dc_live_…"

import { Router, Request, Response } from 'express';
import { authenticateApiToken } from '../middleware/apiToken';
import { hasTab } from '../services/tabs';
import { ufoEnabled } from '../services/ufo/config';
import { migrate } from '../services/ufo/db';
import { handle } from '../services/ufo/mcp';

const router = Router();

function allowedOrigin(req: Request): boolean {
  // Browsers send Origin; a page on another site must not drive the tools with a user's token.
  const origin = req.headers.origin;
  if (!origin) return true;
  const own = process.env.PUBLIC_URL?.replace(/\/+$/, '');
  return !!own && origin === own;
}

router.post('/mcp', authenticateApiToken, async (req: Request, res: Response) => {
  if (!allowedOrigin(req)) {
    res.status(403).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Origin not allowed' } });
    return;
  }
  if (!hasTab(req.user!.id, 'ufo')) {
    res.status(403).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'This account doesn’t have the UFO Files tab.' } });
    return;
  }
  if (!ufoEnabled()) {
    res.status(503).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'The UFO files database is not set up.' } });
    return;
  }
  try {
    await migrate();
  } catch (e) {
    res.status(503).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: `UFO database unavailable: ${(e as Error).message}` } });
    return;
  }
  const who = req.user!.username;
  const body = req.body as unknown;
  if (Array.isArray(body)) {
    const replies = (await Promise.all(body.map((m) => handle(m, who)))).filter((r) => r !== null);
    if (!replies.length) res.status(202).end();
    else res.json(replies);
    return;
  }
  if (typeof body !== 'object' || body === null) {
    res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const reply = await handle(body as Parameters<typeof handle>[0], who);
  if (reply === null) res.status(202).end();
  else res.json(reply);
});

// No server-initiated stream and no sessions: GET (SSE) and DELETE aren't offered.
router.get('/mcp', (_req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({ error: 'Use POST' });
});
router.delete('/mcp', (_req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({ error: 'Sessions are not used' });
});

export default router;
