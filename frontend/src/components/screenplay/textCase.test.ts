// Run: npm test (node --test with type stripping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeCase, nextCase } from './textCase.ts';
import { locate } from './highlights.ts';

test('upper and lower', () => {
  assert.equal(changeCase('Jane’s café', 'upper'), 'JANE’S CAFÉ');
  assert.equal(changeCase('JANE’S CAFÉ', 'lower'), 'jane’s café');
});

test('title case keeps apostrophes inside words', () => {
  assert.equal(changeCase("DON'T touch jane’s 2nd 'old' coat", 'title'), "Don't Touch Jane’s 2nd 'Old' Coat");
});

test('sentence case', () => {
  assert.equal(changeCase('HE STOPS. "WHO IS IT?" SHE ASKS. I\'M LATE, I THINK.', 'sentence'), 'He stops. "Who is it?" She asks. I\'m late, I think.');
  assert.equal(changeCase('WELL... MAYBE', 'sentence'), 'Well... maybe');
  assert.equal(changeCase('ONE OF THEM, I.E. JANE', 'sentence'), 'One of them, i.e. jane');
});

test('a highlight starting inside a word gets no capital there', () => {
  assert.equal(changeCase('LO THERE', 'title', 'hel'), 'lo There');
  assert.equal(changeCase('LO THERE', 'sentence', 'hel'), 'lo there');
  assert.equal(changeCase('IT', 'title', 'say '), 'It');
});

test('the shortcut goes round and never gets stuck', () => {
  let t = 'Jane runs';
  const seen = [1, 2, 3, 4].map(() => (t = changeCase(t, nextCase(t))));
  assert.deepEqual(seen, ['JANE RUNS', 'jane runs', 'Jane runs', 'JANE RUNS']);
  assert.equal(nextCase('lo', 'hel'), 'upper');
});

test('a comment stays on its words when their case changes', () => {
  assert.equal(locate('Jane OPENS THE DOOR', 'opens the door', 5), 5);
  assert.equal(locate('OPEN open', 'open', 0), 5, 'an exact match still wins');
  assert.equal(locate('Jane runs', 'opens', 5), -1);
});
