import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { ARTICLE_HTML } from './article.ts';

const ball = '#bt-widget-host .ball';
const pending = '.bt-trans[data-bt-state="pending"]';

async function openArticle(context: BrowserContext): Promise<Page> {
  await context.route('https://example.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: ARTICLE_HTML }),
  );
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('https://example.com/article');
  await page.waitForSelector('#bt-widget-host', { state: 'attached' });
  return page;
}

async function scrollThrough(page: Page): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await page.evaluate((y) => window.scrollTo(0, y), i * 500);
    await page.waitForTimeout(200);
  }
  await expect(page.locator(pending)).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
}

test('点击悬浮窗：先翻译视口内容，下半部分滚动后再翻', async ({ context, mock }) => {
  const page = await openArticle(context);
  await page.evaluate(() => {
    const table = document.querySelector('table')!;
    for (let i = 0; i < 20; i++) {
      const p = document.createElement('p');
      p.textContent = `Filler paragraph number ${i} with enough words to occupy vertical space.`;
      table.before(p);
    }
  });
  const before = await page.evaluate(() => document.body.innerHTML);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans')).toContainText('NVIDIA 宣布扩大国家安全与出口管制合规项目');
  await expect(page.locator(pending)).toHaveCount(0);
  await expect(page.locator('td > .bt-trans')).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(page.locator('td > .bt-trans[data-bt-state="done"]')).toHaveCount(2);
  await expect(page.locator(pending)).toHaveCount(0);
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
  await expect(page.locator('h1 + .bt-trans')).toContainText('NVIDIA 宣布');
  await expect(page.locator(pending)).toHaveCount(0);
  await page.locator(ball).click();
  await expect(page.locator('.bt-trans')).toHaveCount(0);
  expect(await page.evaluate(() => document.body.innerHTML)).toBe(before);
});

test('再次翻译命中缓存，不再请求接口', async ({ context, mock }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans')).toContainText('NVIDIA 宣布');
  await expect(page.locator(pending)).toHaveCount(0);
  const first = mock.requests;
  await page.locator(ball).click();
  await expect(page.locator('.bt-trans')).toHaveCount(0);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans')).toContainText('NVIDIA 宣布');
  await expect(page.locator(pending)).toHaveCount(0);
  expect(mock.requests).toBe(first);
});

test('翻译状态下滚动到新增内容会被翻译', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans')).toContainText('NVIDIA 宣布');
  await page.evaluate(() => {
    const p = document.createElement('p');
    p.textContent = 'A brand new paragraph';
    document.body.appendChild(p);
    p.scrollIntoView();
  });
  await expect(page.locator('.bt-trans', { hasText: '一个全新的段落' })).toHaveCount(1);
});

test('已翻译的段落文本被改写后会重翻', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans')).toContainText('NVIDIA 宣布');
  await expect(page.locator(pending)).toHaveCount(0);
  await page.evaluate(() => {
    document.querySelector('h1')!.firstChild!.nodeValue = 'Updated headline text';
  });
  await expect(page.locator('h1 + .bt-trans')).toContainText('这是一段测试用的中文译文。');
});

test('切换仅译文模式后原文隐藏，切回双语后恢复', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans')).toContainText('NVIDIA 宣布');
  await page.locator('#bt-widget-host .seg button[data-mode="translation-only"]').click();
  await expect(page.locator('html')).toHaveClass(/bt-translation-only/);
  await expect(page.locator('h1')).toBeHidden();
  await page.locator('#bt-widget-host .seg button[data-mode="bilingual"]').click();
  await expect(page.locator('h1')).toBeVisible();
});

test('深读：点译文块上的「深读」出现结构化卡片', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans .bt-content')).toContainText('NVIDIA 宣布');
  await page.locator('h1 + .bt-trans .bt-deep-chip').click();
  await expect(page.locator('.bt-deep-card[data-bt-state="done"]')).toContainText('这是一段测试结论');
  await expect(page.locator('.bt-deep-card')).toContainText('测试启示');
});

test('追问：选中文字 → 工具条 → 抽屉里 Tab 接受预填并得到带来源的回答', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans .bt-content')).toContainText('NVIDIA 宣布');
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
  await page.locator('#bt-drawer-host textarea').press('Tab');
  await page.locator('#bt-drawer-host .send').click();
  await expect(page.locator('#bt-drawer-host .msg.a')).toContainText('这是测试回答');
  await expect(page.locator('#bt-drawer-host .sources a')).toHaveCount(1);
});

test('Key 无效时给出明确提示', async ({ context, mock }) => {
  mock.setMode('unauthorized');
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('.bt-trans[data-bt-state="error"]').first()).toContainText('API Key 无效');
});

test('鼠标从圆钮经过间隙移到卡片后仍能点开', async ({ context }) => {
  const page = await openArticle(context);
  const ballBox = await page.locator(ball).boundingBox();
  const segBox = await page.locator('#bt-widget-host .seg button[data-mode="translation-only"]').boundingBox();
  expect(ballBox).not.toBeNull();
  expect(segBox).not.toBeNull();
  await page.mouse.move(ballBox!.x + ballBox!.width / 2, ballBox!.y + ballBox!.height / 2);
  await page.mouse.move(segBox!.x + segBox!.width / 2, segBox!.y + segBox!.height / 2, { steps: 12 });
  await page.locator('#bt-widget-host .seg button[data-mode="translation-only"]').click();
  await expect(page.locator('html')).toHaveClass(/bt-translation-only/);
});

test('出错后修好再点一次可以重新翻译', async ({ context, mock }) => {
  mock.setMode('unauthorized');
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('.bt-trans[data-bt-state="error"]').first()).toContainText('API Key 无效');
  mock.setMode('ok');
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans')).toContainText('NVIDIA 宣布');
});

test('隐藏的面板变可见后会被翻译', async ({ context }) => {
  const page = await openArticle(context);
  await page.evaluate(() => {
    const panel = document.createElement('div');
    panel.id = 'panel';
    panel.style.display = 'none';
    panel.innerHTML = '<p>Panel paragraph text</p>';
    document.body.appendChild(panel);
  });
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans')).toContainText('NVIDIA 宣布');
  await page.evaluate(() => {
    const panel = document.getElementById('panel')!;
    panel.style.display = 'block';
    panel.scrollIntoView();
  });
  await expect(page.locator('#panel .bt-trans')).toContainText('这是一段测试用的中文译文。');
});

test('截图：浅色与深色整页、悬浮窗展开态', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await scrollThrough(page);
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
  await scrollThrough(page);
  await page.screenshot({ path: 'shots/dark-page.png', fullPage: true });
  await page.locator(ball).hover();
  await page.waitForTimeout(400);
  const size = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.screenshot({ path: 'shots/widget.png', clip: { x: size.width - 300, y: size.height - 300, width: 300, height: 300 } });
});
