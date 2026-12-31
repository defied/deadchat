// The screenplay assistant: a chat box that answers questions about any part
// of filmmaking.
//
//   1. The screenplay model, told to act as a film professional (a trial of
//      ShotVL got most lens and schedule sums wrong), answers from what it
//      knows. That answer always shows, marked as the model's own. For math it
//      can send sums to a calculator and answer again with the results.
//   2. DeadChat looks for professionals who say something on it, in the checked
//      library. The model picks sentences by number, so a quote is always
//      copied from the page. With nothing to quote, it links what to read.
//   3. It searches the internet when the question is about something recent,
//      when the model isn't sure, or when the library has nothing.
//
// Its instructions set one limit: it doesn't create multimedia. Nothing here
// filters questions by their wording, and it couldn't make media anyway: the calculator is its only tool.

import db from '../../../db/connection';
import { agentPrompt, defineAgent, withAgentPrompts } from '../agents';
import { asString, llmJson, screenplayModel, withWaitListener } from '../llm';
import * as store from '../store';
import { calculate, wrongSums } from './calculator';
import { TOPICS, type Topic } from './library';
import { pickSentences, pickSources, sourceBlock, toPoints, type Point, type SourceText } from './passages';
import { readLibraryPages, searchWeb } from './sources';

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
  role: 'Answers questions in the assistant chat from its own knowledge: advice, recommendations and math. DeadChat then adds quotes and links from professionals. It never creates images, video or audio.',
  model: 'screenplay',
  prompt:
    'You are an experienced film professional helping a filmmaker. Answer whatever they ask: advice on any part of the craft, explanations, math, and specific recommendations such as which lens size, light, set or schedule to use. ' +
    'Your one limit: you do not create multimedia (images, video, animation, music, sound). If they ask you to make some, say so in a sentence and help them plan it in words instead. Questions about media are fine to answer. ' +
    'Answer directly and practically, in full sentences and under 150 words of plain text. When you recommend something, name specific choices and say why. ' +
    'Useful facts: an anamorphic lens sees wider than its number, so its spherical equivalent across the frame is the focal length divided by the squeeze (40mm with a 2x squeeze sees as wide as 20mm), and from top to bottom it still frames like its own number. ' +
    'A smaller sensor sees narrower, so the full-frame equivalent is the focal length times the crop factor (Super 35 about 1.45, APS-C 1.5, Micro Four Thirds 2): 25mm on Micro Four Thirds looks like 50mm on full frame. ' +
    'You have a calculator. When an answer depends on arithmetic, do not work it out yourself: put each sum in calc using numbers only, such as "24 * 60 * 90" or "2 * atan(36 / (2 * 50))" (angles in degrees), and you will get the results back to write your answer with. ' +
    'Do not quote anyone, name sources or give links: the app looks for those and adds them. ' +
    'Set sure to false when you do not know or are guessing. Set latest to true when the answer depends on recent gear, software, prices, rules, releases or news. Set idea to true only when they want this app itself changed or report a problem with it. ' +
    `For filmmaking questions, list one to three topics from: ${TOPICS.join(', ')}; and write search as a short web search query. Otherwise leave both empty. ` +
    'Return {"answer": "your answer", "calc": [], "sure": true, "latest": false, "idea": false, "topics": ["topic"], "search": "query"}.',
});

const QUOTES_PROMPT =
  'You help a filmmaker by finding what others recommend. You get a question and numbered sentences (S1, S2…) from pages on it. ' +
  'Pick up to four recommendations that answer the question. For each, say in one or two plain sentences what the page recommends and how it applies. ' +
  'Use only what the sentences say: add no facts, names, numbers or tips of your own. Prefer recommendations from different sources. ' +
  'Skip sentences where an interviewer is asking a question. If no sentence answers the question, give an empty list. ' +
  'Return {"points": [{"advice": "what they recommend", "sentences": ["S4", "S5"]}]}. List one to three sentence ids, all from the same source, that say it.';

