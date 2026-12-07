import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateCost, getUsage, recordUsage } from '../src/background/usage.ts';
import { installFakeChrome } from './fake-chrome.ts';

const nov = new Date('2026-11-30T00:00:00Z');
const dec = new Date('2026-12-01T00:00:00Z');

test('按模型分桶累计，并按各自价目计价', async () => {
  installFakeChrome();
  await recordUsage(1_000_000, 1_000_000, 'MiniMax-M3.1-Flash', nov);
  await recordUsage(1_000_000, 1_000_000, 'MiniMax-M4', nov);
  const u = await getUsage(nov);
  assert.equal(u.requests, 2);
  assert.equal(u.promptTokens, 2_000_000);
  assert.equal(u.byModel['MiniMax-M4']!.requests, 1);
  assert.equal(u.byModel['MiniMax-M3.1-Flash']!.completionTokens, 1_000_000);
  // M3.1：1×1 + 1×4；M4：1×5 + 1×20
  assert.ok(Math.abs(u.estimatedCost - (1 + 4 + 5 + 20)) < 1e-9);
  assert.deepEqual(u.unpricedModels, []);
  assert.equal(u.priced, true);
});

test('没有价目的模型列入未计价，不计入费用', async () => {
  installFakeChrome();
  await recordUsage(1_000_000, 1_000_000, 'gpt-5.5', nov);
  const u = await getUsage(nov);
  assert.equal(u.estimatedCost, 0);
  assert.deepEqual(u.unpricedModels, ['gpt-5.5']);
  assert.equal(u.requests, 1);
});

test('跨月自动清零', async () => {
  installFakeChrome();
  await recordUsage(100, 100, 'MiniMax-M4', nov);
  const u = await getUsage(dec);
  assert.equal(u.requests, 0);
  assert.deepEqual(u.byModel, {});
});

test('旧记录没有分桶：保留总量，费用不计价', async () => {
  installFakeChrome();
  await chrome.storage.local.set({ usage: { month: '2026-11', requests: 3, promptTokens: 100, completionTokens: 200 } });
  const u = await getUsage(nov);
  assert.equal(u.requests, 3);
  assert.equal(u.promptTokens, 100);
  assert.equal(u.priced, false);
  assert.equal(u.estimatedCost, 0);
});

test('没有任何记录：视为已计价、费用为 0', async () => {
  installFakeChrome();
  const u = await getUsage(nov);
  assert.equal(u.requests, 0);
  assert.equal(u.priced, true);
  assert.equal(u.estimatedCost, 0);
  assert.deepEqual(u.unpricedModels, []);
});

test('estimateCost：未知模型为 0', () => {
  assert.equal(estimateCost('Unknown', 1_000_000, 1_000_000), 0);
  assert.ok(Math.abs(estimateCost('MiniMax-M4', 1_000_000, 1_000_000) - 25) < 1e-9);
});
