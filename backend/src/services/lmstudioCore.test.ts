import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePins, nativeRoot, findModel, planLoad, evictionOrder, sameHost, type LmModel } from './lmstudioCore';

const andy = (ctx?: number): LmModel => ({
  key: 'andy-4.2',
  type: 'llm',
  max_context_length: 262144,
  loaded_instances: ctx ? [{ id: 'andy-4.2', config: { context_length: ctx } }] : [],
});
const embed: LmModel = { key: 'text-embedding-nomic-embed-text-v1.5', type: 'embedding' };

test('parsePins', () => {
  assert.deepEqual(parsePins('andy-4.2=16384, other ,bad=x'), [
    { model: 'andy-4.2', context: 16384 },
    { model: 'other', context: null },
    { model: 'bad', context: null },
  ]);
  assert.deepEqual(parsePins(undefined), []);
});

test('nativeRoot strips /v1', () => {
  assert.equal(nativeRoot('http://192.168.0.106:1234/v1/'), 'http://192.168.0.106:1234');
});

test('findModel matches key, namespace and prefix, skips embeddings', () => {
  assert.equal(findModel([embed, andy()], 'andy-4.2')?.key, 'andy-4.2');
  assert.equal(findModel([andy()], 'mindcraft-ce/andy-4.2')?.key, 'andy-4.2');
  assert.equal(findModel([andy()], 'andy')?.key, 'andy-4.2');
  assert.equal(findModel([embed], 'text-embedding'), null);
});

test('planLoad: ok when loaded at the context or more', () => {
  assert.deepEqual(planLoad([andy(16384)], 'andy-4.2', 16384), { action: 'ok', key: 'andy-4.2', context: 16384 });
  assert.equal(planLoad([andy(32768)], 'andy-4.2', 16384).action, 'ok');
});

test('planLoad: reload when the window is smaller, load when not loaded', () => {
  assert.deepEqual(planLoad([andy(4096)], 'andy-4.2', 16384), { action: 'load', key: 'andy-4.2', unload: ['andy-4.2'] });
  assert.deepEqual(planLoad([andy()], 'andy-4.2', 16384), { action: 'load', key: 'andy-4.2', unload: [] });
  assert.deepEqual(planLoad([embed], 'andy-4.2', 16384), { action: 'missing' });
});

test('planLoad caps the context at the model maximum', () => {
  const m: LmModel = { key: 'small', max_context_length: 8192, loaded_instances: [{ id: 'small', config: { context_length: 8192 } }] };
  assert.equal(planLoad([m], 'small', 32768).action, 'ok');
});

test('evictionOrder: largest first, keeps pinned models', () => {
  const loaded = [
    { name: 'qwen2.5-coder:7b', size_vram: 6.1e9 },
    { name: 'sweaterdog/andy-4:latest', size_vram: 9.2e9 },
    { name: 'qwen3:14b', size_vram: 11e9 },
  ];
  assert.deepEqual(evictionOrder(loaded, ['qwen3:14b']), ['sweaterdog/andy-4:latest', 'qwen2.5-coder:7b']);
  assert.deepEqual(evictionOrder(loaded, ['sweaterdog/andy-4', 'qwen3:14b']), ['qwen2.5-coder:7b']);
});

test('sameHost', () => {
  assert.equal(sameHost('http://192.168.0.106:11434', 'http://192.168.0.106:1234/v1'), true);
  assert.equal(sameHost('http://192.168.0.29:11434', 'http://192.168.0.106:1234/v1'), false);
});
