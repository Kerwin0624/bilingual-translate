import type { BrowserContext } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { ARTICLE_HTML } from './article.ts';

async function openArticle(context: BrowserContext) {
  await context.route('https://example.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: ARTICLE_HTML }),
  );
  const page = await context.newPage();
  await page.goto('https://example.com/article');
  await page.waitForSelector('#bt-widget-host', { state: 'attached' });
  return page;
}

const ball = '#bt-widget-host .ball';
const done = '.bt-trans[data-bt-state="done"]';

test('点击悬浮窗翻译整页：原文保留、译文带框、代码与 translate=no 不翻', async ({ context, mock }) => {
  const page = await openArticle(context);
  const before = await page.evaluate(() => document.body.innerHTML);
  await page.locator(ball).click();
  await expect(page.locator(done).first()).toBeVisible();
  await expect(page.locator('.bt-trans[data-bt-state="pending"]')).toHaveCount(0);
  await expect(page.locator('h1 + .bt-trans')).toContainText('【译】NVIDIA Announces');
  await expect(page.locator('pre + .bt-trans')).toHaveCount(0);
  await expect(page.locator('p[translate="no"] + .bt-trans')).toHaveCount(0);
  const after = await page.evaluate(() => document.body.innerHTML);
  expect(after).toContain('NVIDIA today announced');
  expect(after).not.toBe(before);
  expect(mock.requests).toBeGreaterThan(0);
});

test('再点一次恢复原文，页面与翻译前完全一致', async ({ context }) => {
  const page = await openArticle(context);
  const before = await page.evaluate(() => document.body.innerHTML);
  await page.locator(ball).click();
  await expect(page.locator(done).first()).toBeVisible();
  await expect(page.locator('.bt-trans[data-bt-state="pending"]')).toHaveCount(0);
  await page.locator(ball).click();
  await expect(page.locator('.bt-trans')).toHaveCount(0);
  expect(await page.evaluate(() => document.body.innerHTML)).toBe(before);
});

test('再次翻译命中缓存，不再请求接口', async ({ context, mock }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator(done).first()).toBeVisible();
  await expect(page.locator('.bt-trans[data-bt-state="pending"]')).toHaveCount(0);
  const first = mock.requests;
  await page.locator(ball).click();
  await expect(page.locator('.bt-trans')).toHaveCount(0);
  await page.locator(ball).click();
  await expect(page.locator(done).first()).toBeVisible();
  expect(mock.requests).toBe(first);
});

test('翻译状态下新增内容会被翻译', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('.bt-trans[data-bt-state="pending"]')).toHaveCount(0);
  await page.evaluate(() => {
    const p = document.createElement('p');
    p.textContent = 'A brand new paragraph';
    document.body.appendChild(p);
  });
  await expect(page.locator('.bt-trans', { hasText: '【译】A brand new paragraph' })).toHaveCount(1);
});

test('切换仅译文模式后原文隐藏，切回双语后恢复', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator(done).first()).toBeVisible();
  await page.locator('#bt-widget-host .seg button[data-mode="translation-only"]').click();
  await expect(page.locator('html')).toHaveClass(/bt-translation-only/);
  await expect(page.locator('h1')).toBeHidden();
  await page.locator('#bt-widget-host .seg button[data-mode="bilingual"]').click();
  await expect(page.locator('h1')).toBeVisible();
});

test('Key 无效时给出明确提示', async ({ context, mock }) => {
  mock.setMode('unauthorized');
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('.bt-trans[data-bt-state="error"]').first()).toContainText('API Key 无效');
});

test('截图：浅色与深色整页、悬浮窗展开态', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator(done).first()).toBeVisible();
  await expect(page.locator('.bt-trans[data-bt-state="pending"]')).toHaveCount(0);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.screenshot({ path: 'shots/light.png', fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: 'shots/dark.png', fullPage: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.locator(ball).click();
  await expect(page.locator('.bt-trans')).toHaveCount(0);
  await page.evaluate(() => {
    document.body.style.background = 'rgb(17, 17, 17)';
    document.body.style.color = 'rgb(238, 238, 238)';
  });
  await page.locator(ball).click();
  await expect(page.locator(done).first()).toBeVisible();
  await expect(page.locator('.bt-trans[data-bt-state="pending"]')).toHaveCount(0);
  await page.screenshot({ path: 'shots/dark-page.png', fullPage: true });
  await page.locator(ball).hover();
  await page.waitForTimeout(400);
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.screenshot({ path: 'shots/widget.png', clip: { x: size.width - 300, y: size.height - 300, width: 300, height: 300 } });
});
