import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePullName } from './modelNames';

test('plain Ollama names pass through', () => {
  assert.equal(normalizePullName('llama3'), 'llama3');
  assert.equal(normalizePullName('  qwen3:8b '), 'qwen3:8b');
  assert.equal(normalizePullName('library/gemma3:27b'), 'library/gemma3:27b');
});

test('hf.co names keep their quant tag', () => {
  assert.equal(
    normalizePullName('hf.co/davidondrej/Qwen4-35B-A3B-Cloudroom-GGUF:BF16'),
    'hf.co/davidondrej/Qwen4-35B-A3B-Cloudroom-GGUF:BF16',
  );
});

test('pasted links become hf.co names', () => {
  assert.equal(
    normalizePullName('https://hf.co/davidondrej/Qwen4-35B-A3B-Cloudroom-GGUF:BF16'),
    'hf.co/davidondrej/Qwen4-35B-A3B-Cloudroom-GGUF:BF16',
  );
  assert.equal(normalizePullName('http://huggingface.co/user/repo-GGUF'), 'hf.co/user/repo-GGUF');
  assert.equal(normalizePullName('https://huggingface.co/user/repo-GGUF/tree/main'), 'hf.co/user/repo-GGUF');
  assert.equal(normalizePullName('www.huggingface.co/user/repo:Q4_K_M'), 'hf.co/user/repo:Q4_K_M');
});

test('empty or non-string input gives an empty name', () => {
  assert.equal(normalizePullName(''), '');
  assert.equal(normalizePullName('   '), '');
  assert.equal(normalizePullName(undefined), '');
  assert.equal(normalizePullName(42), '');
});
