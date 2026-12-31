// The screenplay assistant: a chat box that answers questions about any part
// of filmmaking.
//
//   1. A cinema model (ShotVL, never the chat model) answers from what it
//      knows. That answer always shows, marked as the model's own.
//   2. DeadChat looks for professionals who say something on it, in the checked
//      library. The model picks sentences by number, so a quote is always
//      copied from the page. With nothing to quote, it links what to read.
//   3. It searches the internet when the question is about something recent,
//      when the model isn't sure, or when the library has nothing.
//
// Lens sums are worked out in code (lensMath.ts), not by the model.
// It has no tools, so it can't make images, video or audio.

import db from '../../../db/connection';
import { agentPrompt, defineAgent, withAgentPrompts } from '../agents';
import { asString, llmJson, withWaitListener } from '../llm';
import * as store from '../store';
import { cinemaModel } from './cinemaModel';
import { lensMath, wrongSums } from './lensMath';
import { TOPICS, type Topic } from './library';
import { pickSentences, pickSources, sourceBlock, toPoints, type Point, type SourceText } from './passages';
import { readLibraryPages, searchWeb } from './sources';

export type MessageKind = 'advice' | 'math' | 'none' | 'media' | 'idea' | 'other';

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
  role: 'Answers filmmaking questions in the assistant chat from its own knowledge. DeadChat then adds quotes and links from professionals. It never makes images, video or audio.',
  model: 'cinema',
  prompt:
    'You are an experienced film professional helping a filmmaker with any part of the craft: writing, directing, camera, lighting, sound, editing, design, scheduling, budgets, safety and pitching. ' +
    'Answer the question directly and practically from your own knowledge, in under 150 words of plain text. Say what to do, why it works, and one thing to watch for. ' +
    'If the message is not about filmmaking, answer in one sentence and offer help with their film. ' +
    'Do not quote anyone, name sources or give links: the app adds those. Never offer to make images, video, music or sound. ' +
    'When the answer needs arithmetic, write each step as a sum, like 24 * 60 = 1440. ' +
    'Set sure to false when you do not know or are guessing. Set latest to true when the answer depends on recent gear, software, prices, rules, releases or news. ' +
    'Return {"answer": "your answer", "sure": true, "latest": false}.',
});

const QUOTES_PROMPT =
  'You help a filmmaker by finding what others recommend. You get a question and numbered sentences (S1, S2…) from pages on it. ' +
  'Pick up to four recommendations that answer the question. For each, say in one or two plain sentences what the page recommends and how it applies. ' +
  'Use only what the sentences say: add no facts, names, numbers or tips of your own. Prefer recommendations from different sources. ' +
  'Skip sentences where an interviewer is asking a question. If no sentence answers the question, give an empty list. ' +
  'Return {"points": [{"advice": "what they recommend", "sentences": ["S4", "S5"]}]}. List one to three sentence ids, all from the same source, that say it.';

const SORT_PROMPT =
  'You sort messages sent to the assistant in a screenwriting app. Decide the kind: ' +
  '"advice" = a question about making films (writing, directing, camera, light, sound, editing, design, scheduling, money, safety, pitching), including sums and technical questions about lenses, cameras and formats; ' +
  '"media" = tells you to create an image, video, animation, music, voice or sound for them (a question about how something is done is advice); ' +
  '"idea" = wants the app itself changed or reports a problem with the app; "other" = anything else. ' +
  `For advice, list one to three topics from: ${TOPICS.join(', ')}; and write search as a short search query for it. ` +
  'Return {"kind": "advice|media|idea|other", "topics": ["topic"], "search": "query"}.';

const MEDIA_REPLY = 'I don’t make images, video, music or any other media. I can find what professionals recommend about how to shoot, light, score or design it, if you ask me that.';
const IDEA_REPLY = 'That sounds like an idea for the screenplay section itself. Shall I save it for the DeadChat team?';
const NO_ANSWER = 'I couldn’t come up with an answer to that. Try asking about one part of it, or in different words.';

/** The model call (swapped out in tests). */
export const assistantDeps = { llmJson };

/** Plain requests to make something, caught before any model sees them. */
export const asksForMedia = (text: string): boolean =>
  /^\W*(?:(?:please|can you|could you|will you|would you|i want you to|i need you to)\s+)*(?:generate|draw|render|paint|animate|create|make|compose|record|produce)\s+(?:me\s+|us\s+)?(?:(?:a|an|the|some|my|this|one|\d+)\s+)?(?:[\w-]+\s+){0,3}(?:images?|pictures?|photos?|videos?|clips?|animations?|storyboards?|posters?|illustrations?|songs?|soundtracks?|voice-?overs?|sound effects?)\b/i.test(text);

/**
 * Whether a message could be a request to make something at all. The model
 * sorts what the pattern above misses, but it has called plain questions
 * ("What's the wide angle equivalent…") media requests, so it needs this too.
 */
