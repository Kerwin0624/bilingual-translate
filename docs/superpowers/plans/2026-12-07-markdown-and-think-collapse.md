# Markdown 渲染与思考栏自动收起 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 追问正文与深读卡片按 Markdown 渲染（常用子集 + 表格），思考块在正文开始输出时自动收起。

**Architecture:** 新增纯函数 `src/shared/markdown.ts`（块级 + 行内两遍解析，只创建 DOM 节点，不使用 `innerHTML`）；抽屉与深读卡片把纯文本替换为它的输出；抽屉 `Turn` 增加 `thinkAuto`，`appendText` 首次收到正文时自动收起思考块。

**Tech Stack:** TypeScript、esbuild、`node:test` + jsdom（`tests/helpers.ts` 的 `createDom`）、Playwright + Chromium。

## Global Constraints

- 不引入任何运行时依赖。
- 只用 `textContent` / `createTextNode` 创建文本；链接协议白名单 `http` / `https` / `mailto`，一律 `target="_blank" rel="noopener noreferrer"`。
- 思考块保持纯文本，不渲染 Markdown。
- 段落内换行渲染成 `<br>`。
- 每个 Task 结束必须 `npm run typecheck` 与 `npm test` 全绿并提交。

---

### Task 1: Markdown 渲染器

**Files:**
- Create: `src/shared/markdown.ts`
- Test: `tests/markdown.test.ts`

**Interfaces:**
- Consumes: 无（纯函数，只依赖传入的 `Document`）。
- Produces:
  ```ts
  export function renderMarkdown(doc: Document, text: string): DocumentFragment;
  ```

- [ ] **Step 1: 写失败的测试**

创建 `tests/markdown.test.ts`：

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/shared/markdown.ts';
import { createDom } from './helpers.ts';

function render(text: string): HTMLElement {
  const { document } = createDom('');
  const host = document.createElement('div');
  host.appendChild(renderMarkdown(document, text));
  return host;
}

test('段落：连续行合成一个 p，行间插入 br', () => {
  const host = render('第一行\n第二行');
  assert.equal(host.querySelectorAll('p').length, 1);
  assert.equal(host.querySelectorAll('br').length, 1);
  assert.equal(host.textContent, '第一行第二行');
});

test('行内：加粗、斜体、行内代码', () => {
  const host = render('**粗** 与 *斜* 与 `code`');
  assert.equal(host.querySelector('strong')?.textContent, '粗');
  assert.equal(host.querySelector('em')?.textContent, '斜');
  assert.equal(host.querySelector('code')?.textContent, 'code');
});

test('行内：转义与未闭合标记保持字面', () => {
  const host = render('\\*\\*不加粗\\*\\* 与 **未闭合');
  assert.equal(host.querySelector('strong'), null);
  assert.equal(host.textContent, '**不加粗** 与 **未闭合');
});

test('标题、分割线、引用', () => {
  const host = render('# 一级\n\n---\n\n> 引用一\n> 引用二');
  assert.equal(host.querySelector('h1')?.textContent, '一级');
  assert.equal(host.querySelectorAll('hr').length, 1);
  assert.equal(host.querySelector('blockquote')?.textContent, '引用一引用二');
});

test('列表：无序、有序与一层嵌套', () => {
  const host = render('- 一\n- 二\n  - 二之一\n\n1. 甲\n2. 乙');
  assert.equal(host.querySelectorAll('ul').length, 2);
  assert.equal(host.querySelector('ul > li')?.textContent, '一');
  assert.equal(host.querySelector('ul ul li')?.textContent, '二之一');
  assert.equal(host.querySelectorAll('ol > li').length, 2);
});

test('围栏代码块：内容原样，未闭合到文本末尾', () => {
  const host = render('```ts\nconst a = **1**;\n```');
  assert.equal(host.querySelector('pre code')?.textContent, 'const a = **1**;');
  assert.equal(host.querySelector('pre code strong'), null);
  const open = render('```\n未闭合');
  assert.equal(open.querySelector('pre code')?.textContent, '未闭合');
});

