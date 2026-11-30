import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex } from '../src/shared/hash.ts';

test('sha256Hex：64 位十六进制、稳定、对输入敏感', async () => {
  const a = await sha256Hex('hello');
  assert.equal(a.length, 64);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(a, await sha256Hex('hello'));
  assert.notEqual(a, await sha256Hex('hello '));
});
