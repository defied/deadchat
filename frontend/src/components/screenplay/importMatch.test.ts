import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planImport } from './importMatch.ts';
import { lockScenes, parseFountain, sceneNumbers, toFountain } from './format.ts';
import type { ScriptElement, Shot } from '../../api/screenplays';

const FIRST = `INT. KITCHEN - NIGHT

Jane opens the fridge and finds nothing but a jar of olives.

JANE
Empty again.

EXT. STREET - DAY

Bob walks his dog past the bakery.

BOB
Come on, boy.

INT. KITCHEN - DAY

Jane reads a letter at the table and starts to cry.
`;
const parse = (s: string) => parseFountain(s).elements;
const find = (els: ScriptElement[], t: string) => els.find((e) => e.text.includes(t))!;
const shot = (id: string, anchorId: string): Shot => ({ id, anchorId, excerpt: 'x' });

test('importing the same draft again keeps every line and shot', () => {
  const old = parse(FIRST);
  const shots = old.map((e, i) => shot(`s${i}`, e.id));
  const p = planImport(old, shots, parse(FIRST));
  assert.deepEqual(p.elements, old);
  assert.deepEqual(p.shots, shots);
  assert.deepEqual([p.same, p.changed, p.added, p.removed, p.lostShots], [3, 0, 0, 0, 0]);
});

test('a new draft: reworded lines, a new scene, a moved scene and a cut one', () => {
  const old = parse(FIRST);
  const next = parse(`EXT. STREET - DAY

Bob walks his old dog past the bakery.

BOB
Come on, boy.

INT. GARAGE - NIGHT

A car engine ticks as it cools.

INT. KITCHEN - NIGHT

Jane opens the fridge and finds nothing but a jar of olives.

JANE
Not again.
`);
  const shots = [
    shot('fridge', find(old, 'fridge').id),
    shot('dog', find(old, 'dog').id),
    shot('said', find(old, 'Empty again').id),
    shot('letter', find(old, 'letter').id),
  ];
  const p = planImport(old, shots, next);
  assert.equal(find(p.elements, 'old dog').id, find(old, 'dog').id, 'a reworded line is the same line');
  assert.equal(find(p.elements, 'KITCHEN - NIGHT').id, find(old, 'KITCHEN - NIGHT').id, 'a moved scene is the same scene');
  assert.equal(new Set(p.elements.map((e) => e.id)).size, p.elements.length);
  assert.deepEqual([p.same, p.changed, p.added, p.removed, p.lostShots], [0, 2, 1, 1, 1]);
  assert.deepEqual(p.shots.map((s) => s.id), ['fridge', 'dog', 'said']);
  // The line it was on was rewritten: the shot stays with the scene.
  assert.ok(p.elements.some((e) => e.id === p.shots[2].anchorId));
});

test('two scenes with the same heading are told apart by what happens in them', () => {
  const a = 'INT. BAR - NIGHT\n\nTwo gangsters count money under a lamp.\n\n';
  const b = 'INT. BAR - NIGHT\n\nMaria sings on the small stage while rain falls.\n\n';
  const old = parse(a + b);
  const p = planImport(old, [], parse(b + a));
  const at = (els: ScriptElement[], t: string) => els[els.findIndex((e) => e.text.includes(t)) - 1].id;
  assert.equal(at(p.elements, 'Maria'), at(old, 'Maria'));
  assert.equal(at(p.elements, 'gangsters'), at(old, 'gangsters'));
});

const heads = (...nos: Array<string | undefined>): ScriptElement[] => nos.map((no, i) => ({ id: `s${i}`, type: 'scene', text: `INT. ROOM ${i} - DAY`, ...(no ? { no } : {}) }));
const nums = (els: ScriptElement[]) => [...sceneNumbers(els).values()];

test('scene numbers count from 1 until they are locked, then new scenes fit around them', () => {
  assert.deepEqual(nums(heads(undefined, undefined, undefined)), ['1', '2', '3']);
  assert.deepEqual(nums(lockScenes(heads(undefined, undefined), true)), ['1', '2']);
  assert.deepEqual(nums(heads('1', undefined, undefined, '2')), ['1', '1A', '1B', '2']);
  assert.deepEqual(nums(heads(undefined, '1', '3')), ['A1', '1', '3']);
  assert.deepEqual(nums(heads('12', undefined, '12A', undefined, '13', undefined)), ['12', 'A12A', '12A', '12B', '13', '13A']);
  assert.deepEqual(nums(lockScenes(heads('4', '7'), false)), ['1', '2']);
});

test('locked numbers travel through Fountain, and stay put when a draft without numbers is imported', () => {
  const locked = lockScenes(parse(FIRST), true);
  const text = toFountain({ elements: locked, shots: [], characters: [], settings: {} }, 'T');
  assert.match(text, /EXT\. STREET - DAY #2#/);
  assert.deepEqual(nums(parseFountain(text).elements), ['1', '2', '3']);
  // Scene 1 is cut: 2 and 3 keep their numbers.
  const p = planImport(locked, [], parse(FIRST.slice(FIRST.indexOf('EXT. STREET'))));
  assert.deepEqual(nums(p.elements), ['2', '3']);
  // Numbers on only some scenes are ignored.
  assert.deepEqual(nums(parse('INT. A - DAY #5#\n\nOne.\n\nINT. B - DAY\n\nTwo.\n')), ['1', '2']);
});
