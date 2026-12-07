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

async function openAsk(page: Page): Promise<void> {
  await page.locator('p').nth(1).scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const p = document.querySelectorAll('p')[1]!;
    const range = document.createRange();
    range.selectNodeContents(p);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.locator('#bt-select-host button', { hasText: '追问' }).click();
  await expect(page.locator('#bt-drawer-host .panel.open')).toBeVisible();
}

test('追问正文按 Markdown 渲染，不残留符号', async ({ context }) => {
  const page = await openArticle(context);
  await openAsk(page);
  await page.locator('#bt-drawer-host textarea').fill('测试问题');
  await page.locator('#bt-drawer-host textarea').press('Enter');
  await expect(page.locator('#bt-drawer-host .msg.a .md')).toBeVisible();
  await expect(page.locator('#bt-drawer-host .msg.a .md strong')).toHaveText('重点');
  await expect(page.locator('#bt-drawer-host .msg.a .md ul li')).toHaveCount(2);
  await expect(page.locator('#bt-drawer-host .msg.a .md code')).toHaveText('code');
  await expect(page.locator('#bt-drawer-host .msg.a .md table td').first()).toHaveText('a');
  const text = (await page.locator('#bt-drawer-host .msg.a .md').textContent()) ?? '';
  expect(text).not.toContain('**');
  expect(text).not.toContain('| --- |');
  // 回答变长后线程会自动滚到底部；截图前滚回顶部，让收起的思考块也拍进去
  await page.locator('#bt-drawer-host .thread').evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.screenshot({ path: 'shots/ask-markdown.png' });
});

test('思考块：正文开始输出后自动收起', async ({ context }) => {
  const page = await openArticle(context);
  await openAsk(page);
  await page.locator('#bt-drawer-host textarea').fill('测试问题');
  await page.locator('#bt-drawer-host textarea').press('Enter');
  await expect(page.locator('#bt-drawer-host .msg.a .md')).toBeVisible();
  await expect(page.locator('#bt-drawer-host .think-body')).toBeHidden();
  await expect(page.locator('#bt-drawer-host .think-head')).toContainText('已收起');
  await page.locator('#bt-drawer-host .think-head').click();
  await expect(page.locator('#bt-drawer-host .think-body')).toBeVisible();
});

test('思考块：手动操作后不再自动收起', async ({ context, mock }) => {
  mock.setStreamMode('slow');
  const page = await openArticle(context);
  await openAsk(page);
  await page.locator('#bt-drawer-host textarea').fill('测试问题');
  await page.locator('#bt-drawer-host textarea').press('Enter');
  await expect(page.locator('#bt-drawer-host .think-body')).toBeVisible();
  // 思考阶段先手动收起再展开：此后程序不再自动处理
  await page.locator('#bt-drawer-host .think-head').click();
  await expect(page.locator('#bt-drawer-host .think-body')).toBeHidden();
  await page.locator('#bt-drawer-host .think-head').click();
  await expect(page.locator('#bt-drawer-host .think-body')).toBeVisible();
  await expect(page.locator('#bt-drawer-host .msg.a .md')).toBeVisible();
  await expect(page.locator('#bt-drawer-host .think-body')).toBeVisible();
  mock.setStreamMode('fast');
});

test('深读卡片按 Markdown 渲染', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator('#bt-widget-host .ball').click();
  await expect(page.locator('h1 + .bt-trans .bt-content')).toContainText('NVIDIA 宣布');
  await page.locator('h1 + .bt-trans .bt-deep-chip').click();
  await expect(page.locator('.bt-deep-card[data-bt-state="done"]')).toBeVisible();
  await expect(page.locator('.bt-deep-card .md strong')).toHaveText('测试');
  await expect(page.locator('.bt-deep-card .md code')).toHaveText('缩写');
  await expect(page.locator('.bt-deep-card')).toContainText('这是一段测试结论');
});
