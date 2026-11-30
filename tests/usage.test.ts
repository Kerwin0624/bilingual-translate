import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateCost, getUsage, recordUsage } from '../src/background/usage.ts';
import { installFakeChrome } from './fake-chrome.ts';

const nov = new Date('2026-11-30T00:00:00Z');
const dec = new Date('2026-12-01T00:00:00Z');

test('按月累计并按价目表估算费用', async () => {
  installFakeChrome();
  await recordUsage(1_000_000, 1_000_000, nov);
  await recordUsage(500_000, 0, nov);
  const u = await getUsage('MiniMax-M3.1-Flash', nov);
  assert.equal(u.requests, 2);
  assert.equal(u.promptTokens, 1_500_000);
  assert.equal(u.completionTokens, 1_000_000);
  assert.ok(Math.abs(u.estimatedCost - (1.5 * 1.0 + 1.0 * 4.0)) < 1e-9);
});

test('跨月自动清零', async () => {
  installFakeChrome();
  await recordUsage(100, 100, nov);
  const u = await getUsage('MiniMax-M3.1-Flash', dec);
  assert.equal(u.requests, 0);
  assert.equal(u.promptTokens, 0);
});

test('未知模型费用为 0', () => {
  assert.equal(estimateCost('Unknown', 1_000_000, 1_000_000), 0);
});
