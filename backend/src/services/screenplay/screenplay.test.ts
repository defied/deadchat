// Screenplay reading, cleaning, music cues, voices, the prop finder and shot
// examples. The DB is a temp SQLite file.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deadchat-screenplay-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.MEDIA_DIR = path.join(tmp, 'media');
fs.mkdirSync(process.env.MEDIA_DIR, { recursive: true });

/* eslint-disable @typescript-eslint/no-require-imports */
const { runMigrations } = require('../../db/migrate') as typeof import('../../db/migrate');
const db = (require('../../db/connection') as typeof import('../../db/connection')).default;
const script = require('./script') as typeof import('./script');
const prompts = require('./prompts') as typeof import('./prompts');
const store = require('./store') as typeof import('./store');
const render = require('./render') as typeof import('./render');
const { cleanDoc } = require('../../routes/screenplays') as typeof import('../../routes/screenplays');
const voices = require('./voices') as typeof import('./voices');
const finder = require('./finds/finder') as typeof import('./finds/finder');
/* eslint-enable @typescript-eslint/no-require-imports */

import type { ScreenplayDoc } from './types';

before(() => runMigrations());

function doc(): ScreenplayDoc {
  return {
    elements: [
      { id: 's1', type: 'scene', text: "INT. JANE'S KITCHEN - NIGHT" },
      { id: 'a1', type: 'action', text: 'Rain hammers the window. JANE stands at the counter, gripping a knife.' },
      { id: 'c1', type: 'character', text: 'JANE' },
      { id: 'p1', type: 'parenthetical', text: '(whispering)' },
      { id: 'd1', type: 'dialogue', text: 'Who is there?' },
      { id: 'c2', type: 'character', text: 'TOM (O.S.)' },
      { id: 'd2', type: 'dialogue', text: 'It is me.' },
      { id: 'a2', type: 'action', text: 'The door creaks open. TOM steps in, soaked.' },
      { id: 's2', type: 'scene', text: 'EXT. HARBOUR - DAWN' },
      { id: 'a3', type: 'action', text: 'Gulls wheel over empty boats.' },
    ],
    shots: [
      { id: 'sh1', anchorId: 'a1', seconds: 6 },
      { id: 'sh2', anchorId: 'a2', music: 'tense low strings, slow pulse' },
      { id: 'sh3', anchorId: 's2' },
    ],
    characters: [
      { id: 'jane', name: 'Jane', kind: 'human', appearance: 'woman in her forties, short grey hair, sharp features', wardrobe: 'a worn green cardigan' },
      { id: 'tom', name: 'Tom', kind: 'human', appearance: 'tall man, beard, rain-soaked' },
    ],
    settings: { ratio: '21:9' },
  };
}

// ── script ──

test('parseHeading reads the setting, location and time', () => {
  assert.deepEqual(script.parseHeading("INT. JANE'S KITCHEN - NIGHT"), { setting: 'Interior', location: "Jane's kitchen", time: 'night' });
  assert.deepEqual(script.parseHeading('EXT./INT. CAR - MOVING - DAY'), { setting: 'Interior/exterior', location: 'Car', time: 'moving, day' });
  assert.equal(script.parseHeading('12 EXT. HARBOUR - DAWN #12#').location, 'Harbour');
});

test('a shot covers its anchor up to the next shot or scene heading', () => {
  const d = doc();
  const s1 = script.shotSection(d, d.shots[0])!;
  assert.deepEqual(s1.elements.map((e) => e.id), ['a1', 'c1', 'p1', 'd1', 'c2', 'd2']);
  assert.equal(s1.scene?.id, 's1');
  const s2 = script.shotSection(d, d.shots[1])!;
  assert.deepEqual(s2.elements.map((e) => e.id), ['a2']);
  assert.equal(script.shotSection(d, d.shots[2])!.heading?.location, 'Harbour');
});

test('planMusic clamps the cue length and changes hash with the description', () => {
  const d = doc();
  const m = prompts.planMusic(d.shots[1]);
  assert.equal(m.seconds, 20);
  assert.match(m.prompt!, /tense low strings, slow pulse, film score, instrumental/);
  assert.notEqual(prompts.planMusic({ ...d.shots[1], music: 'warm piano' }).hash, m.hash);
  assert.equal(prompts.planMusic({ ...d.shots[1], seconds: 900 }).seconds, 120);
  assert.deepEqual(prompts.planMusic(d.shots[0]), {});
});

test('cleanDoc drops malformed parts and caps sizes', () => {
  const c = cleanDoc({
    elements: [{ id: 'ok', type: 'scene', text: 'INT. A' }, { id: 'bad id!', type: 'scene', text: 'x' }, { id: 'e2', type: 'weird', text: 5 }],
    shots: [{ id: 'sh', anchorId: 'ok', seconds: -4, lens: 9999, type: 'Wide', mentor: { messages: [] }, locked: true }, { id: 'nope' }],
    plans: { ok: { items: [{ id: 'i', kind: 'camera', x: 1e9, y: 0, rot: 0, height: 'sideways' }] } },
    settings: { ratio: '7:3' },
  });
  assert.deepEqual(c.elements, [{ id: 'ok', type: 'scene', text: 'INT. A' }, { id: 'e2', type: 'action', text: '' }]);
  assert.deepEqual([c.shots.length, c.shots[0].seconds], [1, 0]);
  // The old shot box, mentor, lock and set plans are gone: nothing of them is kept.
  assert.deepEqual(Object.keys(c.shots[0]).filter((k) => (c.shots[0] as unknown as Record<string, unknown>)[k] !== undefined).sort(), ['anchorId', 'id', 'seconds']);
  assert.equal('plans' in c, false);
  assert.equal(c.settings.ratio, '21:9');
});

