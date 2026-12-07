import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeProfile, getPublicSettings, getSettings, saveSettings } from '../src/background/settings.ts';
import { installFakeChrome } from './fake-chrome.ts';

test('默认值：一套 MiniMax 配置、M4、并发 8', async () => {
  installFakeChrome();
  const s = await getSettings();
  assert.equal(s.profiles.length, 1);
  const p = activeProfile(s);
  assert.equal(p.protocol, 'anthropic');
  assert.equal(p.baseUrl, 'https://api.minimaxi.com/anthropic');
  assert.equal(p.model, 'MiniMax-M4');
  assert.equal(p.reasoningEffort, 'medium');
  assert.equal(s.concurrency, 8);
  assert.equal(s.displayMode, 'bilingual');
  assert.deepEqual(s.features.translate, { model: 'MiniMax-M4', reasoningEffort: 'low', web: false });
  assert.deepEqual(s.features.ask, { model: 'MiniMax-M4', reasoningEffort: 'high', web: true });
  assert.deepEqual(s.features.deep, { model: 'MiniMax-M4', reasoningEffort: 'high', web: true });
});

test('公开设置不含 Key，只带当前配置的摘要', async () => {
  installFakeChrome();
  await saveSettings({ profiles: [{ id: 'p1', label: 'x', protocol: 'openai', baseUrl: 'https://example.com/v1', apiKey: 'secret', model: 'm', reasoningEffort: 'medium' }], activeProfileId: 'p1' });
  const pub = await getPublicSettings();
  assert.equal('profiles' in pub, false);
  assert.equal(JSON.stringify(pub).includes('secret'), false);
  assert.equal(pub.hasApiKey, true);
  assert.deepEqual(pub.activeProfile, { label: 'x', protocol: 'openai', model: 'm' });
});

test('旧版单 Key 设置迁移成一套配置', async () => {
  const storage = installFakeChrome();
  await storage.set({
    settings: { apiKey: 'old-key', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', reasoningEffort: 'high' },
  });
  const s = await getSettings();
  const p = activeProfile(s);
  assert.equal(p.apiKey, 'old-key');
  assert.equal(p.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(p.model, 'deepseek-chat');
  assert.equal(p.reasoningEffort, 'high');
});

test('多套配置：保存后按 id 切换当前配置', async () => {
  installFakeChrome();
  await saveSettings({
    profiles: [
      { id: 'a', label: 'A', protocol: 'openai', baseUrl: 'https://a/v1', apiKey: 'ka', model: 'ma', reasoningEffort: 'medium' },
      { id: 'b', label: 'B', protocol: 'anthropic', baseUrl: 'https://b', apiKey: 'kb', model: 'mb', reasoningEffort: 'medium' },
    ],
    activeProfileId: 'b',
  });
  const s = await getSettings();
  assert.equal(activeProfile(s).label, 'B');
  assert.equal(activeProfile(s).protocol, 'anthropic');
});

test('activeProfileId 指向不存在的配置时回落到第一套', async () => {
  installFakeChrome();
  await saveSettings({ activeProfileId: 'missing' });
  const s = await getSettings();
  assert.equal(activeProfile(s).id, s.profiles[0]!.id);
});

test('保存值等于旧默认：升级为新默认，联网开关保留', async () => {
  const storage = installFakeChrome();
  await storage.set({
    settings: {
      profiles: [{ id: 'p1', label: 'x', protocol: 'anthropic', baseUrl: 'https://api.minimaxi.com/anthropic', apiKey: 'k', model: 'MiniMax-M3.1-Flash', reasoningEffort: 'medium' }],
      activeProfileId: 'p1',
      features: {
        translate: { model: 'MiniMax-M3.1-Flash', reasoningEffort: 'medium', web: false },
        ask: { model: 'MiniMax-M3.1-Flash', reasoningEffort: 'medium', web: false },
        deep: { model: 'MiniMax-M3.1-Flash', reasoningEffort: 'max', web: true },
      },
    },
  });
  const s = await getSettings();
  assert.deepEqual(s.features.translate, { model: 'MiniMax-M4', reasoningEffort: 'low', web: false });
  assert.deepEqual(s.features.ask, { model: 'MiniMax-M4', reasoningEffort: 'high', web: false });
  assert.deepEqual(s.features.deep, { model: 'MiniMax-M4', reasoningEffort: 'high', web: true });
});

test('手动改过的配置不升级', async () => {
  const storage = installFakeChrome();
  await storage.set({
    settings: {
      profiles: [{ id: 'p1', label: 'x', protocol: 'anthropic', baseUrl: 'https://api.minimaxi.com/anthropic', apiKey: 'k', model: 'MiniMax-M3', reasoningEffort: 'max' }],
      activeProfileId: 'p1',
      features: {
        translate: { model: 'MiniMax-M3.1-Flash', reasoningEffort: 'high', web: false },
        ask: { model: 'MiniMax-M3', reasoningEffort: 'max', web: true },
        deep: { model: 'MiniMax-M3.1-Flash', reasoningEffort: 'max', web: true },
      },
    },
  });
  const s = await getSettings();
  assert.deepEqual(s.features.translate, { model: 'MiniMax-M3.1-Flash', reasoningEffort: 'high', web: false });
  assert.deepEqual(s.features.ask, { model: 'MiniMax-M3', reasoningEffort: 'max', web: true });
  assert.deepEqual(s.features.deep, { model: 'MiniMax-M4', reasoningEffort: 'high', web: true });
});