export function mightAskForMedia(text: string): boolean {
  const t = text.trim();
  if (/\b(?:show|make|draw|give|generate|create|send|paint|sketch|render)\s+(?:me|us)\b/i.test(t)) return true;
  if (/^\W*(?:what|how|why|when|where|which|who|is|are|was|were|do|does|did|should|this is|that is|that’s|that's)\b/i.test(t)) return false;
  return /\b(?:generate|draw|render|paint|animate|create|make|compose|record|produce|design|sketch|illustrate|visuali[sz]e|turn|show|see|want|need)\b/i.test(t);
}

// ── storage ──────────────────────────────────────────────────────────────────

interface Row {
  id: number;
  screenplay_id: number;
  user_id: number;
  role: 'user' | 'assistant';
  kind: MessageKind;
  body: string;
  points: string;
  topics: string;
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

function save(id: number, patch: Partial<Pick<Row, 'kind' | 'body' | 'points' | 'topics' | 'status' | 'progress'>>): void {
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

/** Links and picture markup have no place in the model's own words: it can't know that an address is real. */
export const cleanAnswer = (v: unknown): string =>
  asString(v, 2500)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '')
    .trim();

async function quotes(model: string, question: string, search: string, sources: SourceText[]): Promise<Point[]> {
  const list = pickSentences(`${question} ${search}`, sources);
  if (!list.length) return [];
  const out = await assistantDeps.llmJson<{ points?: unknown }>(QUOTES_PROMPT, `QUESTION: ${question}\n\n${sourceBlock(list)}`, { model, temperature: 0.1 });
  const points = toPoints(out.points, list);
  console.log(`[assistant] ${sources.length} pages, ${list.length} sentences, ${points.length} quotes`);
  return points;
}

/** Strong enough to send someone to a page we haven't quoted: on one of the topics, or several of the question's words. */
const LINK_SCORE = 4;

async function answer(row: Row): Promise<void> {
  const before = db
    .prepare("SELECT role, body FROM screenplay_assistant_messages WHERE screenplay_id = ? AND user_id = ? AND id < ? AND body != '' ORDER BY id DESC LIMIT 5")
    .all(row.screenplay_id, row.user_id, row.id) as Array<{ role: string; body: string }>;
  const question = before.shift()?.body ?? '';
  const reply = (kind: MessageKind, body: string, points: Point[] = []) => save(row.id, { kind, body, points: JSON.stringify(points), status: 'done', progress: '' });
  if (asksForMedia(question)) return reply('media', MEDIA_REPLY);
  const lastAsked = before.find((m) => m.role === 'user')?.body;
  const sum = lensMath(question, lastAsked);
  if (sum) {
    save(row.id, { topics: JSON.stringify(['lenses']) });
    return reply('math', sum);
  }

  const model = cinemaModel();
  save(row.id, { status: 'running', progress: 'Thinking…' });
  // A short follow-up ("and at night?") only makes sense with the question before it.
  const last = lastAsked;
  const context = last && question.split(/\s+/).length < 9 ? `${last}\n${question}` : question;
  const sorted = await assistantDeps
    .llmJson<{ kind?: unknown; topics?: unknown; search?: unknown }>(SORT_PROMPT, `${context !== question ? `EARLIER MESSAGE: ${last}\n` : ''}MESSAGE: ${question}`, { model, temperature: 0 })
    .catch(() => ({ kind: 'advice', topics: [], search: '' }));
  if (sorted.kind === 'media' && mightAskForMedia(question)) return reply('media', MEDIA_REPLY);
  if (sorted.kind === 'idea') return reply('idea', IDEA_REPLY);

  // First, what the model itself knows.
  // (An earlier refusal would only make it refuse again.)
  const chat = [...before].reverse().filter((m) => m.body !== MEDIA_REPLY).map((m) => `${m.role === 'user' ? 'THEM' : 'YOU'}: ${m.body.slice(0, 600)}`).join('\n');
  const prompt = `${chat ? `EARLIER IN THE CHAT:\n${chat}\n\n` : ''}QUESTION: ${question}`;
  const advise = (extra = '') => assistantDeps.llmJson<{ answer?: unknown; sure?: unknown; latest?: unknown }>(agentPrompt('advisor'), prompt + extra, { model, temperature: 0.3 });
  const own = await advise();
  let body = cleanAnswer(own.answer);
  const wrong = wrongSums(body);
  if (wrong.length) {
    const fixed = await advise(`\n\nYOUR DRAFT: ${body}\n\nThe draft has wrong sums. Correct: ${wrong.join('; ')}. Write the answer again with the correct numbers.`).then((x) => cleanAnswer(x.answer), () => '');
    if (fixed && !wrongSums(fixed).length) body = fixed;
    else body += `\n\n**Check the math above.** DeadChat gets ${wrong.join('; ')}.`;
  }
  if (sorted.kind === 'other') return reply('other', body || NO_ANSWER);
  const topics = (Array.isArray(sorted.topics) ? sorted.topics : []).filter((t): t is Topic => (TOPICS as readonly unknown[]).includes(t));
  save(row.id, { kind: 'advice', body, topics: JSON.stringify(topics), progress: 'Looking for what professionals say…' });

  // Then who backs it up. The answer stands even if this part fails.
  const search = asString(sorted.search, 200) || context.slice(0, 200);
  const web = () => {
    save(row.id, { progress: 'Searching the internet…' });
    return searchWeb(search);
  };
  let points: Point[] = [];
  try {
    const mustSearch = !body || own.sure === false || own.latest === true;
    const found = mustSearch ? await web().catch((e) => (console.warn(`[assistant] search failed: ${(e as Error).message}`), [])) : [];
    const pages = [...found, ...(await readLibraryPages(pickSources(context, topics)))];
    save(row.id, { progress: 'Picking out quotes…' });
    points = await quotes(model, context, `${search} ${topics.join(' ')}`, pages);
    if (!points.length && !mustSearch) points = await quotes(model, context, search, await web());
  } catch (e) {
    console.warn(`[assistant] no sources for an answer: ${(e as Error).message}`);
  }
  if (!points.length) {
    points = pickSources(context, topics, 3, LINK_SCORE).map((s) => ({ advice: '', quote: '', source: { url: s.url, title: s.title, who: s.who, publisher: s.publisher, readAt: '' } }));
  }
  reply(body || points.length ? 'advice' : 'none', body || (points.length ? '' : NO_ANSWER), points);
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
          save(row.id, { status: 'failed', kind: 'other', body: (e as Error).message, progress: '' }),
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