// ── re-render loop ──

function jobs() {
  return db.prepare('SELECT id, type, status, params FROM jobs ORDER BY id').all() as Array<{ id: number; type: string; status: string; params: string }>;
}

test('cleanDoc keeps placeholder profiles and a shot’s example, values and swaps, dropping junk', () => {
  const d = cleanDoc({
    elements: [{ id: 'a1', type: 'action', text: 'x' }],
    shots: [
      {
        id: 'sh1',
        anchorId: 'a1',
        example: 12,
        setup: { size: 'close up', angle: 'sideways' },
        swap: { on: true, people: { 'woman at the desk': 'c1', '': 'c2', 'man': 'bad id!' }, objects: { 'oil lamp': 'p1' } },
        pick: 'example',
      },
      { id: 'sh2', anchorId: 'a1', example: -3, swap: { on: 'yes' }, pick: 'both' },
    ],
    characters: [{ id: 'c1', name: 'Marcus', placeholder: true }, { id: 'c2', name: 'Jane', placeholder: 'x' }],
  });
  assert.equal(d.characters[0].placeholder, true);
  assert.equal(d.characters[1].placeholder, undefined);
  assert.equal(d.shots[0].example, 12);
  assert.deepEqual(d.shots[0].setup, { size: 'Close Up' });
  assert.deepEqual(d.shots[0].swap, { on: true, people: { 'woman at the desk': 'c1' }, objects: { 'oil lamp': 'p1' } });
  assert.equal(d.shots[1].example, undefined);
  assert.equal(d.shots[1].swap, undefined);
  assert.equal(d.shots[0].pick, 'example');
  assert.equal(d.shots[1].pick, undefined);
});

test('cleanDoc keeps the pitch and drops junk', () => {
  const d = cleanDoc({
    elements: [{ id: 'a1', type: 'action', text: 'x' }],
    pitch: {
      logline: 'A lighthouse keeper hides a storm.',
      vision: { statement: 'Quiet dread.', comps: ['Moonlight meets The Lighthouse', '', 42], moodboard: [3, 'x', -1, 7] },
      treatment: 'ACT ONE\nThe storm arrives.',
      reel: {
        items: [
          { id: 'r1', source: { kind: 'upload', mediaRowId: 9 }, in: 2, out: 6.5, caption: 'Silence' },
          { id: 'r2', source: { kind: 'frame', shotId: 'sh1' }, hold: 3 },
          { id: 'r3', source: { kind: 'nope' } },
          { id: 'r4', source: { kind: 'upload', mediaRowId: 2 }, in: 5, out: 1 },
        ],
        soundtrack: { kind: 'cue', shotId: 'sh2' },
        openCard: false,
        endCard: 'IN DEVELOPMENT',
      },
    },
  });
  assert.equal(d.pitch!.logline, 'A lighthouse keeper hides a storm.');
  assert.deepEqual(d.pitch!.vision!.comps, ['Moonlight meets The Lighthouse']);
  assert.deepEqual(d.pitch!.vision!.moodboard, [3, 7]);
  assert.deepEqual(d.pitch!.reel!.items.map((i) => i.id), ['r1', 'r2', 'r4']);
  assert.equal(d.pitch!.reel!.items[2].out, undefined, 'an out point before the in point is dropped');
  assert.deepEqual(d.pitch!.reel!.soundtrack, { kind: 'cue', shotId: 'sh2' });
  assert.equal(d.pitch!.reel!.openCard, false);
  assert.equal(cleanDoc({ elements: [] }).pitch, undefined);
});

test('dialogue lines are spoken in each character’s voice, re-made only when the words or voice change', () => {
  const sp = store.createScreenplay(1, 'Voices', doc());
  assert.deepEqual(voices.dialogueLines(sp).map((l) => [l.shotId, l.cue, l.text]), [['sh1', 'JANE', 'Who is there?'], ['sh1', 'TOM', 'It is me.']]);
  assert.equal(voices.characterFor(sp.doc.characters, 'JANE')!.id, 'jane');
  assert.deepEqual(['JANE:', 'JANE (V.O.)', 'Jane ^', 'JANE (CONT\'D):'].map((c) => script.cueName(c)), ['JANE', 'JANE', 'Jane', 'JANE']);
  assert.equal(voices.characterFor([{ id: 'x', name: 'Jane Doe', kind: 'human' }], 'JANE')!.id, 'x', 'first name answers');

  // No voices yet: nothing queued, and the writer is told who's missing one.
  const none = voices.queueLines(sp, 1);
  assert.equal(none.queued, 0);
  assert.deepEqual(none.skipped, [{ cue: 'JANE', reason: 'Jane has no voice yet' }, { cue: 'TOM', reason: 'Tom has no voice yet' }]);

  // Jane gets an uploaded sample.
  const mediaId = Number(db.prepare("INSERT INTO media (user_id, type, filename, mime, size_bytes) VALUES (1, 'audio', 'jane.wav', 'audio/wav', 10)").run().lastInsertRowid);
  const sample = store.addMedia(sp.id, 'sound', voices.voiceTarget('jane'), { status: 'ready', media_id: mediaId });
  let v = 1;
  const edit = (fn: (d: ScreenplayDoc) => void) => {
    const d = store.getScreenplay(sp.id)!.doc;
    fn(d);
    v = store.saveScreenplay(sp.id, v, { doc: d }).version;
  };
  edit((d) => (d.characters[0].voiceRef = { kind: 'upload', mediaRowId: sample.id }));
  const before = jobs().length;
  const r1 = voices.queueLines(store.getScreenplay(sp.id)!, 1);
  assert.deepEqual([r1.queued, r1.current], [1, 0]);
  assert.deepEqual(r1.skipped, [{ cue: 'TOM', reason: 'Tom has no voice yet' }]);
  const job = jobs().slice(before)[0];
  assert.equal(job.type, 'tts');
  assert.deepEqual(JSON.parse(job.params), { referenceMediaId: mediaId, prompt: 'Who is there?', language: 'en' });
  const row = store.listMedia(sp.id, 'sound').find((m) => m.target === voices.lineTarget('d1'))!;
  assert.equal(row.label, 'JANE: Who is there?');
  assert.equal(JSON.parse(row.meta!).shotId, 'sh1');

  // Same words, same voice: nothing new. New words: the old pending line is replaced.
  assert.deepEqual(voices.queueLines(store.getScreenplay(sp.id)!, 1).queued, 0);
  edit((d) => (d.elements[4].text = 'Who’s there?'));
  assert.equal(voices.queueLines(store.getScreenplay(sp.id)!, 1).queued, 1);
  assert.equal(store.getMedia(row.id)!.status, 'superseded');
  assert.equal(jobs().length, before + 2);

  // Only the shots asked for.
  assert.equal(voices.dialogueLines(store.getScreenplay(sp.id)!, ['sh2']).length, 0);

  // A removed sample, and cleanDoc keeps a valid voice source only.
  store.deleteMedia(sample.id);
  assert.deepEqual(voices.queueLines(store.getScreenplay(sp.id)!, 1).skipped[0], { cue: 'JANE', reason: 'Jane’s voice sample was removed' });
  const cleaned = cleanDoc({ elements: [{ id: 'a1', type: 'action', text: 'x' }], characters: [{ id: 'a', name: 'A', voiceRef: { kind: 'upload', mediaRowId: 3 } }, { id: 'b', name: 'B', voiceRef: { kind: 'studio', characterId: 'x' } }] });
  assert.deepEqual(cleaned.characters.map((c) => c.voiceRef), [{ kind: 'upload', mediaRowId: 3 }, undefined]);
});

