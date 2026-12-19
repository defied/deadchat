import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import db from '../db/connection';
import { verifyToken } from '../services/apiTokens';
import { hasTab } from '../services/tabs';
import { mustChangePassword } from './auth';

/**
 * The UFO worker's own token (UFO_GATEWAY_TOKEN from deadchat-ufo-secret, made in-cluster). It only
 * signs in when it starts with dc_internal_ and is long; requests run as the first admin, so usage
 * is logged against a real account.
 */
function internalUser(token: string): { id: number; username: string; role: string } | null {
  const expected = process.env.UFO_GATEWAY_TOKEN ?? '';
  if (!expected.startsWith('dc_internal_') || expected.length < 40) return null;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return (db.prepare("SELECT id, username, role FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get() as
    | { id: number; username: string; role: string }
    | undefined) ?? null;
}

export function authenticateApiToken(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization: Bearer <token> header' });
    return;
  }

  const token = header.substring(7).trim();
  if (token.startsWith('dc_internal_')) {
    const sys = internalUser(token);
    if (!sys) {
      res.status(401).json({ error: 'Invalid internal token' });
      return;
    }
    req.user = sys;
    next();
    return;
  }
  const row = verifyToken(token);
  if (!row) {
    res.status(401).json({ error: 'Invalid or revoked API token' });
    return;
  }

  const user = db.prepare(
    'SELECT id, username, role FROM users WHERE id = ?'
  ).get(row.user_id) as { id: number; username: string; role: string } | undefined;
  if (!user) {
    res.status(401).json({ error: 'Token owner no longer exists' });
    return;
  }

  if (mustChangePassword(user.id)) {
    res.status(403).json({ error: 'Sign in to DeadChat and choose a new password first' });
    return;
  }
  if (!hasTab(user.id, 'api')) {
    res.status(403).json({ error: 'API access isn’t enabled for this account' });
    return;
  }

  req.user = user;
  req.apiTokenId = row.id;
  next();
}
