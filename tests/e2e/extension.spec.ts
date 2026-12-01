import type { BrowserContext, Page } from '@playwright/test';
import fs from 'node:fs';
import { expect, test } from './fixtures.ts';
import { ARTICLE_HTML } from './article.ts';

// 截图只是测试产物，不进仓库；目录不随仓库走，先建好
fs.mkdirSync('shots', { recursive: true });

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

test('点击悬浮窗：先翻当前视口，其余在后台按顺序翻完（无需滚动）', async ({ context, mock }) => {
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
  // 视口下方的表格不在第一波请求里
  expect(mock.batches.length).toBeGreaterThan(0);
  expect(mock.batches[0]!.join(' ')).not.toContain('Worldwide');
  // 不滚动也会把整页翻完
  await expect(page.locator('td > .bt-trans[data-bt-state="done"]')).toHaveCount(2);
  await expect(page.locator(pending)).toHaveCount(0);
  await expect(page.locator('pre + .bt-trans')).toHaveCount(0);
  await expect(page.locator('p[translate="no"] + .bt-trans')).toHaveCount(0);
  const after = await page.evaluate(() => document.body.innerHTML);
  expect(after).toContain('NVIDIA today announced');
  expect(after).not.toBe(before);
  expect(mock.requests).toBeGreaterThan(0);
});

test('悬浮钮默认右侧居中；拖动后贴到最近的边缘并记住位置', async ({ context, sw }) => {
  const page = await openArticle(context);
  const wrap = page.locator('#bt-widget-host .w');
  await expect(wrap).toHaveAttribute('data-pos', 'right-middle');
  const size = page.viewportSize()!;
  const box = (await page.locator(ball).boundingBox())!;
  expect(Math.abs(box.y + box.height / 2 - size.height / 2)).toBeLessThan(4);

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(200, 120, { steps: 8 });
  await page.mouse.up();
  await expect(wrap).toHaveAttribute('data-pos', 'custom');
  await expect
    .poll(async () =>
      sw.evaluate(async () => {
        const got = await chrome.storage.local.get('settings');
        return (got.settings as { widgetCustom?: unknown } | undefined)?.widgetCustom ?? null;
      }),
    )
    .toEqual({ side: 'left', top: 100 });
  // 拖动结束时松手触发的 click 不应该开始翻译
  await expect(page.locator('.bt-trans')).toHaveCount(0);

  await page.reload();
  await page.waitForSelector('#bt-widget-host', { state: 'attached' });
  await expect(page.locator('#bt-widget-host .w')).toHaveAttribute('data-pos', 'custom');
  const box2 = (await page.locator(ball).boundingBox())!;
  expect(box2.x).toBeLessThan(40);
});

test('辅助区域从简：导航与表格行内贴旁边、无框、无深读按钮', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  const nav = page.locator('nav + .bt-trans');
  await expect(nav).toHaveClass(/bt-aux/);
  await expect(nav).toContainText('首页 / 新闻中心');
  await expect(nav.locator('.bt-deep-chip')).toHaveCount(0);
  await expect(page.locator('td > .bt-trans.bt-aux')).toHaveCount(2);
  await expect(page.locator('td > .bt-trans .bt-deep-chip')).toHaveCount(0);
  await expect(page.locator('h1 + .bt-trans .bt-deep-chip')).toHaveCount(1);
  const style = await nav.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { display: cs.display, border: cs.borderTopWidth, fontSize: parseFloat(cs.fontSize) };
  });
  const hostSize = await page.locator('nav').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(style.display).toBe('inline');
  expect(style.border).toBe('0px');
  expect(style.fontSize).toBeLessThan(hostSize);
});

async function selectInTranslation(page: Page): Promise<void> {
  await page.locator('h1 + .bt-trans').scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const content = document.querySelector('h1 + .bt-trans .bt-content')!;
    const range = document.createRange();
    range.selectNodeContents(content);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    content.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
}

test('划译文触发追问：上下文带上对应原文', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans .bt-content')).toContainText('NVIDIA 宣布');
  await selectInTranslation(page);
  await page.locator('#bt-select-host button', { hasText: '追问' }).click();
  await expect(page.locator('#bt-drawer-host .panel.open')).toBeVisible();
  await expect(page.locator('#bt-drawer-host .quote')).toContainText('选中的译文：NVIDIA 宣布');
  await expect(page.locator('#bt-drawer-host .quote')).toContainText('对应原文：NVIDIA Announces Expanded');
});

test('划译文触发深读：等同点该块的「深读」', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans .bt-content')).toContainText('NVIDIA 宣布');
  await selectInTranslation(page);
  await page.locator('#bt-select-host button', { hasText: '深读' }).click();
  await expect(page.locator('.bt-deep-card[data-bt-state="done"]')).toContainText('这是一段测试结论');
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

test('追问：选中文字 → 工具条 → 抽屉里 Tab 接受预填并得到带来源的回答', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans .bt-content')).toContainText('NVIDIA 宣布');
  await selectInOriginal(page, 1);
  await page.locator('#bt-select-host button', { hasText: '追问' }).click();
  await expect(page.locator('#bt-drawer-host .panel.open')).toBeVisible();
  await expect(page.locator('#bt-drawer-host .ghost')).toContainText('建议问题一？');
  await page.locator('#bt-drawer-host textarea').press('Tab');
  await expect(page.locator('#bt-drawer-host textarea')).toHaveValue('建议问题一？');
  await page.locator('#bt-drawer-host .send').click();
  await expect(page.locator('#bt-drawer-host .msg.a')).toContainText('这是测试回答');
  await expect(page.locator('#bt-drawer-host .msg.a')).not.toContainText('FOLLOWUPS');
  await expect(page.locator('#bt-drawer-host .sources a')).toHaveCount(1);
  // 回答后预填换成模型给出的后续问题
  await expect(page.locator('#bt-drawer-host .ghost')).toContainText('后续问题一？');
});