test('saving with a stale version is refused', () => {
  const sp = store.createScreenplay(1, 'Conflict', doc());
  store.saveScreenplay(sp.id, 1, { title: 'A' });
  assert.throws(() => store.saveScreenplay(sp.id, 1, { title: 'B' }), store.VersionConflict);
});

test('casting asks for each look in turn, keeps the brief, and falls back to the description', async () => {
  const c = { id: 'ch1', name: 'Ferk', age: '20s', gender: 'male', personality: 'cocky influencer', appearance: 'red hair', wardrobe: 'neon hoodie, sneakers' };
  assert.match(render.castingBrief(c), /Name: Ferk\nAge: 20s\nGender: male\nAppearance so far: red hair\nPersonality: cocky influencer/);
  const real = render.castingDeps.llmJson;
  try {
    const systems: string[] = [];
    render.castingDeps.llmJson = (async (sys: string) => {
      systems.push(sys);
      const n = systems.length;
      if (n === 1) return { label: 'Ferk - narrow fox face', appearance: 'Wiry and freckled, copper curls, a narrow fox-like face, pale grey eyes.' };
      if (n === 2) return { label: '2-5 word summary', appearance: 'Ferk has a stocky frame, a buzz-cut ginger scalp, a broken nose and a heavy jaw.' };
      if (n <= 4) return { appearance: 'red' };
      throw new Error('offline');
    }) as typeof real;
    const looks = await render.castingLooks(c);
    assert.equal(systems.length, 2 + 2 + 2, 'a bad answer is retried once');
    assert.match(systems[0], /Every trait the brief states is fixed/);
    assert.match(systems[1], /clearly different from these already proposed: narrow fox face/);
    assert.deepEqual(looks[0], { label: 'narrow fox face', appearance: 'Wiry and freckled, copper curls, a narrow fox-like face, pale grey eyes.' });
    assert.equal(looks[1].label, 'a stocky frame', 'template labels are replaced, without the name');
    assert.deepEqual(looks[2], { label: 'Take 3', appearance: 'red hair' });
    assert.deepEqual(looks[3], { label: 'Take 4', appearance: 'red hair' });
  } finally {
    render.castingDeps.llmJson = real;
  }
  const head = prompts.castingPrompt({ ...c, appearance: 'Wiry and freckled' });
  assert.match(head, /^Casting headshot: Wiry and freckled\. tight head-and-shoulders close-up/);
  assert.doesNotMatch(head, /hoodie|sneakers/, 'no costume in a casting headshot');
});

// ── shot finder ──

test('props: kept through cleanDoc, searched by what they are', () => {
  const d = doc();
  d.props = [
    { id: 'p1', name: 'Knife', aliases: 'the blade, cleaver', description: 'a heavy black-handled chef’s knife' },
    { id: 'p2', name: 'Umbrella' },
  ];
  const clean = cleanDoc({ ...d, props: [...d.props, { name: 'no id' }, { id: 'p3', name: 'Lamp', primaryRefId: 'x' }] });
  assert.deepEqual(clean.props!.map((p) => p.id), ['p1', 'p2', 'p3']);
  assert.equal(clean.props![2].primaryRefId, undefined);
  const plan = finder.planPropFind(d.props[0]);
  assert.equal(plan.look, 'a heavy black-handled chef’s knife');
  assert.ok(plan.queries.includes('knife'));
  assert.match(prompts.propPrompt(d.props[0]), /^Product reference photo of Knife: a heavy black-handled chef’s knife\. the whole object in frame/);
});

