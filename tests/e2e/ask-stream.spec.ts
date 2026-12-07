import fs from 'node:fs';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { ARTICLE_HTML } from './article.ts';

fs.mkdirSync('shots', { recursive: true });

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

async function openAsk(page: Page): Promise<void> {
  await selectInOriginal(page, 1);
  await page.locator('#bt-select-host button', { hasText: '追问' }).click();
  await expect(page.locator('#bt-drawer-host .panel.open')).toBeVisible();
}

test('追问：思考块出现，正文逐字到达，完成后有来源与后续问题', async ({ context }) => {
  const page = await openArticle(context);
  await openAsk(page);
  await page.locator('#bt-drawer-host textarea').fill('测试问题');
  await page.locator('#bt-drawer-host textarea').press('Enter');
  await expect(page.locator('#bt-drawer-host .think-body')).toContainText('先想一下');
  await expect(page.locator('#bt-drawer-host .msg.a')).toContainText('这是测试回答');
  await expect(page.locator('#bt-drawer-host .msg.a')).not.toContainText('FOLLOWUPS');
  await expect(page.locator('#bt-drawer-host .sources a')).toHaveCount(1);
  await expect(page.locator('#bt-drawer-host .ghost')).toContainText('后续问题一？');
  await expect(page.locator('#bt-drawer-host .status')).toHaveCount(0);
  await page.screenshot({ path: 'shots/ask-stream.png' });
});

test('追问：生成中点停止，保留已输出内容', async ({ context, mock }) => {
  mock.setStreamMode('slow');
  const page = await openArticle(context);
  await openAsk(page);
  await page.locator('#bt-drawer-host textarea').fill('测试问题');
  await page.locator('#bt-drawer-host textarea').press('Enter');
  await expect(page.locator('#bt-drawer-host .send')).toHaveText('停止');
  await expect(page.locator('#bt-drawer-host .think-body')).toContainText('先想一下');
  await page.locator('#bt-drawer-host .send').click();
  await expect(page.locator('#bt-drawer-host .stopped')).toContainText('已停止');
  await expect(page.locator('#bt-drawer-host .send')).toHaveText('发送');
  mock.setStreamMode('fast');
});

test('多轮追问：第二轮请求带上第一轮的问答', async ({ context, mock }) => {
  const page = await openArticle(context);
  await openAsk(page);
  await page.locator('#bt-drawer-host textarea').fill('第一问');
  await page.locator('#bt-drawer-host textarea').press('Enter');
  await expect(page.locator('#bt-drawer-host .msg.a')).toContainText('这是测试回答');
  await page.locator('#bt-drawer-host textarea').fill('第二问');
  await page.locator('#bt-drawer-host textarea').press('Enter');
  await expect(page.locator('#bt-drawer-host .msg.a')).toHaveCount(2);
  // 等这一轮答完（按钮从「停止」回到「发送」）再取最后一次请求体：联网核对时最后一条才是回答请求
  await expect(page.locator('#bt-drawer-host .send')).toHaveText('发送');
  const last = mock.askBodies[mock.askBodies.length - 1] ?? '';
  expect(last).toContain('第一问');
  expect(last).toContain('这是测试回答');
  expect(last).toContain('第二问');
});

test('追问：思考块可折叠', async ({ context }) => {
  const page = await openArticle(context);
  await openAsk(page);
  await page.locator('#bt-drawer-host textarea').fill('测试问题');
  await page.locator('#bt-drawer-host textarea').press('Enter');
  // 正文开始后已自动收起；点一下展开，再点一下收起
  await expect(page.locator('#bt-drawer-host .think-body')).toBeHidden();
  await page.locator('#bt-drawer-host .think-head').click();
  await expect(page.locator('#bt-drawer-host .think-body')).toBeVisible();
  await page.locator('#bt-drawer-host .think-head').click();
  await expect(page.locator('#bt-drawer-host .think-body')).toBeHidden();
  await expect(page.locator('#bt-drawer-host .think-head')).toContainText('已收起');
});
