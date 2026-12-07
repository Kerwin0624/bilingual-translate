import fs from 'node:fs';
import { expect, test } from './fixtures.ts';

fs.mkdirSync('shots', { recursive: true });

test('设置页：下拉列出全部已同步模型，M4 档位与已同步面板正确', async ({ context, extId, sw }) => {
  await sw.evaluate(async () => {
    const got = await chrome.storage.local.get('settings');
    const cur = (got.settings ?? {}) as Record<string, unknown>;
    await chrome.storage.local.set({
      settings: {
        ...cur,
        modelList: {
          syncedAt: new Date().toISOString(),
          baseUrl: 'https://api.minimaxi.com/anthropic',
          models: ['MiniMax-M4', 'MiniMax-M3.1-Flash', 'MiniMax-M3'],
        },
        features: {
          translate: { model: 'MiniMax-M3.1-Flash', reasoningEffort: 'medium', web: false },
          ask: { model: 'MiniMax-M4', reasoningEffort: 'high', web: true },
          deep: { model: 'MiniMax-M4', reasoningEffort: 'max', web: true },
        },
      },
    });
  });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1000, height: 1000 });
  await page.goto(`chrome-extension://${extId}/options.html`);
  await expect(page.locator('#modelAsk')).toHaveValue('MiniMax-M4');
  const options = await page.locator('#modelAsk option').allTextContents();
  expect(options).toContain('MiniMax-M4');
  expect(options).toContain('MiniMax-M3.1-Flash');
  expect(options).toContain('自定义…');
  await expect(page.locator('#effortAsk')).toHaveValue('high');
  await expect(page.locator('#syncedList li')).toHaveCount(3);
  await page.locator('#syncedPanel summary').click();
  await page.screenshot({ path: 'shots/options.png', fullPage: true });
});