test('a prop search keeps its photos as prop images', async () => {
  const d = doc();
  d.props = [{ id: 'p1', name: 'Knife', description: 'black handle' }];
  const sp = store.createScreenplay(1, 'Props', d);
  const real = { ...finder.deps };
  const realFetch = globalThis.fetch;
  try {
    let wide: boolean | null = null;
    finder.deps.searchOpenverseImages = async (q, o) => {
      wide = o.wide;
      return o.page > 1 ? [] : [{ key: `openverse:${q}`, source: 'openverse', sourceName: 'Flickr', title: q, creator: null, license: { code: 'cc0', name: 'CC0', url: null, commercial: true, derivatives: true, attribution: false, rank: 0 }, landingUrl: 'https://x', imageUrl: 'https://x/i.jpg', thumbUrl: 'https://x/t.jpg', width: 800, height: 800, tags: [], query: q, sourceScore: 1 }];
    };
    finder.deps.searchPexels = async () => [];
    finder.deps.searchUnsplash = async () => [];
    const f = finder.createFind(sp, finder.propTarget('p1'));
    let x = f;
    for (let i = 0; i < 100 && x.status !== 'done' && x.status !== 'failed'; i++) {
      await new Promise((r) => setTimeout(r, 5));
      x = finder.getFind(f.id)!;
    }
    assert.equal(x.status, 'done', x.error ?? '');
    assert.equal(wide, false, 'props are not searched as wide frames');
    globalThis.fetch = (async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })) as typeof fetch;
    const rowId = await finder.keepFound(sp, x, x.candidates[0].key, (bytes) => Number(db.prepare("INSERT INTO media (user_id, type, filename, mime, size_bytes) VALUES (1, 'image', 'p.png', 'image/png', ?)").run(bytes.length).lastInsertRowid));
    const row = store.getMedia(rowId)!;
    assert.deepEqual([row.role, row.target], ['prop', 'p1']);
  } finally {
    Object.assign(finder.deps, real);
    globalThis.fetch = realFetch;
  }
});

// ── recreate ──

test('finder relevance: most of the query must be in the title or tags; stems match', () => {
  const c = (title: string, query: string, tags: string[] = []) => ({ title, query, tags });
  assert.equal(finder.relevance(c('lean-to shed taking shape', 'phone lean')), 0.5);
  assert.ok(finder.relevance(c('Stormy night: lightning over the city skyline', 'lightning storm city skyline')) >= 0.75);
  assert.equal(finder.relevance(c('Brooklyn Bridge', 'young man smartphone street')), 0);
  assert.ok(finder.relevance(c('A young man on his phones', 'young man smartphone', ['smartphone'])) === 1);
});

test('ShotVL answers are read from letters or names', () => {
  const framing = require('./finds/framing') as typeof import('./finds/framing');
  assert.equal(framing.parseChoice('B', framing.SIZES), 'Wide');
  assert.equal(framing.parseChoice('(D) Medium', framing.SIZES), 'Medium');
  assert.equal(framing.parseChoice('The answer is E.', framing.SIZES), 'Medium Close Up');
  assert.equal(framing.parseChoice('It is a medium close up shot', framing.SIZES), 'Medium Close Up', 'longest name wins');
  assert.equal(framing.parseChoice('no idea', framing.SIZES), null);
});

test('shot values are kept only from the lists', () => {
  const cinema = require('./cinema') as typeof import('./cinema');
  assert.deepEqual(cinema.cleanSetup({ size: 'medium close up', framing: 'Over the shoulder', angle: 'sideways', junk: 'x' }), { size: 'Medium Close Up', framing: 'Over the shoulder' });
  assert.equal(cinema.cleanSetup({ angle: 'nope' }), undefined);
});

test('GPU gate: a loaded model goes straight away; an unloaded one waits for the running render, then holds back new renders', async () => {
  const gate = require('./gpuGate') as typeof import('./gpuGate');
  const real = { ...gate.deps };
  try {
    let renders = { running: 1, queued: 2 };
    const waits: string[] = [];
    gate.deps.loaded = async () => ['shotvl:7b'];
    gate.deps.renders = () => renders;
    gate.deps.sleep = async () => {
      renders = { running: 0, queued: 2 };
    };
    assert.equal(await gate.withGpu('shotvl:7b', async () => 'fast', (w) => waits.push(w)), 'fast');
    assert.equal(waits.length, 0, 'loaded: no wait');
    renders = { running: 1, queued: 2 };
    let heldInside = false;
    const out = await gate.withGpu('qwen3.8:27b', async () => ((heldInside = gate.gpuHeld()), 'after'), (w) => waits.push(w));
    assert.equal(out, 'after');
    assert.equal(waits.length, 1);
    assert.match(waits[0], /Queued: waiting for the image render \(and 2 more\) to finish before loading qwen3\.8:27b/);
    assert.equal(heldInside, true, 'new renders are held back while it runs');
    assert.equal(gate.gpuHeld(), false);
  } finally {
    Object.assign(gate.deps, real);
  }
});

