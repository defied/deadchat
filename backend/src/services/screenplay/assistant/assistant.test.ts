// The screenplay assistant: only cinema models, only quotes that exist in a
// source that was read, never media, and improvement ideas kept for review.

import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deadchat-assistant-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.MEDIA_DIR = path.join(tmp, 'media');
fs.mkdirSync(process.env.MEDIA_DIR, { recursive: true });

/* eslint-disable @typescript-eslint/no-require-imports */
const { runMigrations } = require('../../../db/migrate') as typeof import('../../../db/migrate');
const db = (require('../../../db/connection') as typeof import('../../../db/connection')).default;
const store = require('../store') as typeof import('../store');
const { emptyDoc } = require('../types') as typeof import('../types');
const { updateMediaSettings } = require('../../media/settings') as typeof import('../../media/settings');
const { LIBRARY, TOPICS, trustedPublisher } = require('./library') as typeof import('./library');
const { isCinemaModel } = require('./cinemaModel') as typeof import('./cinemaModel');
const p = require('./passages') as typeof import('./passages');
const { sourceDeps } = require('./sources') as typeof import('./sources');
const a = require('./assistant') as typeof import('./assistant');
const f = require('./feedback') as typeof import('./feedback');
/* eslint-enable @typescript-eslint/no-require-imports */

const PAGE = [
  'Home Magazine Subscribe',
  'I always begin with the time of day, because that decides where the key light comes from. Then I place the lamps that the audience can see in the room. ' +
    'For a night interior, keep the fill light low so the shadows stay dark. The eye needs one bright reference in the frame to believe that it is night.',
  'We ate lunch on the backlot every day that summer and nobody complained about the food. The caterers were from Ohio and they knew their business very well.',
].join('\n').padEnd(500, ' ');

let sp: ReturnType<typeof store.createScreenplay>;
let calls: Array<{ model?: string; user: string }> = [];
let replies: unknown[] = [];
let fetched: string[] = [];

before(() => {
  runMigrations();
  sp = store.createScreenplay(1, 'Test', emptyDoc());
});
beforeEach(() => {
  calls = [];
  replies = [];
  fetched = [];
  a.clearMessages(sp.id, 1);
  db.prepare('DELETE FROM screenplay_source_pages').run();
  updateMediaSettings({ shotCheckModel: 'shotvl:7b', screenplayModel: 'qwen3:30b' });
  a.assistantDeps.llmJson = (async (_s: string, user: string, o: { model?: string }) => {
    calls.push({ model: o?.model, user });
    return replies.shift() ?? {};
  }) as unknown as typeof a.assistantDeps.llmJson;
  sourceDeps.researchConfigured = () => false;
  sourceDeps.fetchPage = async (url) => {
    fetched.push(url);
    return { url, domain: '', title: 'T', text: PAGE };
  };
});

