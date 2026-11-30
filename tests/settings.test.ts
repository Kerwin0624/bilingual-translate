import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getPublicSettings, getSettings, saveSettings } from '../src/background/settings.ts';
import { installFakeChrome } from './fake-chrome.ts';

test('默认值：M3.1-Flash + max 思考 + 国内基址', async () => {
  installFakeChrome();
  const s = await getSettings();
  assert.equal(s.model, 'MiniMax-M3.1-Flash');
  assert.equal(s.reasoningEffort, 'medium');
  assert.equal(s.baseUrl, 'https://api.minimaxi.com/v1');
  assert.equal(s.displayMode, 'bilingual');
  assert.equal(s.concurrency, 8);
  assert.deepEqual(s.alwaysTranslateHosts, []);
});

test('公开设置不含 Key 与基址', async () => {
  installFakeChrome();
  await saveSettings({ apiKey: 'secret', baseUrl: 'https://example.com/v1' });
  const pub = await getPublicSettings();
  assert.equal('apiKey' in pub, false);
  assert.equal('baseUrl' in pub, false);
  assert.equal(pub.hasApiKey, true);
});

test('保存是合并，未给的字段保持默认', async () => {
  installFakeChrome();
  await saveSettings({ model: 'MiniMax-M3' });
  await saveSettings({ apiKey: 'k' });
  const s = await getSettings();
  assert.equal(s.model, 'MiniMax-M3');
  assert.equal(s.apiKey, 'k');
  assert.equal(s.reasoningEffort, 'medium');
  assert.equal(s.hasApiKey, true);
});