test('film agents: every agent is listed with editable instructions and a fixed output format; a screenplay’s own instructions are used', async () => {
  const agents = require('./agents') as typeof import('./agents');
  const list = agents.listAgents();
  assert.deepEqual(list.map((a) => a.id).sort(), ['advisor', 'breakdown', 'casting', 'checker', 'describer', 'reviewer', 'sound', 'spotter']);
  for (const a of list) {
    assert.ok(a.instructions.length > 40, a.id);
    assert.match(a.format, /^(Return|Propose ONE look)/, `${a.id} keeps its output format`);
    assert.doesNotMatch(a.instructions, /Return \{/, `${a.id} instructions hold no format`);
  }
  const examples = require('./examples/examples') as typeof import('./examples/examples');
  const real = examples.exampleDeps.chat;
  try {
    let system = '';
    examples.exampleDeps.chat = (async (sys: string) => ((system = sys), { model: 'v', text: '{"people": ["woman at the desk"], "objects": ["oil lamp"]}' })) as typeof real;
    const seen = await agents.withAgentPrompts({ spotter: 'Only list people.' }, () => examples.exampleDeps.detect('AAAA'));
    assert.deepEqual(seen, { people: ['woman at the desk'], objects: ['oil lamp'] });
    assert.match(system, /^Only list people\.\nReturn \{"people"/, 'own instructions + the fixed format');
    await examples.exampleDeps.detect('AAAA');
    assert.match(system, /^You look at a frame from a film/, 'default outside the screenplay');
  } finally {
    examples.exampleDeps.chat = real;
  }
  const clean = cleanDoc({ ...doc(), agentPrompts: { spotter: 'Mine', bogus: 'x', checker: '  ' } });
  assert.deepEqual(clean.agentPrompts, { spotter: 'Mine' });
});


// ── music cues ──

test('music cues render once the description settles; frames are never drawn from the script', () => {
  const sp = store.createScreenplay(1, 'Music', doc());
  const before = jobs().length;
  const t0 = 5_000_000;
  assert.equal(render.reconcile(sp.id, t0), true);
  assert.equal(jobs().length, before);
  render.reconcile(sp.id, t0 + render.STABLE_MS);
  const made = jobs().slice(before);
  assert.deepEqual(made.map((j) => j.type), ['audio'], 'only the cue: no frame from the script');
  assert.deepEqual([JSON.parse(made[0].params).catalogId, JSON.parse(made[0].params).duration], ['ace-step-v1', 20]);
  // Changed afterwards: it waits for refresh.
  const d = store.getScreenplay(sp.id)!.doc;
  d.shots[1].music = 'warm cello, hopeful';
  store.saveScreenplay(sp.id, 1, { doc: d });
  render.reconcile(sp.id, t0 + 10 * render.STABLE_MS);
  render.reconcile(sp.id, t0 + 11 * render.STABLE_MS);
  assert.equal(jobs().length, before + 1);
  assert.equal(render.musicStale(sp.id, store.getScreenplay(sp.id)!.doc.shots[1]), true);
  render.refreshShots(sp.id, ['sh2']);
  assert.equal(jobs().length, before + 2);
});

// ── shot examples ──

const examples = require('./examples/examples') as typeof import('./examples/examples');
const fetchMod = require('./examples/fetch') as typeof import('./examples/fetch');
const framesMod = require('./examples/frames') as typeof import('./examples/frames');

const READ = { size: 'Medium', framing: 'Single', angle: 'Eye level', lens: 'Medium', lightType: 'Practical light', lightCondition: 'High contrast', composition: 'Right heavy' } as const;

async function tmpImage(w = 1600, h = 900): Promise<string> {
  const sharp = (require('sharp') as typeof import('sharp'));
  const file = path.join(tmp, `img-${Math.random().toString(36).slice(2)}.png`);
  await sharp({ create: { width: w, height: h, channels: 3, background: { r: 40, g: 30, b: 20 } } }).png().toFile(file);
  return file;
}

async function until(fn: () => boolean, ms = 3000): Promise<void> {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function withExampleDeps<T>(fn: () => Promise<T>): Promise<T> {
  const real = { ...examples.exampleDeps };
  const realClip = { ...examples.clipDeps };
  // No ComfyUI in tests: the camera-path model counts as not installed unless a test says so.
  examples.clipDeps.available = (id: string) => (id === examples.CAMERA_MODEL ? false : undefined);
  examples.exampleDeps.analyze = async () => ({ ...READ });
  examples.exampleDeps.detect = async () => ({ people: ['woman at the counter'], objects: ['kitchen knife', 'kettle'] });
  try {
    return await fn();
  } finally {
    Object.assign(examples.exampleDeps, real);
    Object.assign(examples.clipDeps, realClip);
  }
}

/** A screenplay whose shot sh1 has an analysed image example; returns it and the example row id. */
async function withExample() {
  const sp = store.createScreenplay(1, 'Examples', doc());
  const file = await tmpImage();
  const tmpCopy = `${file}.upload`;
  fs.copyFileSync(file, tmpCopy);
  const row = examples.addExample(sp, 'sh1', { file: { tmpPath: tmpCopy, mime: 'image/png', filename: 'still.png' } });
  assert.equal(row.status, 'pending');
  await until(() => store.getMedia(row.id)!.status !== 'pending');
  const d = store.getScreenplay(sp.id)!.doc;
  d.shots[0].example = row.id;
  const saved = store.saveScreenplay(sp.id, 1, { doc: d });
  return { sp: store.getScreenplay(sp.id)!, rowId: row.id, version: saved.version };
}

test('an example is read by ShotVL and, untouched, becomes the shot’s frame as it is', async () => {
  await withExampleDeps(async () => {
    const { sp, rowId } = await withExample();
    const row = store.getMedia(rowId)!;
    assert.equal(row.status, 'ready', row.error ?? '');
    const meta = examples.parseMeta<import('./examples/examples').ExampleMeta>(row)!;
    assert.deepEqual(meta.analysis, READ);
    assert.deepEqual(meta.detected, { people: ['woman at the counter'], objects: ['kitchen knife', 'kettle'] });
    assert.deepEqual([meta.kind, meta.stage, meta.stills!.length, meta.width, meta.height], ['image', 'done', 1, 1280, 720]);
    const frames = store.listMedia(sp.id, 'frame').filter((r) => r.target === 'sh1');
    assert.equal(frames.length, 1);
    assert.equal(frames[0].status, 'ready');
    assert.notEqual(frames[0].media_id, meta.key, 'the frame is its own copy');
    assert.deepEqual(examples.parseMeta<{ generated: import('./examples/examples').GeneratedMeta }>(frames[0])!.generated.changes, []);
  });
});

test('generating with untouched values copies the example; changed values draw from it with FLUX.2', async () => {
  await withExampleDeps(async () => {
    const { sp, rowId, version } = await withExample();
    const before = jobs().length;
    const same = examples.generateFrame(sp, 'sh1');
    assert.equal(same.status, 'ready');
    assert.equal(jobs().length, before, 'nothing to draw');

    // Movement alone doesn't change the frame: it's the example, animated with the move.
    const d = store.getScreenplay(sp.id)!.doc;
    d.shots[0].setup = { ...READ, movement: 'Arc' };
    let v = store.saveScreenplay(sp.id, version, { doc: d }).version;
    const moving = examples.generateFrame(store.getScreenplay(sp.id)!, 'sh1');
    assert.equal(moving.status, 'ready');
    assert.equal(jobs().length, before + 1, 'one image-to-video job');
    const clipJob = JSON.parse(jobs()[jobs().length - 1].params);
    assert.deepEqual([clipJob.catalogId, clipJob.imageMediaId], ['wan22-14b-i2v', moving.media_id]);
    assert.match(clipJob.prompt, /^The camera arcs in a smooth half circle around the subject/);
    const clips = store.listMedia(sp.id, 'clip').filter((r) => r.target === 'sh1');
    assert.deepEqual(clips.map((r) => [r.status, r.label]), [['pending', 'Arc']]);
    assert.equal(examples.parseMeta<{ clip: import('./examples/examples').ClipMeta }>(clips[0])!.clip.frame, moving.id);
    // The same frame isn't animated twice.
    assert.equal(examples.startClip(store.getScreenplay(sp.id)!, moving), null);

    d.shots[0].setup = { ...READ, size: 'Close Up', angle: 'Low angle' };
    v = store.saveScreenplay(sp.id, v, { doc: d }).version;
    const drawn = examples.generateFrame(store.getScreenplay(sp.id)!, 'sh1');
    assert.equal(drawn.status, 'pending');
    assert.equal(store.listMedia(sp.id, 'clip').filter((r) => r.status === 'pending').length, 0, 'no move: the old clip is dropped');
    const job = jobs()[jobs().length - 1];
    const params = JSON.parse(job.params);
    const key = examples.parseMeta<import('./examples/examples').ExampleMeta>(store.getMedia(rowId))!.key;
    assert.deepEqual([params.catalogId, params.refMediaIds, params.ratio], ['flux2-dev', [key], '16:9']);
    assert.match(params.prompt, /^Remake image 1/);
    assert.match(params.prompt, /shot size from medium to close up; camera angle from eye level to low angle/);
    const gen = examples.parseMeta<{ generated: import('./examples/examples').GeneratedMeta }>(drawn)!.generated;
    assert.deepEqual(gen.changes.map((c) => c.field), ['size', 'angle']);

    // Swapping in the cast: Jane's photo becomes image 2; a swap for someone not in the example is ignored.
    const { saveMedia } = require('../mediaStore') as typeof import('../mediaStore');
    const photo = saveMedia({ userId: 1, type: 'image', bytes: Buffer.from('x'), mime: 'image/png' });
    const photo2 = saveMedia({ userId: 1, type: 'image', bytes: Buffer.from('y'), mime: 'image/png' });
    store.addMedia(sp.id, 'character', 'jane', { status: 'ready', media_id: photo2.id });
    store.addMedia(sp.id, 'character', 'jane', { status: 'ready', media_id: photo.id });
    d.shots[0].setup = { ...READ };
    d.shots[0].swap = { on: true, people: { 'woman at the counter': 'jane', 'man outside': 'tom' }, objects: { kettle: 'nope' } };
    store.saveScreenplay(sp.id, v, { doc: d });
    examples.generateFrame(store.getScreenplay(sp.id)!, 'sh1');
    const swapped = JSON.parse(jobs()[jobs().length - 1].params);
    // Both of Jane's photos go in (newest first), and the result is checked against them.
    assert.deepEqual(swapped.refMediaIds, [key, photo.id, photo2.id]);
    assert.match(swapped.prompt, /Keep the camera position, framing, angle, lens and light exactly as in image 1/);
    assert.match(swapped.prompt, /Replace the woman at the counter entirely with Jane, the exact person shown in images 2 and 3: the same face/);
    assert.match(swapped.prompt, /not a blend with the original person \(woman in her forties/);
    assert.equal(swapped.verifyAttempts, 3);
    assert.deepEqual(swapped.likeness, [{ name: 'Jane', mediaIds: [photo.id, photo2.id] }]);
    assert.doesNotMatch(swapped.prompt, /Tom|kettle/);
    // Only the newest frame is waiting: the earlier drawing was dropped.
    assert.deepEqual(store.listMedia(sp.id, 'frame').filter((r) => r.target === 'sh1' && r.status === 'pending').length, 1);
  });
});

test('a drawn frame with a camera move is animated once its job finishes', async () => {
  await withExampleDeps(async () => {
    const { sp, version } = await withExample();
    const d = store.getScreenplay(sp.id)!.doc;
    d.shots[0].setup = { ...READ, size: 'Close Up', movement: 'Dolly in' };
    d.shots[0].seconds = 30;
    store.saveScreenplay(sp.id, version, { doc: d });
    const drawn = examples.generateFrame(store.getScreenplay(sp.id)!, 'sh1');
    assert.equal(drawn.status, 'pending');
    assert.equal(store.listMedia(sp.id, 'clip').length, 0, 'nothing to animate yet');
    const out = (require('../mediaStore') as typeof import('../mediaStore')).saveMedia({ userId: 1, type: 'image', bytes: Buffer.from('f'), mime: 'image/png' });
    db.prepare("UPDATE jobs SET status = 'succeeded', result = ? WHERE id = ?").run(JSON.stringify({ media_ids: [out.id] }), drawn.job_id);
    render.syncJobs(sp.id);
    const clips = store.listMedia(sp.id, 'clip');
    assert.equal(clips.length, 1);
    const params = JSON.parse(jobs().find((j) => j.id === clips[0].job_id)!.params);
    assert.deepEqual([params.imageMediaId, params.duration], [out.id, 8], 'the drawn frame, as long as the model allows');
    assert.match(params.prompt, /dollies slowly forward/);
    render.syncJobs(sp.id);
    assert.equal(store.listMedia(sp.id, 'clip').length, 1, 'not animated twice');
  });
});

test('ShotVL checks a finished clip: shown only when it reads the new values, rendered again when not, failed after 3 tries', async () => {
  await withExampleDeps(async () => {
    const { sp, version } = await withExample();
    const d = store.getScreenplay(sp.id)!.doc;
    d.shots[0].setup = { ...READ, movement: 'Arc' };
    store.saveScreenplay(sp.id, version, { doc: d });
    examples.generateFrame(store.getScreenplay(sp.id)!, 'sh1');
    const clipRow = () => store.listMedia(sp.id, 'clip').filter((r) => r.target === 'sh1' && r.status !== 'superseded').pop()!;
    const meta = () => examples.parseMeta<{ clip: import('./examples/examples').ClipMeta }>(clipRow())!.clip;
    assert.deepEqual(meta().expect, { movement: 'Arc' });
    const { saveMedia } = require('../mediaStore') as typeof import('../mediaStore');
    const finish = () => {
      const out = saveMedia({ userId: 1, type: 'video', bytes: Buffer.from('v'), mime: 'video/mp4' });
      db.prepare("UPDATE jobs SET status = 'succeeded', result = ? WHERE id = ?").run(JSON.stringify({ media_ids: [out.id] }), clipRow().job_id);
      render.syncJobs(sp.id);
      return out.id;
    };
    let seenKey = -1;
    examples.exampleDeps.videoStills = async () => ({ frames: [Buffer.from('a'), Buffer.from('b')], key: 1, width: 1280, height: 720, duration: 5 });
    examples.exampleDeps.analyze = async (stills) => {
      seenKey = stills.key;
      return { ...READ, movement: 'Dolly in' };
    };

    // Read as a dolly: rejected and rendered again, told what was wrong.
    const firstJob = clipRow().job_id;
    finish();
    await until(() => meta().attempt === 2);
    assert.equal(seenKey, 0, 'size and the rest are read where the shot starts');
    assert.equal(clipRow().status, 'pending');
    assert.notEqual(clipRow().job_id, firstJob);
    assert.match(JSON.parse(jobs().find((j) => j.id === clipRow().job_id)!.params).prompt, /^camera movement: it must be arc, not dolly in\. The camera arcs/);
    assert.deepEqual(meta().checks![0].wrong, [{ field: 'movement', want: 'Arc', got: 'Dolly in' }]);

    // Read as an arc: shown.
    examples.exampleDeps.analyze = async () => ({ ...READ, movement: 'Arc' });
    const good = finish();
    await until(() => clipRow().status !== 'pending');
    assert.deepEqual([clipRow().status, clipRow().media_id], ['ready', good]);

    // Three rejections in a row: failed, with what ShotVL saw.
    const d2 = store.getScreenplay(sp.id)!.doc;
    d2.shots[0].setup = { ...READ, movement: 'Crane', size: 'Close Up' };
    store.saveScreenplay(sp.id, store.getScreenplay(sp.id)!.version, { doc: d2 });
    const drawn = examples.generateFrame(store.getScreenplay(sp.id)!, 'sh1');
    const still = saveMedia({ userId: 1, type: 'image', bytes: Buffer.from('f'), mime: 'image/png' });
    db.prepare("UPDATE jobs SET status = 'succeeded', result = ? WHERE id = ?").run(JSON.stringify({ media_ids: [still.id] }), drawn.job_id);
    render.syncJobs(sp.id);
    assert.deepEqual(meta().expect, { movement: 'Crane', size: 'Close Up' });
    examples.exampleDeps.analyze = async () => ({ ...READ, movement: 'Crane' });
    for (let i = 1; i <= examples.CLIP_ATTEMPTS; i++) {
      finish();
      await until(() => clipRow().status === 'failed' || meta().attempt === i + 1);
    }
    assert.equal(clipRow().status, 'failed');
    assert.match(clipRow().error!, /ShotVL rejected all 3 tries: shot size looked like medium, not close up/);
  });
});

test('with the camera-path model installed, a move is rendered along its camera path, full steps', async () => {
  await withExampleDeps(async () => {
    examples.clipDeps.available = () => true;
    const { sp, version } = await withExample();
    const d = store.getScreenplay(sp.id)!.doc;
    d.shots[0].setup = { ...READ, movement: 'Arc' };
    store.saveScreenplay(sp.id, version, { doc: d });
    examples.generateFrame(store.getScreenplay(sp.id)!, 'sh1');
    const params = JSON.parse(jobs()[jobs().length - 1].params);
    assert.deepEqual([params.catalogId, params.camera, params.fast], ['wan22-14b-camera', { move: 'Arc' }, false]);
  });
});

test('ShotVL can’t always tell close moves apart: an arc read as a truck passes, a dolly doesn’t', () => {
  assert.deepEqual(examples.clipMismatches({ movement: 'Arc' }, { movement: 'Truck' }), []);
  assert.deepEqual(examples.clipMismatches({ movement: 'Crane' }, { movement: 'Pedestal' }), []);
  assert.equal(examples.clipMismatches({ movement: 'Arc' }, { movement: 'Dolly in' }).length, 1);
  assert.equal(examples.clipMismatches({ movement: 'Arc', size: 'Close Up' }, { movement: 'Arc', size: 'Medium' }).length, 1);
});

test('camera move prompts and what counts as moving', () => {
  assert.equal(examples.isMoving('Static'), false);
  assert.equal(examples.isMoving(undefined), false);
  assert.equal(examples.isMoving('Arc'), true);
  assert.match(examples.clipPrompt('Arc', { people: ['Jane'] }), /orbit shot.*Jane keeps the same face and look throughout/s);
  assert.match(examples.clipPrompt('Whip pan'), /^Camera movement: whip pan/);
});

test('an example needs ShotVL’s read before a frame can be made, and a still can’t be trimmed', async () => {
  await withExampleDeps(async () => {
    examples.exampleDeps.analyze = async () => {
      throw new Error('Set the cinematography model (e.g. shotvl:7b) in Admin › Media to read examples');
    };
    const sp = store.createScreenplay(1, 'No ShotVL', doc());
    const file = await tmpImage(800, 800);
    const row = examples.addExample(sp, 'sh1', { file: { tmpPath: file, mime: 'image/png', filename: 'a.png' } });
    await until(() => store.getMedia(row.id)!.status !== 'pending');
    assert.match(store.getMedia(row.id)!.error!, /cinematography model/);
    const d = store.getScreenplay(sp.id)!.doc;
    d.shots[0].example = row.id;
    store.saveScreenplay(sp.id, 1, { doc: d });
    assert.throws(() => examples.generateFrame(store.getScreenplay(sp.id)!, 'sh1'), /still reading/);
    await assert.rejects(examples.retrim(store.getScreenplay(sp.id)!, 'sh1', row.id, { in: 1 }), /Only a video/);
    assert.throws(() => examples.addExample(sp, 'sh1', { file: { tmpPath: file, mime: 'application/pdf', filename: 'x.pdf' } }), /JPG, PNG/);
    assert.throws(() => examples.addExample(sp, 'gone', { url: 'https://example.com/a.jpg' }), /no longer exists/);
  });
});

test('a video example is sampled across the part used; movement is read from the frames in order', async () => {
  const realRun = framesMod.frameDeps.run;
  const calls: string[][] = [];
  const png = fs.readFileSync(await tmpImage(1920, 800));
  framesMod.frameDeps.run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'ffprobe') return '12.0\n';
    fs.writeFileSync(args[args.length - 1], png);
    return '';
  };
  try {
    const stills = await framesMod.videoStills('/x.mp4', { in: 2, out: 6 });
    assert.equal(stills.frames.length, framesMod.FRAME_COUNT);
    assert.deepEqual([stills.key, stills.duration, stills.width], [4, 12, 1280]);
    assert.deepEqual(calls.filter((c) => c[0] === 'ffmpeg').map((c) => Number(c[c.indexOf('-ss') + 1])), [2.25, 2.75, 3.25, 3.75, 4.25, 4.75, 5.25, 5.75]);
  } finally {
    framesMod.frameDeps.run = realRun;
  }
  assert.deepEqual(framesMod.sampleTimes(0, 1, 2), [0.25, 0.75]);
});

test('example links: only public http(s) addresses, page media found, shapes and changes worked out', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1']) assert.equal(fetchMod.isPrivateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '151.101.1.69', '2606:4700::1111']) assert.equal(fetchMod.isPrivateAddress(ip), false, ip);
  await assert.rejects(fetchMod.checkPublicUrl('file:///etc/passwd'), /Only http and https/);
  await assert.rejects(fetchMod.checkPublicUrl('http://169.254.169.254/latest/meta-data'), /private network/);
  await assert.rejects(fetchMod.checkPublicUrl('not a url'), /isn’t a web address/);
  const real = fetchMod.lookupDeps.lookup;
  fetchMod.lookupDeps.lookup = (async () => [{ address: '10.0.0.5', family: 4 }]) as unknown as typeof real;
  try {
    await assert.rejects(fetchMod.checkPublicUrl('https://sneaky.example.com/a.jpg'), /private network/);
  } finally {
    fetchMod.lookupDeps.lookup = real;
  }
  assert.deepEqual(
    fetchMod.pageMedia('<meta property="og:image" content="/a.jpg?x=1&amp;y=2"><meta name="twitter:image" content="https://cdn.example.com/b.png"><meta property="og:video" content="https://v.example.com/c.mp4">', 'https://example.com/page'),
    ['https://v.example.com/c.mp4', 'https://example.com/a.jpg?x=1&y=2', 'https://cdn.example.com/b.png'],
  );
  const model = { ratios: ['1:1', '16:9', '21:9', '9:16'] as import('../media/catalog').Ratio[], defaults: { ratio: '1:1' as import('../media/catalog').Ratio } };
  assert.equal(examples.nearestRatio(model, 1920, 800), '21:9');
  assert.equal(examples.nearestRatio(model, 1080, 1920), '9:16');
  assert.equal(examples.nearestRatio(model), '1:1');
  assert.deepEqual(examples.changesFrom({ size: 'Medium', angle: 'Eye level' }, { size: 'Medium', angle: 'Low angle', movement: 'Pan' }), [
    { field: 'angle', from: 'Eye level', to: 'Low angle' },
    { field: 'movement', to: 'Pan' },
  ]);
  assert.deepEqual(examples.parseDetected('<think>hm</think> Sure: {"people": ["man by the door", "man by the door", 3], "objects": ["lamp"]}'), { people: ['man by the door'], objects: ['lamp'] });
  assert.deepEqual(examples.parseDetected('no json'), { people: [], objects: [] });
});
