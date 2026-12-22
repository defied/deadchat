// Script breakdown: suggestions tied to real script words, unchanged scenes
// skipped, and answered suggestions never made again. Temp SQLite file.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deadchat-breakdown-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.MEDIA_DIR = path.join(tmp, 'media');
fs.mkdirSync(process.env.MEDIA_DIR, { recursive: true });

/* eslint-disable @typescript-eslint/no-require-imports */
const { runMigrations } = require('../../db/migrate') as typeof import('../../db/migrate');
const store = require('./store') as typeof import('./store');
const breakdown = require('./breakdown') as typeof import('./breakdown');
const { cleanDoc } = require('../../routes/screenplays') as typeof import('../../routes/screenplays');
/* eslint-enable @typescript-eslint/no-require-imports */

import type { ScreenplayDoc } from './types';

before(() => runMigrations());

const doc = (): ScreenplayDoc => ({
  elements: [
    { id: 'z', type: 'action', text: 'FADE IN on nothing.' },
    { id: 'a', type: 'scene', text: 'INT. BAR - NIGHT' },
    { id: 'a1', type: 'action', text: 'A rowdy crowd parts. Maya swings a bottle at the biker.' },
    { id: 'b', type: 'scene', text: 'EXT. ROAD - DAY' },
    { id: 'b1', type: 'action', text: 'A red pickup skids through rain.' },
  ],
  shots: [],
  characters: [{ id: 'c1', name: 'Maya' }],
  props: [{ id: 'p1', name: 'Bottle' }],
  settings: {},
});

const until = async (fn: () => boolean) => {
  for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 10));
};
const state = (id: number) => breakdown.breakdownState(store.getScreenplay(id)!);
const idle = (id: number) => until(() => ['done', 'failed'].includes(state(id).run?.status ?? ''));

test('keeps only items whose words are in the script, minus cast, known props and what the scene already has', () => {
  const d = doc();
  d.production = { tags: [{ id: 't', scene: 'b', cat: 'vehicles', name: 'Red pickup' }] };
  const scenes = breakdown.scenesOf(d);
  assert.deepEqual(scenes.map((s) => [s.id, s.lines.map((l) => l.ref)]), [['a', ['L2', 'L3']], ['b', ['L4', 'L5']]]);
  const byRef = new Map(scenes.flatMap((s) => s.lines.map((l) => [l.ref, l] as const)));
  const sceneOf = new Map(scenes.flatMap((s) => s.lines.map((l) => [l.el.id, s.id] as const)));
  const found = breakdown.toSuggestions(
    [
      { line: 'L3', quote: 'rowdy crowd', category: 'extras', name: 'bar crowd' },
      { line: '3', quote: 'crowd', category: 'extras', name: 'The bar crowd' }, // the same again
      { line: 'L3', quote: 'a dancing bear', category: 'animals', name: 'Bear' }, // not in the script
      { line: 'L3', quote: 'Maya', category: 'extras', name: 'Maya' }, // cast
      { line: 'L3', quote: 'bottle', category: 'props', name: 'bottle' }, // already a prop
      { line: 'L3', quote: 'swings', category: 'cast', name: 'Biker' }, // cast isn't suggested
      { line: 'L5', quote: 'red pickup', category: 'vehicles', name: 'red pickup' }, // already tagged
      { line: 'L5', quote: 'rain', category: 'effects', name: 'Rain' }, // dismissed before
      { line: 'L1', quote: 'nothing', category: 'props', name: 'Nothing' }, // before the first scene
      { line: 'L5', quote: 'skids', category: 'stunts', name: 'Skid' },
      'junk',
    ],
    byRef,
    sceneOf,
    d,
    [{ scene_id: 'b', cat: 'effects', name: 'rain' }],
  );
  assert.deepEqual(found, [
    { sceneId: 'a', cat: 'extras', name: 'Bar crowd', quote: 'rowdy crowd' },
    { sceneId: 'b', cat: 'stunts', name: 'Skid', quote: 'skids' },
  ]);
});

