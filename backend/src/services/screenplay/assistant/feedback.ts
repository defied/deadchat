// Improvement ideas for the screenplay section: the assistant asks each member
// for one now and then, and anyone can offer one at any time. Admins review
// them in Admin › Screenplay ideas, or over the API with an admin's token.

import db from '../../../db/connection';

export const FEEDBACK_STATUSES = ['new', 'planned', 'done', 'declined'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export interface Feedback {
  id: number;
  username: string | null;
  screenplayTitle: string | null;
  tab: string;
  question: string;
  body: string;
  status: FeedbackStatus;
  note: string;
  createdAt: string;
}

const clip = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const fail = (message: string, status: number) => Object.assign(new Error(message), { status });

export function listFeedback(status?: string): Feedback[] {
  const known = (FEEDBACK_STATUSES as readonly string[]).includes(status ?? '');
  if (status && !known) throw fail(`status must be one of: ${FEEDBACK_STATUSES.join(', ')}`, 400);
  return db
    .prepare(
      `SELECT f.id, u.username, s.title AS screenplayTitle, f.tab, f.question, f.body, f.status, f.note, f.created_at AS createdAt
       FROM screenplay_feedback f LEFT JOIN users u ON u.id = f.user_id LEFT JOIN screenplays s ON s.id = f.screenplay_id
       ${known ? 'WHERE f.status = ?' : ''} ORDER BY f.id DESC`,
    )
    .all(...(known ? [status] : [])) as Feedback[];
}

export function addFeedback(userId: number, screenplayId: number, input: { body?: unknown; question?: unknown; tab?: unknown }): void {
  const body = clip(input.body, 4000);
  if (!body) throw fail('Write your idea first', 400);
  db.prepare('INSERT INTO screenplay_feedback (user_id, screenplay_id, tab, question, body) VALUES (?, ?, ?, ?, ?)').run(
    userId, screenplayId, clip(input.tab, 40), clip(input.question, 300), body,
  );
  putOff(userId);
}

export function updateFeedback(id: number, patch: { status?: unknown; note?: unknown }): Feedback {
  if (patch.status !== undefined && !(FEEDBACK_STATUSES as readonly unknown[]).includes(patch.status)) throw fail(`status must be one of: ${FEEDBACK_STATUSES.join(', ')}`, 400);
  const r = db
    .prepare("UPDATE screenplay_feedback SET status = COALESCE(?, status), note = COALESCE(?, note), updated_at = datetime('now') WHERE id = ?")
    .run((patch.status as string | undefined) ?? null, typeof patch.note === 'string' ? clip(patch.note, 2000) : null, id);
  if (!r.changes) throw fail('That idea is gone', 404);
  return listFeedback().find((f) => f.id === id)!;
}

/** The ideas as Markdown, to paste into a chat or a document. */
export function feedbackMarkdown(list: Feedback[]): string {
  const quote = (s: string) => s.split('\n').map((l) => `> ${l}`).join('\n');
  return [
    `# Screenplay section: improvement ideas (${list.length})`,
    ...list.map((f) =>
      [`## #${f.id} · ${f.status} · ${f.createdAt.slice(0, 10)} · ${f.username ?? 'former member'}${f.tab ? ` · ${f.tab} tab` : ''}`, f.question && `Asked: ${f.question}`, quote(f.body), f.note && `Note: ${f.note}`]
        .filter(Boolean)
        .join('\n\n'),
    ),
  ].join('\n\n');
}

// ── asking, now and then ─────────────────────────────────────────────────────

/** First asked a day after they start, then at most every two weeks. */
const FIRST_DAYS = 1;
const EVERY_DAYS = 14;

const TAB_NAMES: Record<string, string> = {
  script: 'script editor', characters: 'Characters tab', props: 'Props tab', references: 'References tab', breakdown: 'Breakdown tab',
  schedule: 'Schedule tab', sound: 'Sound tab', pitch: 'Pitch tab', agents: 'Film agents tab',
};

const QUESTIONS = [
  (where: string) => `Is there anything you’d like to see improved in the ${where}?`,
  () => 'What’s one thing the screenplay section should do that it doesn’t do yet?',
  (where: string) => `What slows you down most when you use the ${where}?`,
  () => 'If you could change one thing about writing here, what would it be?',
];

/** The question to ask this member now, or null when it isn't time. */
export function dueQuestion(userId: number, tab: string): string | null {
  db.prepare(`INSERT OR IGNORE INTO screenplay_assistant_asks (user_id, next_at) VALUES (?, datetime('now', '+${FIRST_DAYS} days'))`).run(userId);
  const row = db.prepare("SELECT turn, next_at <= datetime('now') AS due FROM screenplay_assistant_asks WHERE user_id = ?").get(userId) as { turn: number; due: number };
  return row.due ? QUESTIONS[row.turn % QUESTIONS.length](TAB_NAMES[tab] ?? 'screenplay section') : null;
}

/** They answered, or said not now: ask something else in two weeks. */
export function putOff(userId: number): void {
  db.prepare(
    `INSERT INTO screenplay_assistant_asks (user_id, turn, next_at) VALUES (?, 1, datetime('now', '+${EVERY_DAYS} days'))
     ON CONFLICT(user_id) DO UPDATE SET turn = turn + 1, next_at = excluded.next_at`,
  ).run(userId);
}