const ask = async (text: string) => {
  a.askAssistant(sp.id, 1, text);
  for (let i = 0; i < 300; i++) {
    const last = a.listMessages(sp.id, 1).at(-1)!;
    if (last.status === 'done' || last.status === 'failed') return last;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('no answer');
};
const refOf = (user: string, words: string) => new RegExp(`(S\\d+) [^\\n]*${words}`).exec(user)![1];

test('the library: unique web pages with a named expert and known topics, and every topic covered', () => {
  assert.equal(new Set(LIBRARY.map((s) => s.url)).size, LIBRARY.length);
  for (const s of LIBRARY) {
    assert.match(s.url, /^https?:\/\//);
    assert.ok(s.who && s.publisher && s.title && s.topics.length, s.url);
  }
  for (const t of TOPICS) assert.ok(LIBRARY.some((s) => s.topics.includes(t)), t);
});

test('trusted sites match by host, not by look-alikes', () => {
  assert.ok(trustedPublisher('https://www.theasc.com/x'));
  assert.equal(trustedPublisher('https://theasc.com.evil.example/x'), null);
  assert.equal(trustedPublisher('https://nottheasc.com/x'), null);
  assert.equal(trustedPublisher('javascript:alert(1)//theasc.com'), null);
});

test('questions find the right shelf', () => {
  const top = (q: string) => p.pickSources(q, []).map((s) => s.topics).flat();
  assert.ok(top('How do I light a night interior?').includes('lighting'));
  assert.ok(top('my characters all sound the same').includes('dialogue'));
  assert.ok(top('what does an intimacy coordinator do').includes('intimacy'));
  assert.ok(top('should I use a dolly or a gimbal').includes('camera movement'));
});

test('an answer quotes the page word for word, with its source, using only the cinema model', async () => {
  replies = [{ kind: 'advice', topics: ['lighting'], search: 'night interior lighting' }];
  const base = a.assistantDeps.llmJson;
  a.assistantDeps.llmJson = (async (s: string, user: string, o: { model?: string }) => {
    const r = await base(s, user, o as never);
    return user.startsWith('QUESTION') ? { points: [
      { advice: 'Keep the fill light low so shadows stay dark at night (S3).', sentences: [refOf(user, 'keep the fill light low')] },
      { advice: 'Use a 5600K HMI through silk.', sentences: ['S99'] },
      { advice: 'Hire a gaffer early.', sentences: [refOf(user, 'keep the fill light low')] },
    ] } : r;
  }) as unknown as typeof a.assistantDeps.llmJson;
  const m = await ask('How do I light a night interior?');
  assert.equal(m.kind, 'advice');
  assert.equal(m.points.length, 1, 'the made-up reference and the unrelated claim are dropped');
  assert.equal(m.points[0].quote, 'For a night interior, keep the fill light low so the shadows stay dark.');
  assert.ok(PAGE.includes(m.points[0].quote));
  assert.ok(LIBRARY.some((s) => s.url === m.points[0].source.url && s.who === m.points[0].source.who));
  assert.doesNotMatch(m.points[0].advice, /S3/);
  assert.deepEqual([...new Set(calls.map((c) => c.model))], ['shotvl:7b']);
});

test('no source, no advice: it says so instead of guessing', async () => {
  sourceDeps.fetchPage = async () => {
    throw new Error('HTTP 403');
  };
  replies = [{ kind: 'advice', topics: ['lighting'], search: 'x' }];
  const m = await ask('How do I light a night interior?');
  assert.equal(m.kind, 'none');
  assert.equal(m.points.length, 0);
  assert.equal(calls.length, 1, 'the model is never asked to answer without sources');
});

test('it never falls back to a model that isn’t made for cinema', async () => {
  assert.ok(isCinemaModel('hf.co/Vchitect/ShotVL-7B:Q4_K_M'));
  assert.ok(!isCinemaModel('qwen2.5vl:7b'));
  for (const model of [null, 'qwen3:30b']) {
    updateMediaSettings({ shotCheckModel: model });
    const m = await ask('How do I light a night interior?');
    assert.equal(m.status, 'failed');
    assert.match(m.body, /cinema model/);
  }
  assert.equal(calls.length, 0);
});

test('asking for media gets a refusal, before any model is called', async () => {
  for (const t of ['Generate an image of a dark alley', 'can you make me a short video of the chase?', 'Please create a storyboard', 'draw a picture of Maya']) {
    assert.equal((await ask(t)).kind, 'media', t);
  }
  assert.equal(calls.length, 0);
  for (const t of ['How do I make a storyboard?', 'How should I light a music video?', 'What makes a good poster?']) assert.ok(!a.asksForMedia(t), t);
  replies = [{ kind: 'media' }];
  assert.equal((await ask('I’d love to see Maya in the rain, show me')).kind, 'media');
});

test('pages are read once and kept; a failed page is not retried at once, and older text still serves', async () => {
  const url = LIBRARY[0].url;
  const { readSources } = require('./sources') as typeof import('./sources'); // eslint-disable-line @typescript-eslint/no-require-imports
  await readSources([LIBRARY[0]], '');
  await readSources([LIBRARY[0]], '');
  assert.equal(fetched.length, 1);
  db.prepare("UPDATE screenplay_source_pages SET checked_at = datetime('now', '-40 days')").run();
  sourceDeps.fetchPage = async (u) => {
    fetched.push(u);
    throw new Error('down');
  };
  assert.equal((await readSources([LIBRARY[0]], ''))[0].url, url);
  assert.equal((await readSources([LIBRARY[0]], '')).length, 1);
  assert.equal(fetched.length, 2);
});

test('web search only adds trusted sites, and not ones that redirect away', async () => {
  const { readSources } = require('./sources') as typeof import('./sources'); // eslint-disable-line @typescript-eslint/no-require-imports
  sourceDeps.researchConfigured = () => true;
  const hit = (url: string) => ({ url, title: 'Hit', snippet: '', domain: '' });
  sourceDeps.webSearch = async () => [hit('https://randomblog.example/tips'), hit('https://www.dga.org/good'), hit('https://theasc.com/moved')];
  sourceDeps.fetchPage = async (u) => ({ url: u.includes('moved') ? 'https://spam.example/' : u, domain: '', title: 'Page', text: PAGE });
  assert.deepEqual((await readSources([], 'night')).map((s) => s.url), ['https://www.dga.org/good']);
});

test('improvement ideas: asked now and then, stored, reviewed, and kept when the screenplay goes', () => {
  assert.equal(f.dueQuestion(1, 'breakdown'), null, 'not on the first day');
  db.prepare("UPDATE screenplay_assistant_asks SET next_at = datetime('now', '-1 minute')").run();
  const q = f.dueQuestion(1, 'breakdown')!;
  assert.match(q, /Breakdown tab/);
  assert.equal(f.dueQuestion(1, 'breakdown'), q, 'stays until answered');
  const other = store.createScreenplay(1, 'Other', emptyDoc());
  f.addFeedback(1, other.id, { body: ' Colour-code the strips\nby location ', question: q, tab: 'breakdown' });
  assert.equal(f.dueQuestion(1, 'breakdown'), null, 'two weeks off after an answer');
  assert.throws(() => f.addFeedback(1, other.id, { body: '  ' }), /Write your idea/);
  db.prepare('DELETE FROM screenplays WHERE id = ?').run(other.id);
  const [idea] = f.listFeedback('new');
  assert.equal(idea.body, 'Colour-code the strips\nby location');
  assert.equal(idea.screenplayTitle, null);
  assert.match(f.feedbackMarkdown([idea]), /> Colour-code the strips\n> by location/);
  assert.equal(f.updateFeedback(idea.id, { status: 'planned', note: 'Next' }).note, 'Next');
  assert.equal(f.listFeedback('new').length, 0);
  assert.throws(() => f.updateFeedback(idea.id, { status: 'nope' }), /status must be/);
  assert.throws(() => f.updateFeedback(999, { status: 'done' }), /gone/);
});

test('sentences keep abbreviations and drop menus', () => {
  assert.deepEqual(p.sentences('Home News About\nUse an f/2.8 lens at 3.5 meters when the room is small. Then step back and look at it again.'), [
    'Use an f/2.8 lens at 3.5 meters when the room is small.',
    'Then step back and look at it again.',
  ]);
});
