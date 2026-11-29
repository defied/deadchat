// Sharing screenplays with other members (like medical cases): viewers read
// and play everything, editors also change it. Everything a shared screenplay
// makes stays the owner's (its media and renders), so members see it through
// the screenplay.

import db from '../../db/connection';
import { hasTab } from '../tabs';

export type ShareRole = 'viewer' | 'editor';
export type Access = 'owner' | ShareRole;
const RANK: Record<Access, number> = { viewer: 1, editor: 2, owner: 3 };

export const atLeast = (have: Access | null, need: Access): boolean => !!have && RANK[have] >= RANK[need];

/** What `user` may do with a screenplay owned by `ownerId`. Admins act as owners. */
export function accessTo(screenplayId: number, ownerId: number, user: { id: number; role: string }): Access | null {
  if (user.id === ownerId || user.role === 'admin') return 'owner';
  const r = db.prepare('SELECT role FROM screenplay_shares WHERE screenplay_id = ? AND user_id = ?').get(screenplayId, user.id) as { role: ShareRole } | undefined;
  return r?.role ?? null;
}

export interface Share {
  userId: number;
  username: string;
  role: ShareRole;
  /** False when the member can't open Screenplay right now (section not assigned). */
  canOpen: boolean;
}

export function listShares(screenplayId: number): Share[] {
  const rows = db
    .prepare('SELECT s.user_id, u.username, s.role FROM screenplay_shares s JOIN users u ON u.id = s.user_id WHERE s.screenplay_id = ? ORDER BY u.username COLLATE NOCASE')
    .all(screenplayId) as Array<{ user_id: number; username: string; role: ShareRole }>;
  return rows.map((r) => ({ userId: r.user_id, username: r.username, role: r.role, canOpen: hasTab(r.user_id, 'screenplays') }));
}

export function setShare(screenplayId: number, ownerId: number, userId: number, role: ShareRole, by: number): void {
  if (userId === ownerId) throw new Error('The owner already has full access');
  if (!db.prepare('SELECT id FROM users WHERE id = ?').get(userId)) throw new Error('No such member');
  if (role !== 'viewer' && role !== 'editor') throw new Error('Role must be viewer or editor');
  db.prepare(
    `INSERT INTO screenplay_shares (screenplay_id, user_id, role, shared_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(screenplay_id, user_id) DO UPDATE SET role = excluded.role`,
  ).run(screenplayId, userId, role, by);
}

export function removeShare(screenplayId: number, userId: number): void {
  db.prepare('DELETE FROM screenplay_shares WHERE screenplay_id = ? AND user_id = ?').run(screenplayId, userId);
}

/** Screenplays shared with `userId`: id, role and the owner's name. */
export function sharedWith(userId: number): Array<{ screenplayId: number; role: ShareRole; owner: string }> {
  return (
    db
      .prepare('SELECT s.screenplay_id, s.role, u.username AS owner FROM screenplay_shares s JOIN screenplays p ON p.id = s.screenplay_id JOIN users u ON u.id = p.user_id WHERE s.user_id = ?')
      .all(userId) as Array<{ screenplay_id: number; role: ShareRole; owner: string }>
  ).map((r) => ({ screenplayId: r.screenplay_id, role: r.role, owner: r.owner }));
}

/** How many members each of these screenplays is shared with. */
export function shareCounts(): Map<number, number> {
  return new Map(
    (db.prepare('SELECT screenplay_id, COUNT(*) n FROM screenplay_shares GROUP BY screenplay_id').all() as Array<{ screenplay_id: number; n: number }>).map((r) => [
      r.screenplay_id,
      r.n,
    ]),
  );
}

/** Members a screenplay can be shared with: everyone else who can use Screenplay. */
export function shareableMembers(exceptUserId: number, q = ''): Array<{ id: number; username: string }> {
  const rows = db
    .prepare("SELECT id, username FROM users WHERE id != ? AND username LIKE ? ESCAPE '\\' ORDER BY username COLLATE NOCASE LIMIT 50")
    .all(exceptUserId, `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`) as Array<{ id: number; username: string }>;
  return rows.filter((u) => hasTab(u.id, 'screenplays'));
}

/** A member may see a media file because it belongs to a screenplay shared with them. */
export function mediaSharedWith(mediaId: number, userId: number): boolean {
  return !!db
    .prepare(
      'SELECT 1 FROM screenplay_media m JOIN screenplay_shares s ON s.screenplay_id = m.screenplay_id WHERE m.media_id = ? AND s.user_id = ? LIMIT 1',
    )
    .get(mediaId, userId);
}

/** The owner's username, for "Owner" in the share list. */
export function ownerName(ownerId: number): string {
  const r = db.prepare('SELECT username FROM users WHERE id = ?').get(ownerId) as { username: string } | undefined;
  return r?.username ?? '';
}
