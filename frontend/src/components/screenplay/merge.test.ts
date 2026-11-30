// Run: npm test (node --test with type stripping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge, mergeText, moveCaret } from './merge.ts';

test('text: edits in different places both land; same place keeps mine', () => {
  assert.equal(mergeText('The cat sat.', 'The black cat sat.', 'The cat sat down.'), 'The black cat sat down.');
  assert.equal(mergeText('abc', 'aXc', 'aYc'), 'aXc');
  assert.equal(mergeText('abc', 'abc', 'abcd'), 'abcd');
  assert.equal(mergeText('hello world', 'hello there world', 'hello world!'), 'hello there world!');
});

test('lists by id: adds, removes, edits and order from both sides', () => {
  const base = { elements: [{ id: 'a', text: 'one' }, { id: 'b', text: 'two' }, { id: 'c', text: 'three' }] };
  const mine = { elements: [{ id: 'a', text: 'one!' }, { id: 'x', text: 'new mine' }, { id: 'b', text: 'two' }, { id: 'c', text: 'three' }] };
  const theirs = { elements: [{ id: 'a', text: 'one' }, { id: 'b', text: 'two' }, { id: 'y', text: 'new theirs' }, { id: 'c', text: 'THREE' }] };
  assert.deepEqual(merge(base, mine, theirs).elements, [
    { id: 'a', text: 'one!' }, { id: 'x', text: 'new mine' }, { id: 'b', text: 'two' }, { id: 'y', text: 'new theirs' }, { id: 'c', text: 'THREE' },
  ]);
  // I delete b while they edit a.
  const m2 = { elements: [{ id: 'a', text: 'one' }, { id: 'c', text: 'three' }] };
  const t2 = { elements: [{ id: 'a', text: 'uno' }, { id: 'b', text: 'two' }, { id: 'c', text: 'three' }] };
  assert.deepEqual(merge(base, m2, t2).elements.map((e) => e.text), ['uno', 'three']);
  // I move c to the top; they edit b.
  const m3 = { elements: [{ id: 'c', text: 'three' }, { id: 'a', text: 'one' }, { id: 'b', text: 'two' }] };
  const t3 = { elements: [{ id: 'a', text: 'one' }, { id: 'b', text: 'TWO' }, { id: 'c', text: 'three' }] };
  assert.deepEqual(merge(base, m3, t3).elements.map((e) => e.text), ['three', 'one', 'TWO']);
});

test('objects merge by field; characters from both sides survive', () => {
  const base = { characters: [] as Array<{ id: string; name: string }>, settings: { ratio: '21:9', style: 'noir' }, pitch: { vision: 'dark' } };
  const mine = { ...base, characters: [{ id: 'k1', name: 'MAYA' }], pitch: { vision: 'dark and wet' } };
  const theirs = { ...base, characters: [{ id: 'k2', name: 'ELI' }], settings: { ratio: '16:9', style: 'noir' } };
  const out = merge(base, mine, theirs);
  assert.deepEqual(out.characters.map((c) => c.name).sort(), ['ELI', 'MAYA']);
  assert.deepEqual(out.settings, { ratio: '16:9', style: 'noir' });
  assert.equal(out.pitch.vision, 'dark and wet');
});

test('caret follows text changed elsewhere', () => {
  assert.equal(moveCaret('hello world', 'oh hello world', 6), 9);
  assert.equal(moveCaret('hello world', 'hello world!', 5), 5);
});
