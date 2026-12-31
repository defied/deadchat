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
const { calculate, wrongSums } = require('./calculator') as typeof import('./calculator');
const { agentPrompt } = require('../agents') as typeof import('../agents');
const a = require('./assistant') as typeof import('./assistant');
const f = require('./feedback') as typeof import('./feedback');
/* eslint-enable @typescript-eslint/no-require-imports */

const PAGE = [
  'Home Magazine Subscribe',
  'I always begin with the time of day, because that decides where the key light comes from. Then I place the lamps that the audience can see in the room. ' +
    'For a night interior, keep the fill light low so the shadows stay dark. The eye needs one bright reference in the frame to believe that it is night.',
  'We ate lunch on the backlot every day that summer and nobody complained about the food. The caterers were from Ohio and they knew their business very well.',
].join('\n').padEnd(500, ' ');

const realFetchPage = sourceDeps.fetchPage;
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
  sourceDeps.canSearch = () => false;
  sourceDeps.fetchPage = async (url) => {
    fetched.push(url);
    return { url, title: 'T', text: PAGE };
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

type Llm = typeof a.assistantDeps.llmJson;
/** Answers each kind of call by what it's for. `own` may be a list: one reply per call. */
const model = (o: { own?: unknown; points?: (user: string) => unknown }) => {
  a.assistantDeps.llmJson = (async (system: string, user: string, opts: { model?: string }) => {
    calls.push({ model: opts?.model, user });
    if (system.includes('"points"')) return { points: o.points?.(user) ?? [] };
    const own = Array.isArray(o.own) ? o.own.shift() : o.own;
    return { answer: 'Pick one motivated source and let the rest fall off.', sure: true, latest: false, topics: ['lighting'], search: 'night interior lighting', ...(own as object) };
  }) as unknown as Llm;
};
const fill = (user: string) => [{ advice: 'Keep the fill light low so shadows stay dark at night.', sentences: [refOf(user, 'keep the fill light low')] }];

test('it answers from its own knowledge, then adds a quote copied word for word, using only the cinema model', async () => {
  model({
    points: (user) => [
      { advice: 'Keep the fill light low so shadows stay dark at night (S3).', sentences: [refOf(user, 'keep the fill light low')] },
      { advice: 'Use a 5600K HMI through silk.', sentences: ['S99'] },
      { advice: 'Hire a gaffer early.', sentences: [refOf(user, 'keep the fill light low')] },
    ],
  });
  const m = await ask('How do I light a night interior?');
  assert.equal(m.kind, 'advice');
  assert.equal(m.body, 'Pick one motivated source and let the rest fall off.');
  assert.equal(m.points.length, 1, 'the made-up reference and the unrelated claim are dropped');
  assert.equal(m.points[0].quote, 'For a night interior, keep the fill light low so the shadows stay dark.');
  assert.ok(LIBRARY.some((s) => s.url === m.points[0].source.url && s.who === m.points[0].source.who));
  assert.doesNotMatch(m.points[0].advice, /S3/);
  assert.deepEqual([...new Set(calls.map((c) => c.model))], ['shotvl:7b']);
});

test('nothing to quote: its own answer still shows, with links to professionals on the subject', async () => {
  sourceDeps.fetchPage = async () => {
    throw new Error('HTTP 403');
  };
  model({});
  const m = await ask('How do I light a night interior?');
  assert.match(m.body, /motivated source/);
  assert.ok(m.points.length > 0 && m.points.every((x) => x.quote === '' && x.source.readAt === '' && LIBRARY.some((s) => s.url === x.source.url)));
});

test('it searches the web for recent things, when unsure, and when the library has no quote; not otherwise', async () => {
  let searches = 0;
  sourceDeps.canSearch = () => true;
  sourceDeps.webSearch = async () => {
    searches++;
    return [{ url: 'https://blog.example/night', title: 'Night', snippet: '', domain: '' }];
  };
  model({ points: fill });
  await ask('How do I light a night interior?');
  assert.equal(searches, 0);
  for (const own of [{ answer: 'x', sure: false }, { answer: 'x', sure: true, latest: true }]) {
    searches = 0;
    a.clearMessages(sp.id, 1);
    model({ own, points: fill });
    const m = await ask('How do I light a night interior?');
    assert.equal(searches, 1);
    assert.equal(m.points[0].source.web, true);
    assert.equal(m.points[0].source.publisher, 'blog.example');
  }
  searches = 0;
  a.clearMessages(sp.id, 1);
  model({});
  await ask('How do I light a night interior?');
  assert.equal(searches, 1);
  sourceDeps.webSearch = async () => {
    throw new Error('SearXNG 500');
  };
  model({ own: { answer: 'Still here.', sure: false } });
  assert.equal((await ask('How do I light a night interior?')).body, 'Still here.', 'a failed search never costs the answer');
});

test('links the model makes up are taken out of its answer', () => {
  assert.equal(a.cleanAnswer('See [this guide](https://fake.example/x) first. ![p](http://e.example/p.png)'), 'See this guide first. p');
  assert.doesNotMatch(a.cleanAnswer('Go to https://fake.example now'), /fake/);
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

test('no wording is refused: every question reaches the model, whose instructions carry the one limit', async () => {
  sourceDeps.fetchPage = async () => Promise.reject(new Error('off'));
  assert.match(agentPrompt('advisor'), /one limit: you do not create multimedia/);
  model({});
  for (const t of ["What's the wide angle equivalent in a 35mm anamorphic 1.6x?", 'Generate an image of a dark alley', 'How do I make a storyboard?']) {
    const m = await ask(t);
    assert.equal(m.kind, 'advice', t);
    assert.match(m.body, /motivated source/);
  }
});

test('refusals from the earlier version are kept out of what the model reads', async () => {
  db.prepare("INSERT INTO screenplay_assistant_messages (screenplay_id, user_id, role, kind, body) VALUES (?, 1, 'user', 'other', 'What lens?'), (?, 1, 'assistant', 'media', 'I don’t make images')").run(sp.id, sp.id);
  model({ points: fill });
  await ask('What lens should I use tonight?');
  assert.match(calls[0].user, /THEM: What lens\?/);
  assert.doesNotMatch(calls[0].user, /I don’t make images/);
});

test('math: the model sends sums to the calculator and answers with the results', async () => {
  model({ own: [{ answer: 'About 24mm.', calc: ['35 / 1.6'] }, { answer: 'About 22mm.' }], points: fill });
  assert.equal((await ask('What is a 35mm 1.6x anamorphic equivalent to?')).body, 'About 22mm.');
  assert.match(calls[1].user, /35 \/ 1\.6 = 21\.875/);
  model({ own: [{ answer: 'That is 90 * 24 = 3000.' }, { answer: 'Still 90 * 24 = 3000.' }], points: fill });
  assert.match((await ask('How many frames?')).body, /Check the math above.*2160, not 3000/s);
});

test('small talk looks for no sources; an idea for the app can be saved', async () => {
  model({ own: { answer: 'You’re welcome.', topics: [], search: '' } });
  assert.deepEqual([(await ask('Thanks!')).kind, fetched.length, calls.length], ['other', 0, 1]);
  model({ own: { answer: 'Good idea.', idea: true } });
  assert.equal((await ask('The app should export to Word')).kind, 'idea');
});

test('the calculator does arithmetic and nothing else', () => {
  for (const [x, v] of [['35 / 1.6', 21.875], ['35mm ÷ 1.6', 21.875], ['2 * atan(36 / (2 * 50))', 39.5978], ['-2^2 + (1,000 - 1)', 995], ['24 x 60 x 90 = ?', 129600], ['sqrt(16) % 3', 1], ['2 ** 3', 8]] as const) assert.equal(calculate(x), v, x);
  for (const x of ['', '1 / 0', 'process.exit()', 'constructor(1)', '2 +', '(1', '1 2', 'x'.repeat(300)]) assert.equal(calculate(x), null, x);
  assert.deepEqual(wrongSums('35 / 1.6 = 24, 35mm ÷ 1.6 = 22mm, 1,440 x 2 = 2,880, $500 + $250 = $750'), ['35 / 1.6 = 21.88, not 24']);
});

test('pages are read once and kept; a failed page is not retried at once, and older text still serves', async () => {
  const url = LIBRARY[0].url;
  const { readLibraryPages } = require('./sources') as typeof import('./sources'); // eslint-disable-line @typescript-eslint/no-require-imports
  await readLibraryPages([LIBRARY[0]]);
  await readLibraryPages([LIBRARY[0]]);
  assert.equal(fetched.length, 1);
  db.prepare("UPDATE screenplay_source_pages SET checked_at = datetime('now', '-40 days')").run();
  sourceDeps.fetchPage = async (u) => {
    fetched.push(u);
    throw new Error('down');
  };
  assert.equal((await readLibraryPages([LIBRARY[0]]))[0].url, url);
  assert.equal((await readLibraryPages([LIBRARY[0]])).length, 1);
  assert.equal(fetched.length, 2);
});

test('web results: trade sites first, then by rank; no video sites, PDFs or trade pages that moved away', async () => {
  const { searchWeb } = require('./sources') as typeof import('./sources'); // eslint-disable-line @typescript-eslint/no-require-imports
  const hit = (url: string) => ({ url, title: 'Hit', snippet: '', domain: '' });
  sourceDeps.canSearch = () => true;
  sourceDeps.webSearch = async () => ['https://one.example/a', 'https://www.youtube.com/watch?v=1', 'https://two.example/b.pdf', 'https://www.dga.org/good', 'https://theasc.com/moved', 'https://two.example/c'].map(hit);
  sourceDeps.fetchPage = async (u) => ({ url: u.includes('moved') ? 'https://spam.example/' : u, title: 'Page', text: PAGE });
  const got = await searchWeb('night');
  assert.deepEqual(got.map((s) => [s.url, !!s.web]), [['https://www.dga.org/good', false], ['https://one.example/a', true], ['https://two.example/c', true]]);
});

test('a web page inside the private network is never opened', async () => {
  await assert.rejects(realFetchPage('http://127.0.0.1:1/x', 100), /private network/);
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
