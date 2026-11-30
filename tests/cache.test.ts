import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TranslationCache } from '../src/background/cache.ts';
import { installFakeChrome } from './fake-chrome.ts';

test('写入后命中，未写入的不命中', async () => {
  const cache = new TranslationCache(installFakeChrome());
  await cache.setMany(new Map([['h1', '译文一']]));
  const hit = await cache.getMany(['h1', 'h2']);
  assert.equal(hit.get('h1'), '译文一');
  assert.equal(hit.has('h2'), false);
});

test('重复写入覆盖且不重复计数', async () => {
  const cache = new TranslationCache(installFakeChrome());
  await cache.setMany(new Map([['h1', 'a']]));
  await cache.setMany(new Map([['h1', 'b'], ['h2', 'c']]));
  assert.equal(await cache.size(), 2);
  assert.equal((await cache.getMany(['h1'])).get('h1'), 'b');
});

test('超上限淘汰最旧的 20%', async () => {
  let t = 0;
  const cache = new TranslationCache(installFakeChrome(), 5, () => ++t);
  for (let i = 0; i < 6; i++) await cache.setMany(new Map([[`h${i}`, `t${i}`]]));
  const hit = await cache.getMany(['h0', 'h1', 'h2', 'h5']);
  assert.equal(hit.has('h0'), false);
  assert.equal(hit.has('h1'), false);
  assert.equal(hit.get('h2'), 't2');
  assert.equal(hit.get('h5'), 't5');
});

test('clear 只清缓存键，不动设置与用量', async () => {
  const storage = installFakeChrome();
  await storage.set({ settings: { apiKey: 'k' }, usage: { requests: 1 } });
  const cache = new TranslationCache(storage);
  await cache.setMany(new Map([['h1', 'a']]));
  await cache.clear();
  assert.equal(await cache.size(), 0);
  assert.equal(storage.data.has('settings'), true);
  assert.equal(storage.data.has('usage'), true);
});

test('空输入不碰存储', async () => {
  const cache = new TranslationCache(installFakeChrome());
  assert.equal((await cache.getMany([])).size, 0);
  await cache.setMany(new Map());
  assert.equal(await cache.size(), 0);
});
