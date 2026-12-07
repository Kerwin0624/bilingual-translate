import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
/* 复刻真实页面：figure 的子 div 被高优先级规则接管 */
.w-richtext figure.w-richtext-figure-type-image { display: table; }
.w-richtext figure.w-richtext-align-fullwidth { display: block; text-align: center; width: 100%; }
.w-richtext figure.w-richtext-align-fullwidth > div { padding-bottom: inherit; display: inline-block; font-size: 0; line-height: 0; }
.w-richtext figure.w-richtext-align-fullwidth > figcaption { display: block; }
figcaption { text-align: center; margin-top: .25rem; }
body { font: 16px/1.6 sans-serif; margin: 40px; max-width: 900px; }
</style>
</head>
<body>
<div data-content="main" class="rtf-cms w-richtext">
<p>We tested three models, released between July and November 2026.</p>
<figure class="w-richtext-align-fullwidth w-richtext-figure-type-image"><div><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" /></div><figcaption><em>Figure 1: The lines show each model's progress through the range against tokens.</em></figcaption></figure>
</div>
</body>
</html>`;

async function openPage(context: BrowserContext): Promise<Page> {
  await context.route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: HTML }));
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('https://example.com/article');
  await page.waitForSelector('#bt-widget-host', { state: 'attached' });
  return page;
}

test('页面 CSS 优先级更高时，译文块仍按自己的布局渲染', async ({ context }) => {
  const page = await openPage(context);
  await page.locator('#bt-widget-host .ball').click();
  const block = page.locator('figcaption + .bt-trans');
  await expect(block).toHaveAttribute('data-bt-state', 'done');
  const info = await block.evaluate((el) => {
    const cs = getComputedStyle(el);
    const content = el.querySelector('.bt-content') as HTMLElement;
    const r = el.getBoundingClientRect();
    const cr = content.getBoundingClientRect();
    return {
      display: cs.display,
      fontSize: cs.fontSize,
      lineHeight: cs.lineHeight,
      width: Math.round(r.width),
      contentW: Math.round(cr.width),
      contentH: Math.round(cr.height),
      text: content.textContent ?? '',
    };
  });
  expect(info.display).toBe('block');
  expect(parseFloat(info.fontSize)).toBeGreaterThan(0);
  expect(parseFloat(info.lineHeight)).toBeGreaterThan(0);
  expect(info.width).toBeGreaterThan(200);
  expect(info.contentW).toBeGreaterThan(100);
  expect(info.contentH).toBeGreaterThan(10);
  expect(info.text.trim()).not.toBe('');
});
