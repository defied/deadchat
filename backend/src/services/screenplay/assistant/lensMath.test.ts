import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lensMath, wrongSums } from './lensMath';

const about = (q: string, last?: string) => /About ([\d.]+)/.exec(lensMath(q, last) ?? '')?.[1] ?? null;

test('anamorphic equivalents, both ways', () => {
  assert.equal(about("What's the wide angle equivalent in a 35mm anamorphic 1.6x?"), '21.9');
  assert.equal(about('What is a 2x anamorphic 50mm equivalent to?'), '25');
  assert.equal(about('Which 1.6x anamorphic matches a 25mm spherical?'), '40');
});

test('sensor sizes: the lens belongs to the format named after it', () => {
  assert.equal(about('What is a 35mm on Super 35 equivalent to in full frame?'), '50.6');
  assert.equal(about('What lens on Super 35mm looks like a 50mm on full frame?'), '34.6');
  assert.equal(about('Full frame equivalent of a Micro Four Thirds 25mm?'), '52');
  assert.match(lensMath('What is a 40mm 2x anamorphic on Super 35 equivalent to in full frame?')!, /About 20mm.*about 28\.9mm on full frame/s);
});

test('angle of view needs a sensor', () => {
  assert.equal(about('What is the angle of view of a 50mm on full frame?'), '39.6');
  assert.equal(lensMath('What is the angle of view of a 50mm?'), null);
});

test('follow-ups reuse the last question’s numbers', () => {
  const last = 'What’s the equivalent of a 35mm anamorphic 1.6x?';
  assert.equal(about('This is a math question, not a creative question.', last), '21.9');
  assert.equal(about('and a 50mm?', last), '31.3');
  assert.equal(about('What about 1.33x?', last), '26.3');
  assert.equal(lensMath('How do I light it?', last), null);
});

test('it stays out of anything it can’t be sure of', () => {
  for (const q of ['When should I use a 35mm anamorphic 1.6x?', 'Is 35mm film equivalent to 4K?', 'What is a 35mm anamorphic equivalent to?', 'Does a 35mm 1.6x anamorphic match a 22mm spherical?', 'What is a 35mm full frame equivalent?']) assert.equal(lensMath(q), null, q);
});

test('wrong sums are caught, rounded and right ones pass', () => {
  assert.deepEqual(wrongSums('35 / 1.6 = 24'), ['35 / 1.6 = 21.88, not 24']);
  assert.deepEqual(wrongSums('35mm ÷ 1.6 = 22mm, 1,440 x 2 = 2,880, 24 * 60 = 1440 and $500 + $250 = $750'), []);
  assert.deepEqual(wrongSums('10 + 24 * 60 = 1450'), [], 'longer sums are left alone');
});
