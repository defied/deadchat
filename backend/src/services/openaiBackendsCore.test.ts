import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchModel, parseOpenAiBackends, routeToOpenAiBackend } from './openaiBackendsCore';

test('parseOpenAiBackends: ids, default /v1, bad entries skipped', () => {
  assert.deepEqual(parseOpenAiBackends('lmstudio=http://192.168.0.106:1234, other=https://x.example/api/v1/ ,bad=ftp://y, =nourl'), [
    { id: 'lmstudio', baseUrl: 'http://192.168.0.106:1234/v1' },
    { id: 'other', baseUrl: 'https://x.example/api/v1' },
  ]);
  assert.deepEqual(parseOpenAiBackends(''), []);
  assert.deepEqual(parseOpenAiBackends(undefined), []);
  assert.deepEqual(parseOpenAiBackends('http://h:1234/v1'), [{ id: 'openai-1', baseUrl: 'http://h:1234/v1' }]);
});

test('matchModel: exact, case, namespace, quantization suffix', () => {
  const served = ['Mindcraft-CE/Andy-4.2-GGUF', 'qwen3-14b@q4_k_m', 'andy-4.2'];
  assert.equal(matchModel('andy-4.2', served), 'andy-4.2');
  assert.equal(matchModel('ANDY-4.2', ['andy-4.2']), 'andy-4.2');
  assert.equal(matchModel('andy-4.2-gguf', ['mindcraft-ce/andy-4.2-gguf']), 'mindcraft-ce/andy-4.2-gguf');
  assert.equal(matchModel('andy-4.2', ['mindcraft-ce/andy-4.2-gguf']), 'mindcraft-ce/andy-4.2-gguf');
  assert.equal(matchModel('qwen3-14b', served), 'qwen3-14b@q4_k_m');
  assert.equal(matchModel('andy-4', served), null);
  assert.equal(matchModel(null, served), null);
  assert.equal(matchModel('andy-4.2', null), null);
});

test('routeToOpenAiBackend: first available backend serving the model', () => {
  const c = [
    { id: 'down', available: false, models: ['andy-4.2'] },
    { id: 'lmstudio', available: true, models: ['andy-4.2'] },
  ];
  assert.deepEqual(routeToOpenAiBackend(c, 'andy-4.2'), { id: 'lmstudio', model: 'andy-4.2' });
  assert.equal(routeToOpenAiBackend(c, 'qwen3:14b'), null);
  assert.equal(routeToOpenAiBackend([], 'andy-4.2'), null);
});
