import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { ARTICLE_HTML } from './article.ts';

async function openArticle(context: BrowserContext): Promise<Page> {
  await context.route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: ARTICLE_HTML }));
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('https://example.com/article');
  await page.waitForSelector('#bt-widget-host', { state: 'attached' });
  return page;
}

async function selectInOriginal(page: Page, index: number): Promise<void> {
  await page.locator('p').nth(index).scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await page.evaluate((i) => {
    const p = document.querySelectorAll('p')[i]!;
    const range = document.createRange();
    range.selectNodeContents(p);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, index);
}

test('改设置后不刷新页面：抽屉标签与深读卡片都跟随真实设置', async ({ context, sw }) => {
  const page = await openArticle(context);

  // 页面已经加载完，内容脚本手里的设置缓存是旧值；这里在存储里改成 M4
  await sw.evaluate(async () => {
    const got = await chrome.storage.local.get('settings');
    const cur = (got.settings ?? {}) as Record<string, unknown>;
    const features = (cur.features ?? {}) as Record<string, unknown>;
    await chrome.storage.local.set({
      settings: {
        ...cur,
        features: {
          ...features,
          ask: { model: 'MiniMax-M4', reasoningEffort: 'high', web: true },
          deep: { model: 'MiniMax-M4', reasoningEffort: 'max', web: true },
        },
      },
    });
  });

  await selectInOriginal(page, 1);
  await page.locator('#bt-select-host button', { hasText: '追问' }).click();
  await expect(page.locator('#bt-drawer-host .panel.open')).toBeVisible();
  await expect(page.locator('#bt-drawer-host .tag')).toContainText('MiniMax-M4');
  await expect(page.locator('#bt-drawer-host .tag')).toContainText('high');

  // 回答后标签来自后台实际使用的模型
  await page.locator('#bt-drawer-host textarea').fill('测试问题');
  await page.locator('#bt-drawer-host textarea').press('Enter');
  await expect(page.locator('#bt-drawer-host .msg.a')).toContainText('这是测试回答');
  await expect(page.locator('#bt-drawer-host .tag')).toContainText('MiniMax-M4');

  // 深读卡片标出实际使用的模型（深读入口在译文块上，先翻译页面）
  await page.locator('#bt-drawer-host .close').click();
  await page.locator('#bt-widget-host .ball').click();
  await expect(page.locator('h1 + .bt-trans .bt-content')).toContainText('NVIDIA 宣布');
  await page.locator('h1 + .bt-trans .bt-deep-chip').click();
  await expect(page.locator('.bt-deep-card[data-bt-state="done"]')).toBeVisible();
  await expect(page.locator('.bt-deep-meta')).toContainText('MiniMax-M4');
});
