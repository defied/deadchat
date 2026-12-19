// Run: npm test (node --test with type stripping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromClip, pasteElements, removeRange, toClip } from './clipboard.ts';
import type { ScriptElement } from '../../api/screenplays';

const scene: ScriptElement[] = [
  { id: 'a', type: 'scene', text: 'INT. KITCHEN - NIGHT' },
  { id: 'b', type: 'action', text: 'Jane opens the fridge.' },
  { id: 'c', type: 'character', text: 'JANE' },
  { id: 'd', type: 'parenthetical', text: '(quietly)' },
  { id: 'e', type: 'dialogue', text: 'Empty again.' },
];
const shape = (els: ScriptElement[]) => els.map((e) => [e.type, e.text]);

test('a copy comes back as the same elements, with new ids', () => {
  const clip = toClip(scene);
  const back = fromClip(clip.html, clip.plain)!;
  assert.deepEqual(shape(back), shape(scene));
  assert.ok(back.every((e, i) => e.id !== scene[i].id));
});

test('plain text from the copy is Fountain that reads back the same', () => {
  const clip = toClip(scene);
  assert.match(clip.plain, /^INT\. KITCHEN - NIGHT\n\nJane opens the fridge\.\n\nJANE\n\(quietly\)\nEmpty again\.$/);
  assert.deepEqual(shape(fromClip('', clip.plain)!), shape(scene));
});

test('the HTML survives being escaped by the browser', () => {
  const clip = toClip([{ id: 'x', type: 'dialogue', text: 'She said "go" & left <now>' }]);
  const mangled = clip.html.replace(/%22/g, '&quot;');
  assert.deepEqual(shape(fromClip(mangled, '')!), [['dialogue', 'She said "go" & left <now>']]);
});

test('one paragraph of plain text is left for the line to type in', () => {
  assert.equal(fromClip('', 'just some words'), null);
  assert.equal(fromClip('<b>hi</b>', 'two\nlines'), null);
});

test('pasting lines into the middle of a line splits it around them', () => {
  const els: ScriptElement[] = [{ id: 'x', type: 'action', text: 'Before. After.' }];
  const r = pasteElements(els, 0, 8, 8, scene.slice(2).map((e) => ({ ...e, id: `n${e.id}` })));
  assert.deepEqual(shape(r.elements), [['action', 'Before.'], ['character', 'JANE'], ['parenthetical', '(quietly)'], ['dialogue', 'Empty again.'], ['action', 'After.']]);
  assert.equal(r.elements[0].id, 'x');
  assert.deepEqual(r.focus, { id: 'ne', pos: 'Empty again.'.length });
});

test('pasting into an empty line replaces it and keeps its id', () => {
  const els: ScriptElement[] = [{ id: 'x', type: 'action', text: '' }];
  const r = pasteElements(els, 0, 0, 0, [{ id: 'n', type: 'scene', text: 'EXT. ROOF - DAY' }]);
  assert.deepEqual(r.elements, [{ id: 'x', type: 'scene', text: 'EXT. ROOF - DAY' }]);
});

test('one element into a line with words goes in as text', () => {
  const els: ScriptElement[] = [{ id: 'x', type: 'character', text: 'JA' }];
  const r = pasteElements(els, 0, 2, 2, [{ id: 'n', type: 'action', text: 'ne' }]);
  assert.deepEqual(r.elements, [{ id: 'x', type: 'character', text: 'JANE' }]);
  assert.deepEqual(r.focus, { id: 'x', pos: 4 });
});

test('removing lines moves their shot to the line before', () => {
  const d = { elements: scene, shots: [{ id: 's', anchorId: 'c' }] };
  const r = removeRange(d, 2, 3);
  assert.deepEqual(r.doc.elements.map((e) => e.id), ['a', 'b', 'e']);
  assert.deepEqual(r.doc.shots, [{ id: 's', anchorId: 'b' }]);
  assert.equal(r.focusId, 'b');
});

test('removing every line leaves one empty line', () => {
  const r = removeRange({ elements: scene, shots: [] }, 0, scene.length - 1);
  assert.equal(r.doc.elements.length, 1);
  assert.equal(r.doc.elements[0].text, '');
});
