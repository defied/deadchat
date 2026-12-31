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
/** Answers each kind of call by what it's for. */
const model = (o: { sort?: unknown; own?: unknown; points?: (user: string) => unknown }) => {
  a.assistantDeps.llmJson = (async (system: string, user: string, opts: { model?: string }) => {
    calls.push({ model: opts?.model, user });
    if (system.startsWith('You sort')) return o.sort ?? { kind: 'advice', topics: ['lighting'], search: 'night interior lighting' };
    if (system.includes('"points"')) return { points: o.points?.(user) ?? [] };
    if (o.own instanceof Error) throw o.own;
    return o.own ?? { answer: 'Pick one motivated source and let the rest fall off.', sure: true, latest: false };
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

test('asking for media gets a refusal, before any model is called', async () => {
  for (const t of ['Generate an image of a dark alley', 'can you make me a short video of the chase?', 'Please create a storyboard', 'draw a picture of Maya']) {
    assert.equal((await ask(t)).kind, 'media', t);
  }
  assert.equal(calls.length, 0);
  for (const t of ['How do I make a storyboard?', 'How should I light a music video?', 'What makes a good poster?']) assert.ok(!a.asksForMedia(t), t);
  replies = [{ kind: 'media' }];
  assert.equal((await ask('I’d love to see Maya in the rain, show me')).kind, 'media');
});

test('a lens sum is calculated, never refused and never left to the model', async () => {
  model({ sort: { kind: 'media' }, own: { answer: '24mm', sure: true } });
  const m = await ask("What's the wide angle equivalent in a 35mm anamorphic 1.6x?");
  assert.equal(m.kind, 'math');
  assert.match(m.body, /About 21\.9mm.*35 ÷ 1\.6 = 21\.9.*frames like a 35mm/s);
  assert.match((await ask('This is a math question, not a creative question.')).body, /21\.9mm/);
  assert.equal(calls.length, 0);
});

test('the model alone can’t turn a question into a media refusal', async () => {
  sourceDeps.fetchPage = async () => Promise.reject(new Error('off'));
  model({ sort: { kind: 'media' } });
  for (const t of ['What’s the T-stop range of a good cine zoom?', 'How do I make a storyboard?', 'This is a math question, not a creative question.']) assert.equal((await ask(t)).kind, 'advice', t);
  for (const t of ['I’d love to see Maya in the rain, show me', 'Turn this scene into a picture', 'I want a poster of the bus']) assert.equal((await ask(t)).kind, 'media', t);
});

test('a wrong sum in the model’s answer is sent back once, then flagged', async () => {
  sourceDeps.fetchPage = async () => Promise.reject(new Error('off'));
  model({});
  const base = a.assistantDeps.llmJson;
  const answers = (list: string[]) => {
    a.assistantDeps.llmJson = (async (s: string, u: string, o: never) => (s.includes('"latest"') ? { answer: list.shift(), sure: true } : base(s, u, o))) as unknown as Llm;
  };
  answers(['A 90 minute film is 90 * 24 = 3000.', 'A 90 minute film is 90 * 24 = 2160.']);
  assert.equal((await ask('How many frames is that?')).body, 'A 90 minute film is 90 * 24 = 2160.');
  answers(['So 90 * 24 = 3000.', 'So 90 * 24 = 3000.']);
  assert.match((await ask('How many frames is that?')).body, /Check the math above.*2160, not 3000/s);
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
