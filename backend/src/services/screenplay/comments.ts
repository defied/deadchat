// Comments on highlighted text in a screenplay: a thread starts on a quote in
// one text box, replies hang off it, and anyone who can edit can resolve it.

import db from '../../db/connection';

export interface ScreenplayComment {
  id: number;
  parentId: number | null;
  userId: number | null;
  username: string;
  tab: string;
  field: string;
  /** Where the text box is, for people ("Scene 3 · action", "MAYA · backstory"). */
  label: string;
  quote: string;
  start: number | null;
  end: number | null;
  body: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  createdAt: string;
  editedAt: string | null;
}

interface Row {
  id: number;
  parent_id: number | null;
  user_id: number | null;
  username: string | null;
  tab: string;
  field: string;
  label: string;
  quote: string;
  start_at: number | null;
  end_at: number | null;
  body: string;
  resolved_at: string | null;
  resolver: string | null;
  created_at: string;
  edited_at: string | null;
  screenplay_id: number;
}

const SELECT = `SELECT c.*, u.username AS username, r.username AS resolver FROM screenplay_comments c
  LEFT JOIN users u ON u.id = c.user_id LEFT JOIN users r ON r.id = c.resolved_by`;

const toComment = (r: Row): ScreenplayComment => ({
  id: r.id,
  parentId: r.parent_id,
  userId: r.user_id,
  username: r.username ?? 'Former member',
  tab: r.tab,
  field: r.field,
  label: r.label,
  quote: r.quote,
  start: r.start_at,
  end: r.end_at,
  body: r.body,
  resolvedAt: r.resolved_at,
  resolvedBy: r.resolver,
  createdAt: r.created_at,
  editedAt: r.edited_at,
});

export function listComments(screenplayId: number): ScreenplayComment[] {
  return (db.prepare(`${SELECT} WHERE c.screenplay_id = ? ORDER BY c.id`).all(screenplayId) as Row[]).map(toComment);
}

export function getComment(screenplayId: number, id: number): (ScreenplayComment & { screenplayId: number }) | null {
  const r = db.prepare(`${SELECT} WHERE c.id = ? AND c.screenplay_id = ?`).get(id, screenplayId) as Row | undefined;
  return r ? { ...toComment(r), screenplayId: r.screenplay_id } : null;
}

const clip = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : null);

export function addComment(
  screenplayId: number,
  userId: number,
  input: { parentId?: unknown; tab?: unknown; field?: unknown; label?: unknown; quote?: unknown; start?: unknown; end?: unknown; body?: unknown },
): ScreenplayComment {
  const body = clip(input.body, 4000);
  if (!body) throw new Error('Write a comment first');
  const parentId = int(input.parentId);
  if (parentId) {
    const parent = getComment(screenplayId, parentId);
    if (!parent || parent.parentId) throw new Error('That comment is gone');
    const id = Number(
      db.prepare('INSERT INTO screenplay_comments (screenplay_id, user_id, parent_id, tab, field, label, body) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(screenplayId, userId, parentId, parent.tab, parent.field, parent.label, body).lastInsertRowid,
    );
    // Replying reopens a resolved thread.
    db.prepare('UPDATE screenplay_comments SET resolved_at = NULL, resolved_by = NULL WHERE id = ?').run(parentId);
    return getComment(screenplayId, id)!;
  }
  const field = clip(input.field, 120);
  if (!field) throw new Error('Highlight some text to comment on');
  const id = Number(
    db.prepare(
      'INSERT INTO screenplay_comments (screenplay_id, user_id, tab, field, label, quote, start_at, end_at, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(screenplayId, userId, clip(input.tab, 40) || 'script', field, clip(input.label, 160), clip(input.quote, 1000), int(input.start), int(input.end), body).lastInsertRowid,
  );
  return getComment(screenplayId, id)!;
}

export function editComment(screenplayId: number, id: number, body: string): void {
  const text = clip(body, 4000);
  if (!text) throw new Error('A comment can’t be empty');
  db.prepare("UPDATE screenplay_comments SET body = ?, edited_at = datetime('now') WHERE id = ? AND screenplay_id = ?").run(text, id, screenplayId);
}

export function resolveComment(screenplayId: number, id: number, userId: number, resolved: boolean): void {
  db.prepare(`UPDATE screenplay_comments SET resolved_at = ${resolved ? "datetime('now')" : 'NULL'}, resolved_by = ? WHERE id = ? AND screenplay_id = ? AND parent_id IS NULL`)
    .run(resolved ? userId : null, id, screenplayId);
}

export function deleteComment(screenplayId: number, id: number): void {
  db.prepare('DELETE FROM screenplay_comments WHERE (id = ? OR parent_id = ?) AND screenplay_id = ?').run(id, id, screenplayId);
}
