// Script review: splitting the script into parts, pinning the model's notes to
// real text, and accepted notes never coming back. The DB is a temp SQLite file.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deadchat-review-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.MEDIA_DIR = path.join(tmp, 'media');
fs.mkdirSync(process.env.MEDIA_DIR, { recursive: true });

/* eslint-disable @typescript-eslint/no-require-imports */
const { runMigrations } = require('../../db/migrate') as typeof import('../../db/migrate');
const store = require('./store') as typeof import('./store');
const review = require('./review') as typeof import('./review');
/* eslint-enable @typescript-eslint/no-require-imports */

import type { ScreenplayDoc } from './types';

before(() => runMigrations());

const doc = (): ScreenplayDoc => ({
  elements: [
    { id: 'a', type: 'scene', text: 'INT. KITCHEN - NIGHT' },
    { id: 'b', type: 'action', text: 'MAYA (30s) cuts her left hand on the knife.' },
    { id: 'c', type: 'scene', text: 'EXT. STREET - DAY' },
    { id: 'd', type: 'action', text: 'Maya waves with her bandaged right hand.' },
    { id: 'e', type: 'character', text: 'MAIA' },
    { id: 'f', type: 'dialogue', text: 'Morning!' },
  ],
  shots: [],
  characters: [{ id: 'c1', name: 'MAYA', age: '34' }],
  settings: {},
});

const until = async (fn: () => boolean) => {
  for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 10));
};

test('lines are numbered by position and skip empty elements', () => {
  const d = doc();
  d.elements.splice(2, 0, { id: 'x', type: 'action', text: '  ' });
  const ls = review.lines(d);
  assert.deepEqual(ls.map((l) => l.ref), ['L1', 'L2', 'L4', 'L5', 'L6', 'L7']);
  assert.deepEqual(ls.map((l) => l.scene), [1, 1, 2, 2, 2, 2]);
});

test('parts break at scene headings, and mid-scene only when a scene is far too long', () => {
  const scenes = Array.from({ length: 6 }, (_, i) => [
    { id: `s${i}`, type: 'scene' as const, text: `INT. ROOM ${i} - DAY` },
    { id: `a${i}`, type: 'action' as const, text: 'Someone does something here.' },
  ]).flat();
  const p = review.parts(review.lines({ ...doc(), elements: scenes }), 150);
  assert.equal(p.length, 3);
  for (const part of p.slice(1)) assert.equal(part[0].el.type, 'scene');
  const long = review.lines({ ...doc(), elements: Array.from({ length: 20 }, (_, i) => ({ id: `l${i}`, type: 'action' as const, text: 'x'.repeat(40) })) });
  assert.ok(review.parts(long, 200).length > 1);
});

test('quotes are found exactly or ignoring case; unknown lines and empty problems are dropped', () => {
  assert.deepEqual(review.findQuote('Maya waves with her bandaged right hand.', 'RIGHT hand'), { start: 29, quote: 'right hand' });
  assert.equal(review.findQuote('abc', 'zzz'), null);
  const byRef = new Map(review.lines(doc()).map((l) => [l.ref, l]));
  const out = review.toDrafts(
    [
      { line: 'L4', quote: 'right hand', kind: 'continuity', severity: 'high', problem: 'She cut her left hand.', related: ['L2', 'L99'] },
      { line: 'L5', quote: 'not there', kind: 'character', problem: 'MAIA vs MAYA' },
      { line: 'L42', quote: 'x', problem: 'no such line' },
      { line: 'L6', quote: 'Morning', problem: '' },
    ],
    byRef,
    [],
  );
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    elementId: 'd', quote: 'right hand', start: 29, related: ['b'], kind: 'continuity', severity: 'high', problem: 'She cut her left hand.', suggestion: '', replacement: null, fixElementId: null, fixQuote: null, fixStart: null,
  });
  // Words it can't find: the note covers the whole line.
  assert.equal(out[1].quote, 'MAIA');
  assert.equal(out[1].severity, 'medium');
});

test('a replacement is kept only for words found in the line, and only when it changes them', () => {
  const byRef = new Map(review.lines(doc()).map((l) => [l.ref, l]));
  const out = review.toDrafts(
    [
      { line: 'L4', quote: 'right hand', kind: 'continuity', problem: 'Left hand was cut.', replacement: 'left hand' },
      { line: 'L5', quote: 'MAIA', kind: 'character', problem: 'Spelling.', replacement: 'MAYA' },
      { line: 'L6', quote: 'not in the line', kind: 'typo', problem: 'x', replacement: 'y' },
      { line: 'L2', quote: 'knife', kind: 'prop', problem: 'Same text.', replacement: 'knife' },
    ],
    byRef,
    [],
  );
  assert.deepEqual(out.map((d) => d.replacement), ['left hand', 'MAYA', null, null]);
});