const NO_ANSWER = 'I couldn’t come up with an answer to that. Try asking about one part of it, or in different words.';

/** The model call (swapped out in tests). */
export const assistantDeps = { llmJson };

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
  // Some models answer a sum with a bare number.
  asString(typeof v === 'number' ? String(v) : v, 2500)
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

interface Advice {
  answer?: unknown;
  calc?: unknown;
  sure?: unknown;
  latest?: unknown;
  idea?: unknown;
  topics?: unknown;
  search?: unknown;
}

/** The answer, written again with the calculator's results when the model asked for some or got a sum wrong. */
async function checkMath(own: Advice, advise: (extra: string) => Promise<Advice>): Promise<string> {
  const draft = cleanAnswer(own.answer);
  const asked = (Array.isArray(own.calc) ? own.calc : [own.calc]).map((x) => asString(x, 200)).filter(Boolean).slice(0, 8);
  const results = asked.map((x) => `${x} = ${calculate(x) ?? 'not something the calculator can work out'}`);
  const wrong = wrongSums(draft);
  if (!results.length && !wrong.length) return draft;
  const sums = [...results, ...wrong];
  const again = await advise(`\n\nYOUR DRAFT: ${draft}\n\nCALCULATOR:\n${sums.join('\n')}\n\nWrite the final answer using these results, rounded sensibly. Leave calc empty.`).then((x) => cleanAnswer(x.answer), () => '');
  const body = again || draft;
  const still = wrongSums(body);
  // It had its chance: show the right numbers next to the wrong ones.
  return still.length ? `${body}\n\n**Check the math above.** The calculator gets ${still.join('; ')}.` : body;
}

/** Strong enough to send someone to a page we haven't quoted: on one of the topics, or several of the question's words. */
const LINK_SCORE = 4;

async function answer(row: Row): Promise<void> {
  // (Refusals from before the assistant could answer freely would only teach it to refuse again.)
  const before = db
    .prepare("SELECT role, body FROM screenplay_assistant_messages WHERE screenplay_id = ? AND user_id = ? AND id < ? AND body != '' AND kind != 'media' ORDER BY id DESC LIMIT 5")
    .all(row.screenplay_id, row.user_id, row.id) as Array<{ role: string; body: string }>;
  const question = before.shift()?.body ?? '';
  const reply = (kind: MessageKind, body: string, points: Point[] = []) => save(row.id, { kind, body, points: JSON.stringify(points), status: 'done', progress: '' });

  const model = screenplayModel();
  save(row.id, { status: 'running', progress: 'Thinking…' });
  // A short follow-up ("and at night?") only makes sense with the question before it.
  const last = before.find((m) => m.role === 'user')?.body;
  const context = last && question.split(/\s+/).length < 9 ? `${last}\n${question}` : question;

  // First, what the model itself knows.
  const chat = [...before].reverse().map((m) => `${m.role === 'user' ? 'THEM' : 'YOU'}: ${m.body.slice(0, 600)}`).join('\n');
  const prompt = `${chat ? `EARLIER IN THE CHAT:\n${chat}\n\n` : ''}QUESTION: ${question}`;
  const advise = (extra = '') => assistantDeps.llmJson<Advice>(agentPrompt('advisor'), prompt + extra, { model, temperature: 0.3 });
  const own = await advise();
  const body = await checkMath(own, advise);
  if (own.idea === true) return reply('idea', body || 'Shall I save that as an idea for the DeadChat team?');
  const topics = (Array.isArray(own.topics) ? own.topics : []).filter((t): t is Topic => (TOPICS as readonly unknown[]).includes(t));
  const searchFor = asString(own.search, 200);
  // Small talk needs no sources.
  if (body && !topics.length && !searchFor) return reply('other', body);
  save(row.id, { kind: 'advice', body, topics: JSON.stringify(topics), progress: 'Looking for what professionals say…' });

  // Then who backs it up. The answer stands even if this part fails.
  const search = searchFor || context.slice(0, 200);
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