test('a run reads every scene once, then only changed ones; answers stick', async () => {
  const sp = store.createScreenplay(1, 'Break', doc());
  const asked: string[] = [];
  breakdown.breakdownDeps.llmJson = (async (_s: string, user: string) => {
    asked.push(user);
    return {
      items: [
        { line: 'L3', quote: 'crowd', category: 'extras', name: 'Crowd' },
        { line: 'L3', quote: 'swings a bottle', category: 'stunts', name: 'Bar fight' },
        { line: 'L5', quote: 'rain', category: 'effects', name: 'Rain' },
      ],
      summaries: [{ line: 'L2', summary: 'Maya starts a fight.' }],
    };
  }) as unknown as typeof breakdown.breakdownDeps.llmJson;

  breakdown.startBreakdown(sp);
  await idle(sp.id);
  let s = state(sp.id);
  assert.equal(s.run?.progress, 'Read 2 scenes: 3 suggestions');
  assert.deepEqual(s.scenes, [{ sceneId: 'a', summary: 'Maya starts a fight.', stale: false }, { sceneId: 'b', summary: '', stale: false }]);
  assert.match(asked[0], /do not list these\):\nMaya/);
  breakdown.answerSuggestions(sp.id, [s.suggestions[0].id], true);
  breakdown.answerSuggestions(sp.id, [s.suggestions[1].id], false);
  assert.deepEqual(state(sp.id).suggestions.map((x) => x.name), ['Rain']);

  // Nothing changed: the model isn't asked.
  breakdown.startBreakdown(store.getScreenplay(sp.id)!);
  await idle(sp.id);
  assert.equal(asked.length, 1);
  assert.match(state(sp.id).run!.progress, /Nothing has changed/);

  // One scene rewritten: only it is read, and answered suggestions don't come back.
  const d = doc();
  d.elements[2].text += ' Glass flies.';
  store.saveScreenplay(sp.id, store.getScreenplay(sp.id)!.version, { doc: d });
  assert.deepEqual(state(sp.id).scenes.map((x) => x.stale), [true, false]);
  breakdown.startBreakdown(store.getScreenplay(sp.id)!);
  await idle(sp.id);
  assert.equal(asked.length, 2);
  assert.ok(asked[1].includes('Glass flies') && !asked[1].includes('pickup'));
  s = state(sp.id);
  assert.deepEqual(s.suggestions.map((x) => x.name), ['Rain']);

  // A cut scene takes its suggestions off the list.
  store.saveScreenplay(sp.id, store.getScreenplay(sp.id)!.version, { doc: { ...d, elements: d.elements.slice(0, 3) } });
  assert.deepEqual(state(sp.id).suggestions, []);
});

test('a failed run says why; a script with no scenes is refused', async () => {
  const sp = store.createScreenplay(1, 'Fail', doc());
  breakdown.breakdownDeps.llmJson = (async () => {
    throw new Error('model not found');
  }) as unknown as typeof breakdown.breakdownDeps.llmJson;
  breakdown.startBreakdown(sp);
  await idle(sp.id);
  assert.deepEqual([state(sp.id).run?.status, state(sp.id).run?.error], ['failed', 'model not found']);
  const empty = store.createScreenplay(1, 'Empty');
  assert.throws(() => breakdown.startBreakdown(empty), /scene heading/);
});

test('saving keeps locked numbers and the schedule, and drops what is malformed', () => {
  const d = cleanDoc({
    elements: [{ id: 'a', type: 'scene', text: 'INT. A - DAY', no: '12A' }, { id: 'b', type: 'action', text: 'x', no: '9' }, { id: 'c', type: 'scene', text: 'INT. B - DAY', no: '<b>' }],
    production: {
      start: '2027-02-30x',
      daysOff: [0, 0, 9],
      maxEighths: 32,
      scenes: [{ id: 'a', synopsis: 'S', eighths: 3, minutes: -4 }],
      tags: [{ id: 't1', scene: 'a', cat: 'props', name: ' Lamp ' }, { id: 't2', scene: 'a', cat: 'nope', name: 'x' }, { id: 't1', scene: 'a', cat: 'props', name: 'twice' }],
      days: [{ id: 'd1', date: '2027-03-01' }, { id: 'bad id' }],
      strips: [{ id: 'a', day: 'd1' }, { id: 'c' }],
      away: [{ id: 'w', who: 'MAYA', from: '2027-03-01', to: 'soon' }],
    },
  });
  assert.deepEqual(d.elements.map((e) => e.no), ['12A', undefined, undefined]);
  const p = JSON.parse(JSON.stringify(d.production));
  assert.deepEqual(p, {
    scenes: [{ id: 'a', synopsis: 'S', eighths: 3, minutes: 1 }],
    tags: [{ id: 't1', scene: 'a', cat: 'props', name: 'Lamp' }],
    days: [{ id: 'd1', date: '2027-03-01' }],
    strips: [{ id: 'a', day: 'd1' }],
    away: [{ id: 'w', who: 'MAYA', from: '2027-03-01', to: '' }],
    daysOff: [0],
    maxEighths: 32,
  });
  assert.equal(cleanDoc({ elements: [] }).production, undefined);
});
