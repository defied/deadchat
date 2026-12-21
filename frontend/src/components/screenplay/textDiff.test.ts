// Run: npm test (node --test with type stripping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyReplacement, diffWords, tokens } from './textDiff.ts';
import { locate } from './highlights.ts';

test('tokens keep words whole', () => {
  assert.deepEqual(tokens("Maya's right hand."), ["Maya's", ' ', 'right', ' ', 'hand', '.']);
});

test('a one-word change is one removal and one addition, the rest kept', () => {
  assert.deepEqual(diffWords('Maya waves with her bandaged right hand.', 'Maya waves with her bandaged left hand.'), [
    { op: 'same', text: 'Maya waves with her bandaged ' },
    { op: 'del', text: 'right' },
    { op: 'add', text: 'left' },
    { op: 'same', text: ' hand.' },
  ]);
});

test('both sides rebuild from the parts', () => {
  const before = 'MAIA crosses the street, then stops.';
  const after = 'MAYA crosses the busy street and stops.';
  const parts = diffWords(before, after);
  assert.equal(parts.filter((p) => p.op !== 'add').map((p) => p.text).join(''), before);
  assert.equal(parts.filter((p) => p.op !== 'del').map((p) => p.text).join(''), after);
});

test('the replacement goes where the quote is, nearest where it was', () => {
  assert.equal(applyReplacement('a hand, a hand', 'hand', 9, 'paw', locate), 'a hand, a paw');
  assert.equal(applyReplacement('a hand', 'foot', 0, 'paw', locate), null);
  assert.equal(applyReplacement('MAIA', 'MAIA', 0, 'MAYA', locate), 'MAYA');
});