test('a fix can be in another line; line ids become tokens; long text is cut at a sentence, not mid-word', () => {
  const byRef = new Map(review.lines(doc()).map((l) => [l.ref, l]));
  const [d] = review.toDrafts(
    [
      {
        line: 'L4', quote: 'Maya waves', kind: 'continuity', severity: 'high',
        problem: 'She is outside in daylight, but L3 says night in line L1. ' + 'More words here. '.repeat(120),
        suggestion: 'Change L3.',
        fix: { line: 'L3', find: 'DAY', replace: 'NIGHT' },
      },
    ],
    byRef,
    [],
  );
  assert.equal(d.elementId, 'd');
  assert.deepEqual([d.fixElementId, d.fixQuote, d.fixStart, d.replacement], ['c', 'DAY', 14, 'NIGHT']);
  assert.ok(d.related.includes('c'), 'the fix line is linked');
  assert.match(d.problem, /^She is outside in daylight, but \[\[c\]\] says night in \[\[a\]\]\./);
  assert.ok(d.problem.length <= 1500 && d.problem.endsWith('.'));
  assert.equal(d.suggestion, 'Change [[c]].');
  assert.equal(review.toRefs(d.suggestion, new Map([['c', 'L3']])), 'Change L3.');
  assert.equal(review.toTokens('see L999', byRef), 'see another line');
  // A fix on the note's own words needs no separate target; a fix whose words aren't there is dropped.
  const own = review.toDrafts([{ line: 'L5', quote: 'MAIA', problem: 'Spelling.', fix: { line: 'L5', find: 'MAIA', replace: 'MAYA' } }], byRef, [])[0];
  assert.deepEqual([own.replacement, own.fixElementId], ['MAYA', null]);
  const gone = review.toDrafts([{ line: 'L5', quote: 'MAIA', problem: 'Spelling.', fix: { line: 'L3', find: 'nowhere', replace: 'x' } }], byRef, [])[0];
  assert.equal(gone.replacement, null);
  assert.equal(review.clipText('word '.repeat(10), 12), 'word word…');
});

test('a review pins notes, accepted notes are kept and told to the next review, and never come back', async () => {
  const sp = store.createScreenplay(1, 'Review', doc());
  const prompts: string[] = [];
  let answer: unknown = {
    issues: [
      { line: 'L4', quote: 'right hand', kind: 'continuity', severity: 'high', problem: 'She cut her left hand in scene 1.', suggestion: 'Make it her left hand.', related: ['L2'] },
      { line: 'L5', quote: 'MAIA', kind: 'character', severity: 'low', problem: 'Maya is spelled MAIA here.' },
    ],
    facts: ['Maya cut her left hand'],
  };
  review.reviewDeps.llmJson = (async (_system: string, user: string) => {
    prompts.push(user);
    return answer;
  }) as typeof review.reviewDeps.llmJson;

  review.startReview(sp, 1);
  await until(() => review.latestReview(sp.id)?.status === 'done');
  let st = review.reviewState(sp.id);
  assert.equal(st.review?.status, 'done');
  assert.equal(st.notes.length, 2);
  assert.match(prompts[0], /L4 \[ACTION\] Maya waves/);
  assert.match(prompts[0], /MAYA: age 34/);

  // The writer isn't worried about the spelling.
  const spelling = st.notes.find((n) => n.kind === 'character')!;
  review.setAccepted(sp.id, spelling.id, 1, true);

  // The next review is told, and a repeat of it is dropped even if the model raises it again.
  answer = { issues: [{ line: 'L5', quote: 'MAIA', kind: 'character', problem: 'MAIA should be MAYA.' }] };
  review.startReview(store.getScreenplay(sp.id)!, 1);
  await until(() => review.reviewState(sp.id).review?.id !== st.review?.id && review.latestReview(sp.id)?.status === 'done');
  assert.match(prompts[1], /NOT WORRIED[\s\S]*L5 "MAIA": Maya is spelled MAIA here\./);
  st = review.reviewState(sp.id);
  // The old open note is replaced; the accepted one stays; the repeat is gone.
  assert.deepEqual(st.notes.map((n) => [n.kind, n.status]), [['character', 'accepted']]);

  // Applying a change finishes an open note; an accepted one can't be "applied".
  assert.throws(() => review.markApplied(sp.id, spelling.id), /gone/);
  // Undo puts it back.
  review.setAccepted(sp.id, spelling.id, 1, false);
  assert.equal(review.listNotes(sp.id)[0].status, 'open');
  assert.throws(() => review.setAccepted(sp.id, 9999, 1, true), /gone/);
  review.markApplied(sp.id, spelling.id);
  assert.equal(review.listNotes(sp.id).length, 0);
});

test('a failed model call fails the review with its reason', async () => {
  const sp = store.createScreenplay(1, 'Broken', doc());
  review.reviewDeps.llmJson = (async () => {
    throw new Error('Ollama 500: out of memory');
  }) as typeof review.reviewDeps.llmJson;
  review.startReview(sp, 1);
  await until(() => review.latestReview(sp.id)?.status === 'failed');
  assert.match(review.latestReview(sp.id)!.error ?? '', /out of memory/);
});

test('an empty script cannot be reviewed', () => {
  const sp = store.createScreenplay(1, 'Empty');
  assert.throws(() => review.startReview(sp, 1), /Write some script first/);
});
