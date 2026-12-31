// The screenplay assistant: a chat box that answers questions about any part
// of filmmaking with recommendations from people who do it for a living.
//
//   1. A cinema model (ShotVL, never the chat model) works out what's being asked.
//   2. DeadChat opens professional sources on it: the checked library, and
//      trusted trade sites by web search when one is set up.
//   3. The model picks the sentences that answer the question. What's shown is
//      those sentences, copied from the page, with who said it and a link.
//
// Advice with no sentence behind it is dropped, and with no source at all the
// answer says so. It has no tools, so it can't make images, video or audio.

import db from '../../../db/connection';
import { agentPrompt, defineAgent, withAgentPrompts } from '../agents';
import { asString, llmJson, withWaitListener } from '../llm';
import * as store from '../store';
import { cinemaModel } from './cinemaModel';
import { TOPICS, type Topic } from './library';
import { pickSentences, pickSources, sourceBlock, toPoints, type Point } from './passages';
import { readSources } from './sources';

export type MessageKind = 'advice' | 'none' | 'media' | 'idea' | 'other';

export interface AssistantMessage {
  id: number;
  role: 'user' | 'assistant';
  kind: MessageKind;
  body: string;
  points: Point[];
  status: 'queued' | 'running' | 'done' | 'failed';
  progress: string;
  createdAt: string;
}

defineAgent({
  id: 'advisor',
  name: 'Cinema advisor',
  role: 'Answers filmmaking questions in the assistant chat, only with recommendations quoted from working professionals. It never makes images, video or audio.',
  model: 'cinema',
  prompt:
    'You help a filmmaker by finding what working professionals recommend. You get a question and numbered sentences (S1, S2…) from professional sources. ' +
    'Pick up to four recommendations that answer the question. For each, say in one or two plain sentences what the professional recommends and how it applies to the question. ' +
    'Use only what the sentences say: add no facts, names, numbers or tips of your own. Prefer recommendations from different sources. ' +
    'Skip sentences where an interviewer is asking a question. If no sentence answers the question, give an empty list. ' +
    'Return {"points": [{"advice": "what they recommend", "sentences": ["S4", "S5"]}]}. List one to three sentence ids, all from the same source, that say it.',
});

const SORT_PROMPT =
  'You sort messages sent to the assistant in a screenwriting app. Decide the kind: ' +
  '"advice" = a question about making films (writing, directing, camera, light, sound, editing, design, scheduling, money, safety, pitching); ' +
  '"media" = asks you to create an image, video, animation, music, voice or sound; ' +
  '"idea" = wants the app itself changed or reports a problem with the app; "other" = anything else. ' +
  `For advice, list one to three topics from: ${TOPICS.join(', ')}; and write search as a short search query for it. ` +
  'Return {"kind": "advice|media|idea|other", "topics": ["topic"], "search": "query"}.';

const MEDIA_REPLY = 'I don’t make images, video, music or any other media. I can find what professionals recommend about how to shoot, light, score or design it, if you ask me that.';
const IDEA_REPLY = 'That sounds like an idea for the screenplay section itself. Shall I save it for the DeadChat team?';
const OTHER_REPLY = 'I can help with filmmaking: writing, directing, camera, lighting, sound, editing, design, scheduling, budgets, safety and pitching. What are you working on?';
const NONE_REPLY = 'I couldn’t find a professional source that answers that, so I won’t guess. Try asking about one part of it, or in different words.';

/** The model call (swapped out in tests). */
export const assistantDeps = { llmJson };

/** Plain requests to make something, caught before any model sees them. */
export const asksForMedia = (text: string): boolean =>
  /^\W*(?:(?:please|can you|could you|will you|would you|i want you to|i need you to)\s+)*(?:generate|draw|render|paint|animate|create|make|compose|record|produce)\s+(?:me\s+|us\s+)?(?:(?:a|an|the|some|my|this|one|\d+)\s+)?(?:[\w-]+\s+){0,3}(?:images?|pictures?|photos?|videos?|clips?|animations?|storyboards?|posters?|illustrations?|songs?|soundtracks?|voice-?overs?|sound effects?)\b/i.test(text);

// ── storage ──────────────────────────────────────────────────────────────────

interface Row {
  id: number;
  screenplay_id: number;
  user_id: number;
  role: 'user' | 'assistant';
  kind: MessageKind;
  body: string;
  points: string;
  status: AssistantMessage['status'];
  progress: string;
  created_at: string;
}

const toMessage = (r: Row): AssistantMessage => ({
  id: r.id, role: r.role, kind: r.kind, body: r.body, points: JSON.parse(r.points) as Point[], status: r.status, progress: r.progress, createdAt: r.created_at,
});

/** This member's own chat about the screenplay (nobody else sees it). */
export function listMessages(screenplayId: number, userId: number): AssistantMessage[] {
  return (db.prepare('SELECT * FROM (SELECT * FROM screenplay_assistant_messages WHERE screenplay_id = ? AND user_id = ? ORDER BY id DESC LIMIT 200) ORDER BY id').all(screenplayId, userId) as Row[]).map(toMessage);
}