test('追问：Enter 发送、Shift+Enter 换行，键位提示可见', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans .bt-content')).toContainText('NVIDIA 宣布');
  await selectInOriginal(page, 1);
  await page.locator('#bt-select-host button', { hasText: '追问' }).click();
  await expect(page.locator('#bt-drawer-host .hint')).toContainText('发送');
  await expect(page.locator('#bt-drawer-host .hint')).toContainText('换行');
  await expect(page.locator('#bt-drawer-host .hint')).toContainText('接受预填');
  const box = page.locator('#bt-drawer-host textarea');
  await box.fill('第一行');
  await box.press('Shift+Enter');
  await box.pressSequentially('第二行');
  await expect(box).toHaveValue('第一行\n第二行');
  await expect(page.locator('#bt-drawer-host .msg.q')).toHaveCount(0);
  await box.press('Enter');
  await expect(page.locator('#bt-drawer-host .msg.q')).toContainText('第一行');
  await expect(page.locator('#bt-drawer-host .msg.a')).toContainText('这是测试回答');
});

test('追问：预填建议由模型按选区生成，换一条可轮换', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans .bt-content')).toContainText('NVIDIA 宣布');
  await selectInOriginal(page, 1);
  await page.locator('#bt-select-host button', { hasText: '追问' }).click();
  await expect(page.locator('#bt-drawer-host .ghost')).toContainText('建议问题一？');
  await page.locator('#bt-drawer-host .swap').click();
  await expect(page.locator('#bt-drawer-host .ghost')).toContainText('建议问题二？');
  await page.locator('#bt-drawer-host textarea').press('Tab');
  await expect(page.locator('#bt-drawer-host textarea')).toHaveValue('建议问题二？');
});

test('追问记录：换选区自动新开一条，可回看；关闭页面即消失', async ({ context }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans .bt-content')).toContainText('NVIDIA 宣布');

  await selectInOriginal(page, 1);
  await page.locator('#bt-select-host button', { hasText: '追问' }).click();
  await expect(page.locator('#bt-drawer-host .ghost')).toContainText('建议问题一？');
  await page.locator('#bt-drawer-host textarea').press('Tab');
  await page.locator('#bt-drawer-host textarea').press('Enter');
  await expect(page.locator('#bt-drawer-host .msg.a')).toContainText('这是测试回答');
  await expect(page.locator('#bt-drawer-host .side .item')).toHaveCount(1);

  // 换一段原文再问：自动新开一条记录
  await selectInOriginal(page, 2);
  await page.locator('#bt-select-host button', { hasText: '追问' }).click();
  await expect(page.locator('#bt-drawer-host .side .item')).toHaveCount(2);
  await expect(page.locator('#bt-drawer-host .side .item.on')).toHaveCount(1);
  await expect(page.locator('#bt-drawer-host .msg.q')).toHaveCount(0);

  // 点回第一条：完整对话还在
  await page.locator('#bt-drawer-host .side .item').nth(1).click();
  await expect(page.locator('#bt-drawer-host .msg.q')).toContainText('建议问题一？');
  await expect(page.locator('#bt-drawer-host .msg.a')).toContainText('这是测试回答');
  await page.screenshot({ path: 'shots/drawer.png' });

  // 关闭抽屉后悬浮钮回来；刷新页面记录清空
  await page.locator('#bt-drawer-host .close').click();
  await expect(page.locator('#bt-drawer-host .panel.open')).toHaveCount(0);
  await page.reload();
  await page.waitForSelector('#bt-widget-host', { state: 'attached' });
  await selectInOriginal(page, 1);
  await page.locator('#bt-select-host button', { hasText: '追问' }).click();
  await expect(page.locator('#bt-drawer-host .side .item')).toHaveCount(1);
});

test('深读：可收起（回收动画），再点开直接显示已缓存内容', async ({ context, mock }) => {
  const page = await openArticle(context);
  await page.locator(ball).click();
  await expect(page.locator('h1 + .bt-trans .bt-content')).toContainText('NVIDIA 宣布');
  await page.locator('h1 + .bt-trans .bt-deep-chip').click();
  await expect(page.locator('.bt-deep-card[data-bt-state="done"]')).toContainText('这是一段测试结论');
  await expect(page.locator('.bt-deep-wrap')).toHaveClass(/open/);
  await expect(page.locator('h1 + .bt-trans .bt-deep-chip')).toHaveText('收起');

  await page.screenshot({ path: 'shots/deep-open.png' });

  const before = mock.requests;
  await page.locator('.bt-deep-close').click();
  await expect(page.locator('.bt-deep-wrap')).not.toHaveClass(/open/);
  await expect(page.locator('h1 + .bt-trans .bt-deep-chip')).toHaveText('深读');
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'shots/deep-collapsed.png' });

  await page.locator('h1 + .bt-trans .bt-deep-chip').click();
  await expect(page.locator('.bt-deep-card[data-bt-state="done"]')).toContainText('这是一段测试结论');
  await expect(page.locator('.bt-deep-meta')).toContainText('已缓存');
  expect(mock.requests).toBe(before);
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
  await page.screenshot({ path: 'shots/widget.png', clip: { x: size.width - 300, y: Math.max(0, size.height / 2 - 150), width: 300, height: 300 } });
});