test('表格：表头、对齐与数据行', () => {
  const host = render('| 列 | 值 |\n| :--- | ---: |\n| a | 1 |\n| b | 2 |');
  const table = host.querySelector('table');
  assert.ok(table);
  assert.equal(table.querySelectorAll('thead th').length, 2);
  assert.equal(table.querySelectorAll('tbody tr').length, 2);
  assert.equal((table.querySelector('thead th') as HTMLElement).style.textAlign, 'left');
  assert.equal((table.querySelectorAll('thead th')[1] as HTMLElement).style.textAlign, 'right');
  assert.equal(table.querySelector('tbody td')?.textContent, 'a');
});

test('没有分隔行的竖线文本不当成表格', () => {
  const host = render('这是 | 竖线 | 文本');
  assert.equal(host.querySelector('table'), null);
  assert.equal(host.querySelector('p')?.textContent, '这是 | 竖线 | 文本');
});

test('链接：安全协议带 target 与 rel，危险协议降级为文本', () => {
  const host = render('[官网](https://example.com) 与 [坏](javascript:alert(1))');
  const a = host.querySelector('a');
  assert.equal(a?.getAttribute('href'), 'https://example.com');
  assert.equal(a?.getAttribute('target'), '_blank');
  assert.equal(a?.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(host.querySelectorAll('a').length, 1);
  assert.equal(host.textContent?.includes('javascript:alert(1)'), true);
});

test('恶意内容只变成文本', () => {
  const host = render('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
  assert.equal(host.querySelector('script'), null);
  assert.equal(host.querySelector('img'), null);
  assert.equal(host.textContent?.includes('<script>alert(1)</script>'), true);
  assert.equal(host.textContent?.includes('<img src=x onerror=alert(1)>'), true);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL（`src/shared/markdown.ts` 不存在）。

- [ ] **Step 3: 写实现**

创建 `src/shared/markdown.ts`：

```ts
const ESCAPABLE = new Set(['\\', '`', '*', '_', '[', ']', '(', ')', '#', '+', '-', '.', '!', '|', '>', '~']);

const FENCE = /^```(\S*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const HR = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^>\s?(.*)$/;
const UL = /^(\s*)[-*+]\s+(.*)$/;
const OL = /^(\s*)\d+[.)]\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function isSafeUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) || /^mailto:/i.test(url);
}

/** 行内解析：转义 → 行内代码 → 链接 → 加粗 → 斜体。文本一律走 createTextNode。 */
function renderInline(doc: Document, src: string, into: Node, allowLink = true): void {
  let i = 0;
  let buf = '';
  const flush = (): void => {
    if (buf) {
      into.appendChild(doc.createTextNode(buf));
      buf = '';
    }
  };
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\' && i + 1 < src.length && ESCAPABLE.has(src[i + 1]!)) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i) {
        flush();
        const code = doc.createElement('code');
        code.textContent = src.slice(i + 1, end);
        into.appendChild(code);
        i = end + 1;
        continue;
      }
    }
    if (ch === '[' && allowLink) {
      const close = src.indexOf(']', i + 1);
      if (close > i && src[close + 1] === '(') {
        const paren = src.indexOf(')', close + 2);
        if (paren > close) {
          const label = src.slice(i + 1, close);
          const url = src.slice(close + 2, paren).trim().replace(/^<|>$/g, '');
          if (isSafeUrl(url)) {
            flush();
            const a = doc.createElement('a');
            a.href = url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            renderInline(doc, label, a, false);
            into.appendChild(a);
            i = paren + 1;
            continue;
          }
        }
      }
    }
    if ((ch === '*' || ch === '_') && src[i + 1] === ch) {
      const marker = ch + ch;
      const end = src.indexOf(marker, i + 2);
      if (end > i + 1) {
        flush();
        const strong = doc.createElement('strong');
        renderInline(doc, src.slice(i + 2, end), strong, allowLink);
        into.appendChild(strong);
        i = end + 2;
        continue;
      }
    }
    if (ch === '*' || ch === '_') {
      const end = src.indexOf(ch, i + 1);
      if (end > i + 1) {
        const inner = src.slice(i + 1, end);
        const boundaryOk = ch === '*' || (!/\w/.test(src[i - 1] ?? '') && !/\w/.test(src[end + 1] ?? ''));
        if (boundaryOk && inner.trim()) {
          flush();
          const em = doc.createElement('em');
          renderInline(doc, inner, em, allowLink);
          into.appendChild(em);
          i = end + 1;
          continue;
        }
      }
    }
    buf += ch;
    i++;
  }
  flush();
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function isTableStart(lines: string[], idx: number): boolean {
  return lines[idx]!.includes('|') && idx + 1 < lines.length && lines[idx + 1]!.includes('-') && TABLE_SEP.test(lines[idx + 1]!);
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx]!;
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    QUOTE.test(line) ||
    UL.test(line) ||
    OL.test(line) ||
    isTableStart(lines, idx)
  );
}

/** 把一段 Markdown 渲染成 DOM 片段；不解析 HTML，不使用 innerHTML。 */
export function renderMarkdown(doc: Document, text: string): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !FENCE.test(lines[i]!)) {
        body.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      code.textContent = body.join('\n');
      pre.appendChild(code);
      frag.appendChild(pre);
      continue;
    }

    if (isTableStart(lines, i)) {
      const header = splitRow(line);
      const aligns = splitRow(lines[i + 1]!).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left'));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) {
        rows.push(splitRow(lines[i]!));
        i++;
      }
      const table = doc.createElement('table');
      const thead = doc.createElement('thead');
      const trh = doc.createElement('tr');
      header.forEach((cell, idx) => {
        const th = doc.createElement('th');
        th.style.textAlign = aligns[idx] ?? 'left';
        renderInline(doc, cell, th);
        trh.appendChild(th);
      });
      thead.appendChild(trh);
      const tbody = doc.createElement('tbody');
      for (const row of rows) {
        const tr = doc.createElement('tr');
        header.forEach((_, idx) => {
          const td = doc.createElement('td');
          td.style.textAlign = aligns[idx] ?? 'left';
          renderInline(doc, row[idx] ?? '', td);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      }
      table.append(thead, tbody);
      frag.appendChild(table);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1]!.length);
      const h = doc.createElement(`h${level}`);
      renderInline(doc, heading[2]!, h);
      frag.appendChild(h);
      i++;
      continue;
    }

    if (HR.test(line)) {
      frag.appendChild(doc.createElement('hr'));
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length) {
        const q = QUOTE.exec(lines[i]!);
        if (!q) break;
        body.push(q[1]!);
        i++;
      }
      const bq = doc.createElement('blockquote');
      const p = doc.createElement('p');
      body.forEach((l, idx) => {
        if (idx) p.appendChild(doc.createElement('br'));
        renderInline(doc, l, p);
      });
      bq.appendChild(p);
      frag.appendChild(bq);
      continue;
    }

    const ul = UL.exec(line);
    const ol = OL.exec(line);
    if (ul || ol) {
      const ordered = !ul;
      const re = ordered ? OL : UL;
      const other = ordered ? UL : OL;
      const baseIndent = (ordered ? ol! : ul!)[1]!.length;
      const list = doc.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const m = re.exec(lines[i]!);
        if (!m || other.test(lines[i]!)) break;
        const indent = m[1]!.length;
        if (indent < baseIndent) break;
        if (indent >= baseIndent + 2) {
          const sub = doc.createElement(ordered ? 'ol' : 'ul');
          while (i < lines.length) {
            const sm = re.exec(lines[i]!);
            if (!sm || sm[1]!.length < baseIndent + 2) break;
            const li = doc.createElement('li');
            renderInline(doc, sm[2]!, li);
            sub.appendChild(li);
            i++;
          }
          (list.lastElementChild ?? list).appendChild(sub);
          continue;
        }
        const li = doc.createElement('li');
        renderInline(doc, m[2]!, li);
        list.appendChild(li);
        i++;
      }
      frag.appendChild(list);
      continue;
    }

    const p = doc.createElement('p');
    let first = true;
    while (i < lines.length && lines[i]!.trim() && !isBlockStart(lines, i)) {
      if (!first) p.appendChild(doc.createElement('br'));
      renderInline(doc, lines[i]!, p);
      first = false;
      i++;
    }
    frag.appendChild(p);
  }

  return frag;
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npm test`
Expected: PASS。

- [ ] **Step 5: 类型检查并提交**

```bash
npm run typecheck
git add src/shared/markdown.ts tests/markdown.test.ts
git commit -m "feat: 新增 Markdown 渲染器（常用子集 + 表格，纯 DOM 节点）"
```

### Task 2: 抽屉正文渲染与思考栏自动收起

**Files:**
- Modify: `src/content/drawer.ts`
- Modify: `tests/e2e/mock-server.ts`
- Test: `tests/e2e/ask-markdown.spec.ts`（新增）

**Interfaces:**
- Consumes: `renderMarkdown`（Task 1）。
- Produces: `Turn` 新增 `thinkAuto?: boolean`；抽屉正文容器带类名 `md`。

- [ ] **Step 1: 改 `src/content/drawer.ts`**

1. 顶部 import 增加：

```ts
import { renderMarkdown } from '../shared/markdown.ts';
```

2. `Turn` 增加一个字段（放在 `thinkOpen` 之后）：

```ts
  /** 是否还由程序自动收起思考块；用户手动点过标题后置为 false */
  thinkAuto?: boolean;
```

3. `appendText` 改为：

```ts
  appendText(sessionId: number, delta: string): void {
    const t = this.lastTurn(sessionId);
    if (!t) return;
    const first = !t.text;
    t.text += delta;
    // 正文开始输出：思考块自动收起；用户手动操作过就不再自动处理
    if (first && t.thinking && t.thinkAuto !== false && t.thinkOpen !== false) t.thinkOpen = false;
    this.renderLive();
  }
```

4. 思考块标题的点击处理改为：

```ts
      head.addEventListener('click', () => {
        t.thinkAuto = false;
        t.thinkOpen = !open;
        const turnEl = box.closest('.msg') as HTMLElement | null;
        if (turnEl) this.refreshTurnEl(turnEl, t);
      });
```

5. `renderTurn` 里回答正文由纯文本改为渲染结果：把

```ts
    const body = this.doc.createElement('div');
    body.textContent = t.text;
    el.append(badge, body);
```

改成

```ts
    const body = this.doc.createElement('div');
    body.className = 'md';
    body.appendChild(renderMarkdown(this.doc, t.text));
    el.append(badge, body);
```

6. CSS 字符串里，在 `.send.stop { background: #c0392b; }` 之后追加：

```css
.msg.a .md { white-space: normal; }
.msg.a .md > :first-child { margin-top: 0; }
.msg.a .md > :last-child { margin-bottom: 0; }
.msg.a .md p { margin: 6px 0; }
.msg.a .md ul, .msg.a .md ol { margin: 6px 0; padding-left: 20px; }
.msg.a .md li { margin: 2px 0; }
.msg.a .md code { font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; background: #eceef1; border-radius: 4px; padding: 1px 4px; }
.msg.a .md pre { margin: 6px 0; padding: 8px 10px; background: #eceef1; border-radius: 8px; overflow: auto; }
.msg.a .md pre code { background: transparent; padding: 0; }
.msg.a .md blockquote { margin: 6px 0; padding: 2px 10px; border-left: 3px solid #d5d9df; color: #4b5563; }
.msg.a .md a { color: #3b6fd4; }
.msg.a .md h1, .msg.a .md h2, .msg.a .md h3, .msg.a .md h4, .msg.a .md h5, .msg.a .md h6 { margin: 10px 0 4px; font-size: 14px; font-weight: 600; }
.msg.a .md hr { border: 0; border-top: 1px solid #e3e6ea; margin: 8px 0; }
.msg.a .md table { border-collapse: collapse; margin: 6px 0; font-size: 13px; }
.msg.a .md th, .msg.a .md td { border: 1px solid #e3e6ea; padding: 4px 8px; }
.msg.a .md th { background: #f0f2f5; }
```

并在深色媒体查询里（`  .think-head, .think-body { color: #9aa3ad; }` 之后）追加：

```css
  .msg.a .md code, .msg.a .md pre { background: #2f343a; }
  .msg.a .md th { background: #2f343a; }
  .msg.a .md th, .msg.a .md td { border-color: #3a4047; }
  .msg.a .md blockquote { border-left-color: #3a4047; color: #9aa3ad; }
```

- [ ] **Step 2: 让 mock 的回答带 Markdown**

在 `tests/e2e/mock-server.ts` 里，把

```ts
        else if (system.includes('网页阅读助手')) text = '这是测试回答 [1]\nFOLLOWUPS: ["后续问题一？","后续问题二？"]';
```

改成

```ts
        else if (system.includes('网页阅读助手')) {
          text = [
            '这是测试回答 [1]',
            '',
            '- 要点一',
            '- 要点二',
            '',
            '**重点** 与 `code`',
            '',
            '| 列 | 值 |',
            '| --- | --- |',
            '| a | 1 |',
            '',
            'FOLLOWUPS: ["后续问题一？","后续问题二？"]',
          ].join('\n');
        }
```

- [ ] **Step 3: 写端到端用例**

创建 `tests/e2e/ask-markdown.spec.ts`：

```ts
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
  await page.locator('#bt-drawer-host .think-head').click();
  await expect(page.locator('#bt-drawer-host .msg.a .md')).toBeVisible();
  await expect(page.locator('#bt-drawer-host .think-body')).toBeVisible();
  mock.setStreamMode('fast');
});
```

- [ ] **Step 4: 跑测试与类型检查**

```bash
npm run typecheck
npm test
npm run build:e2e
npx playwright test --reporter=line
```

Expected: 全部通过（原有 27 个端到端用例必须继续通过）。

- [ ] **Step 5: 提交**

```bash
git add src/content/drawer.ts tests/e2e/mock-server.ts tests/e2e/ask-markdown.spec.ts
git commit -m "feat: 追问正文 Markdown 渲染；思考块在正文开始时自动收起"
```

### Task 3: 深读卡片渲染

**Files:**
- Modify: `src/content/deepcard.ts`
- Modify: `src/content/content.css`
- Modify: `tests/e2e/mock-server.ts`
- Test: `tests/e2e/ask-markdown.spec.ts`（追加一个用例）

**Interfaces:**
- Consumes: `renderMarkdown`（Task 1）。
- Produces: 深读卡片里的结论、术语、背景、启示都渲染 Markdown。

- [ ] **Step 1: 改 `src/content/deepcard.ts`**

1. 顶部 import 增加：

```ts
import { renderMarkdown } from '../shared/markdown.ts';
```

2. 加一个辅助函数（放在 `el` 之后）：

```ts
/** 把一段 Markdown 渲染进一个带 md 类名的块级容器。 */
function md(doc: Document, text: string): HTMLElement {
  const node = el(doc, 'div', 'md');
  node.appendChild(renderMarkdown(doc, text));
  return node;
}
```

3. 把 `renderDeepCard` 里的四处纯文本替换掉。

把

```ts
  card.appendChild(el(doc, 'p', undefined, deep.one));
```

改成

```ts
  card.appendChild(md(doc, deep.one));
```

把

```ts
    for (const t of deep.terms) ul.appendChild(el(doc, 'li', undefined, t));
```

改成

```ts
    for (const t of deep.terms) {
      const li = el(doc, 'li');
      li.appendChild(renderMarkdown(doc, t));
      ul.appendChild(li);
    }
```

把

```ts
    card.appendChild(el(doc, 'p', undefined, deep.background));
```

改成

```ts
    card.appendChild(md(doc, deep.background));
```

把

```ts
    card.appendChild(el(doc, 'p', undefined, deep.procurement));
```

改成

```ts
    card.appendChild(md(doc, deep.procurement));
```

- [ ] **Step 2: 补样式**

在 `src/content/content.css` 里 `.bt-deep-card p { margin: 0; }` 之后追加：

```css
.bt-deep-card .md > :first-child { margin-top: 0; }
.bt-deep-card .md > :last-child { margin-bottom: 0; }
.bt-deep-card .md p { margin: 6px 0; }
.bt-deep-card .md ul, .bt-deep-card .md ol { margin: 6px 0; padding-left: 18px; }
.bt-deep-card .md code { font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; background: #eceef1; border-radius: 4px; padding: 1px 4px; }
.bt-deep-card .md pre { margin: 6px 0; padding: 8px 10px; background: #eceef1; border-radius: 8px; overflow: auto; }
.bt-deep-card .md pre code { background: transparent; padding: 0; }
.bt-deep-card .md blockquote { margin: 6px 0; padding: 2px 10px; border-left: 3px solid #d5d9df; color: #4b5563; }
.bt-deep-card .md a { color: #3b6fd4; }
.bt-deep-card .md table { border-collapse: collapse; margin: 6px 0; font-size: 13px; }
.bt-deep-card .md th, .bt-deep-card .md td { border: 1px solid #e3e6ea; padding: 4px 8px; }
.bt-deep-card .md th { background: #f0f2f5; }
```

- [ ] **Step 3: 让 mock 的深读内容带 Markdown**

在 `tests/e2e/mock-server.ts` 里，把深读分支

```ts
        else if (system.includes('解读成一个 JSON 对象')) {
          text = JSON.stringify({ one: '这是一段测试结论', terms: ['术语一：解释'], background: '测试背景', procurement: '测试启示', questions: ['追问一？', '追问二？'] });
        }
```

改成

```ts
        else if (system.includes('解读成一个 JSON 对象')) {
          text = JSON.stringify({
            one: '这是一段**测试**结论',
            terms: ['术语一：解释 `缩写`'],
            background: '测试背景',
            procurement: '测试启示',
            questions: ['追问一？', '追问二？'],
          });
        }
```

- [ ] **Step 4: 追加端到端用例**

在 `tests/e2e/ask-markdown.spec.ts` 末尾追加：

```ts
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
```

- [ ] **Step 5: 跑测试与类型检查**

```bash
npm run typecheck
npm test
npm run build:e2e
npx playwright test --reporter=line
```

Expected: 全部通过。

- [ ] **Step 6: 提交**

```bash
git add src/content/deepcard.ts src/content/content.css tests/e2e/mock-server.ts tests/e2e/ask-markdown.spec.ts
git commit -m "feat: 深读卡片 Markdown 渲染"
```

---

### Task 4: 全量验证、构建与打包

**Files:**
- 生成：`dist/`、`dist-safari/`、`safari/.../Resources/*`、`bilingual-translate-0.9.5-markdown-demo.zip`、`shots/ask-markdown.png`

- [ ] **Step 1: 全量验证**

```bash
npm run typecheck
npm test
npm run build
npm run build:safari
npx playwright test --reporter=line
```

Expected: 全部通过；Safari 资源已同步。

- [ ] **Step 2: 出一张带 Markdown 的截图**

在 `tests/e2e/ask-markdown.spec.ts` 的第一个用例末尾加一行 `await page.screenshot({ path: 'shots/ask-markdown.png' });`，然后重跑该文件。

- [ ] **Step 3: 打 demo 包**

```bash
rm -f bilingual-translate-0.9.5-markdown-demo.zip
zip -r -q bilingual-translate-0.9.5-markdown-demo.zip dist
```

- [ ] **Step 4: 提交**

```bash
git add tests/e2e/ask-markdown.spec.ts safari
git commit -m "test: 补 Markdown 截图用例；同步 Safari 构建产物"
```

---

## 自检记录

- 规格覆盖：4.1 渲染器 → Task 1；4.2 追问正文 → Task 2；4.3 深读卡片 → Task 3；4.4 思考栏自动收起 → Task 2；4.5 测试 → Task 1、2、3；第 5 节验收 → Task 2、3、4；第 6 节「不做」→ 无对应任务（明确排除）。
- 类型一致性：`renderMarkdown(doc, text): DocumentFragment` 在 Task 1 定义，Task 2 与 Task 3 调用；`thinkAuto` 只在 Task 2 内使用。
- 占位符：无。