export function clearMessages(screenplayId: number, userId: number): void {
  db.prepare('DELETE FROM screenplay_assistant_messages WHERE screenplay_id = ? AND user_id = ?').run(screenplayId, userId);
}

function save(id: number, patch: Partial<Pick<Row, 'kind' | 'body' | 'points' | 'status' | 'progress'>>): void {
  const keys = Object.keys(patch) as Array<keyof typeof patch>;
  db.prepare(`UPDATE screenplay_assistant_messages SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k]!), id);
}

export function askAssistant(screenplayId: number, userId: number, input: unknown): void {
  const text = asString(input, 2000);
  if (!text) throw new Error('Write a question first');
  const busy = db
    .prepare("SELECT 1 FROM screenplay_assistant_messages WHERE screenplay_id = ? AND user_id = ? AND status IN ('queued', 'running')")
    .get(screenplayId, userId);
  if (busy) throw Object.assign(new Error('Still answering your last question'), { status: 409 });
  const add = db.prepare('INSERT INTO screenplay_assistant_messages (screenplay_id, user_id, role, body, status, progress) VALUES (?, ?, ?, ?, ?, ?)');
  db.transaction(() => {
    add.run(screenplayId, userId, 'user', text, 'done', '');
    add.run(screenplayId, userId, 'assistant', '', 'queued', 'Thinking…');
  })();
  kick();
}

// ── answering ────────────────────────────────────────────────────────────────

async function answer(row: Row): Promise<void> {
  const asked = db
    .prepare("SELECT body FROM screenplay_assistant_messages WHERE screenplay_id = ? AND user_id = ? AND role = 'user' AND id < ? ORDER BY id DESC LIMIT 2")
    .all(row.screenplay_id, row.user_id, row.id) as Array<{ body: string }>;
  const question = asked[0]?.body ?? '';
  const reply = (kind: MessageKind, body: string, points: Point[] = []) => save(row.id, { kind, body, points: JSON.stringify(points), status: 'done', progress: '' });
  if (asksForMedia(question)) return reply('media', MEDIA_REPLY);

  const model = cinemaModel();
  save(row.id, { status: 'running', progress: 'Working out what to look up…' });
  // A short follow-up ("and at night?") only makes sense with the question before it.
  const context = asked[1] && question.split(/\s+/).length < 9 ? `${asked[1].body}\n${question}` : question;
  const sorted = await assistantDeps.llmJson<{ kind?: unknown; topics?: unknown; search?: unknown }>(
    SORT_PROMPT,
    `${context !== question ? `EARLIER MESSAGE: ${asked[1].body}\n` : ''}MESSAGE: ${question}`,
    { model, temperature: 0 },
  );
  const topics = (Array.isArray(sorted.topics) ? sorted.topics : []).filter((t): t is Topic => (TOPICS as readonly unknown[]).includes(t));
  if (sorted.kind === 'media') return reply('media', MEDIA_REPLY);
  if (sorted.kind === 'idea') return reply('idea', IDEA_REPLY);
  if (sorted.kind === 'other' && !topics.length) return reply('other', OTHER_REPLY);

  save(row.id, { progress: 'Reading what professionals say…' });
  const search = asString(sorted.search, 200) || question.slice(0, 200);
  const sources = await readSources(pickSources(context, topics), search);
  const list = pickSentences(`${context} ${search} ${topics.join(' ')}`, sources);
  if (!list.length) return reply('none', NONE_REPLY);

  save(row.id, { progress: 'Picking out the advice…' });
  const out = await assistantDeps.llmJson<{ points?: unknown }>(agentPrompt('advisor'), `QUESTION: ${context}\n\n${sourceBlock(list)}`, { model, temperature: 0.1 });
  const points = toPoints(out.points, list);
  if (!points.length) return reply('none', NONE_REPLY);
  reply('advice', '', points);
}

let running = false;
function kick(): void {
  if (running) return;
  running = true;
  void (async () => {
    try {
      for (;;) {
        const row = db.prepare("SELECT * FROM screenplay_assistant_messages WHERE status = 'queued' ORDER BY id LIMIT 1").get() as Row | undefined;
        if (!row) break;
        const own = store.getScreenplay(row.screenplay_id)?.doc.agentPrompts;
        await withAgentPrompts(own, () => withWaitListener((why) => save(row.id, { progress: why }), () => answer(row))).catch((e) =>
          save(row.id, { status: 'failed', body: (e as Error).message, progress: '' }),
        );
      }
    } finally {
      running = false;
    }
  })();
}

/** After a restart: unanswered questions are answered. */
export function resumeAssistant(): void {
  db.prepare("UPDATE screenplay_assistant_messages SET status = 'queued' WHERE status = 'running'").run();
  kick();
}
