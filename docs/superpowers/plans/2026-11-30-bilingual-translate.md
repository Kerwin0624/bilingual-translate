# 网页双语对照翻译插件 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 做一个 Chrome 扩展：页面边缘常驻悬浮窗，点一下把整页外文翻译成中文，原文保留、译文带框换行排在原文下方。

**Architecture:** content script 负责悬浮窗、抽取翻译单元、插入译文块；service worker 负责读 Key、调 MiniMax、缓存、限流、用量。段落打包成 JSON 数组批量翻译，校验 → 重试 → 拆半 → 逐条四级降级保证对齐。

**Tech Stack:** TypeScript、esbuild、Chrome Manifest V3、`node --test` + jsdom（单元）、Playwright + Chromium（端到端与截图）。

## Global Constraints

- 目标语言固定 `zh-CN`；源语言不限定，由模型识别。
- 默认模型 `MiniMax-M3.1-Flash`、默认思考强度 `max`、默认基址 `https://api.minimaxi.com/v1`。
- API Key 只存 `chrome.storage.local`，只在 service worker 发出请求；不下发给 content script，不进日志、不进缓存键、不进分发包。
- 译文块只用 `textContent` 写入，绝不使用 innerHTML。
- 插件样式全部带 `bt-` 前缀并以 `all: unset` 起步。
- 相对导入一律写 `.ts` 扩展名（Node 类型剥离与 esbuild 都要求）。
- 不用 TypeScript `enum`、`namespace`、构造函数参数属性（Node 类型剥离不支持）；类型导入一律 `import type`。
- 每个任务结束时 `npm run typecheck && npm test` 必须通过，并提交一次。
- 规格来源：`docs/superpowers/specs/2026-11-30-bilingual-translate-design.md`（第 2 版）。
- 计划里带 `@file <路径>` 的代码块就是该文件的最终内容，执行时按路径落盘。

## File Structure

| 文件 | 职责 |
| :- | :- |
| `src/shared/types.ts` | 设置、翻译条目、响应、错误码的类型 |
| `src/shared/constants.ts` | 默认设置、限额、系统提示词、价目表 |
| `src/shared/lang.ts` | 语言判断（是否已是中文、是否含字母） |
| `src/shared/hash.ts` | sha256 十六进制 |
| `src/content/extract.ts` | 抽取翻译单元、分段、切长句、视口优先排序 |
| `src/content/inject.ts` | 译文块的插入、更新、移除、显示模式 |
| `src/content/content.css` | 译文块与骨架样式 |
| `src/content/batcher.ts` | 分批 |
| `src/content/observer.ts` | DOM 变更监听（防抖、忽略自身节点） |
| `src/content/widget.ts` | 悬浮窗（Shadow DOM） |
| `src/content/index.ts` | 页面编排：触发、调度、状态、消息 |
| `src/background/settings.ts` | 设置读写、对外公开设置 |
| `src/background/usage.ts` | 用量累计与费用估算 |
| `src/background/cache.ts` | 翻译缓存 |
| `src/background/queue.ts` | 并发队列 |
| `src/background/translator.ts` | 请求构造、思考参数映射、解析、降级、错误映射 |
| `src/background/index.ts` | 消息路由、图标点击、快捷键 |
| `src/options/*` | 设置页 |
| `src/manifest.json` | 扩展清单 |
| `build.mjs` / `scripts/*` | 构建、图标、打包 |
| `tests/*.test.ts` | 单元测试（jsdom / 假 chrome / 假 fetch） |
| `tests/e2e/*` | 端到端（Playwright + mock 服务） |

---

### Task 1: 脚手架与构建

**Files:**
- Create: `package.json`、`tsconfig.json`、`build.mjs`、`src/manifest.json`、`src/icons/icon.svg`、`scripts/make-icons.mjs`、`src/background/index.ts`、`src/content/index.ts`、`src/content/content.css`、`src/options/options.html`、`src/options/options.css`、`src/options/options.ts`
- Test: `npm run build` 产物齐全 + `npm run typecheck` 通过

**Interfaces:**
- Produces: `dist/`（`manifest.json`、`background.js`、`content.js`、`content.css`、`options.html`、`options.css`、`options.js`、`icons/`），后续所有任务都在这个构建管线里工作；`npm run build:e2e` 产出 `dist-e2e/`（清单多两条本地 mock 主机权限）。

- [ ] **Step 1: 写 package.json**

```json @file package.json
{
  "name": "bilingual-translate",
  "version": "0.7.0",
  "private": true,
  "type": "module",
  "description": "把外文网页翻译成中文，原文与译文上下对照的 Chrome 扩展",
  "scripts": {
    "build": "node build.mjs",
    "build:e2e": "node build.mjs --e2e",
    "build:safari": "node build.mjs --safari && node scripts/safari-sync.mjs",
    "dev": "node build.mjs --watch",
    "typecheck": "tsc --noEmit",
    "test": "node --experimental-strip-types --test tests/*.test.ts",
    "test:e2e": "npm run build:e2e && playwright test",
    "zip": "npm run build && node scripts/zip.mjs",
    "icons": "node scripts/make-icons.mjs"
  }
}
```

- [ ] **Step 2: 写 tsconfig.json**

```json @file tsconfig.json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "types": ["chrome", "node"],
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["src", "tests", "build.mjs", "playwright.config.ts"]
}
```

- [ ] **Step 3: 安装依赖**

Run: `npm install -D typescript esbuild jsdom @types/jsdom @types/chrome @types/node @playwright/test`
Expected: 退出码 0，`package.json` 的 devDependencies 被写入。npm 源慢或失败时加 `--registry=https://registry.npmmirror.com` 重试。

- [ ] **Step 4: 写构建脚本**

```js @file build.mjs
import { build, context } from 'esbuild';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const e2e = process.argv.includes('--e2e');
const safari = process.argv.includes('--safari');
const watch = process.argv.includes('--watch');
const outdir = path.join(root, safari ? 'dist-safari' : e2e ? 'dist-e2e' : 'dist');

async function copyStatic() {
  await mkdir(outdir, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(root, 'src/manifest.json'), 'utf8'));
  if (e2e) {
    manifest.host_permissions = [...(manifest.host_permissions ?? []), 'http://127.0.0.1/*', 'http://localhost/*'];
  }
  if (safari) {
    // Safari 不支持模块类型后台，也不支持键盘快捷键（iOS 没有键盘命令）
    if (manifest.background) delete manifest.background.type;
    delete manifest.commands;
  }
  await writeFile(path.join(outdir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const [from, to] of [
    ['src/content/content.css', 'content.css'],
    ['src/options/options.html', 'options.html'],
    ['src/options/options.css', 'options.css'],
  ]) {
    await cp(path.join(root, from), path.join(outdir, to));
  }
  const icons = path.join(root, 'src/icons');
  if (existsSync(icons)) await cp(icons, path.join(outdir, 'icons'), { recursive: true });
}

const shared = {
  bundle: true,
  target: ['chrome120'],
  sourcemap: e2e ? 'inline' : false,
  minify: !e2e && !watch,
  logLevel: 'info',
};

await copyStatic();
if (watch) {
  const ctx = await context({ ...shared, format: 'esm', entryPoints: { background: path.join(root, 'src/background/index.ts'), options: path.join(root, 'src/options/options.ts') }, outdir });
  const ctx2 = await context({ ...shared, format: 'iife', entryPoints: { content: path.join(root, 'src/content/index.ts') }, outdir });
  await ctx.watch();
  await ctx2.watch();
  console.log('watching…');
} else {
  await build({ ...shared, format: 'esm', entryPoints: { background: path.join(root, 'src/background/index.ts'), options: path.join(root, 'src/options/options.ts') }, outdir });
  await build({ ...shared, format: 'iife', entryPoints: { content: path.join(root, 'src/content/index.ts') }, outdir });
}
```

- [ ] **Step 5: 写扩展清单**

```json @file src/manifest.json
{
  "manifest_version": 3,
  "name": "双语对照翻译",
  "version": "0.7.0",
  "description": "把外文网页翻译成中文，原文与译文上下对照。",
  "permissions": ["storage", "unlimitedStorage"],
  "host_permissions": [
    "https://api.minimaxi.com/*",
    "https://api.minimax.cn/*",
    "https://api.minimax.io/*"
  ],
  "optional_host_permissions": ["https://*/*", "http://*/*"],
  "background": { "service_worker": "background.js", "type": "module" },
  "content_scripts": [
    { "matches": ["<all_urls>"], "js": ["content.js"], "css": ["content.css"], "run_at": "document_idle" }
  ],
  "action": {
    "default_title": "双语对照翻译（点击打开设置）",
    "default_icon": { "16": "icons/icon-16.png", "32": "icons/icon-32.png", "48": "icons/icon-48.png", "128": "icons/icon-128.png" }
  },
  "icons": { "16": "icons/icon-16.png", "32": "icons/icon-32.png", "48": "icons/icon-48.png", "128": "icons/icon-128.png" },
  "options_page": "options.html",
  "commands": {
    "toggle-translate": {
      "suggested_key": { "default": "Alt+Shift+T" },
      "description": "翻译 / 恢复当前页"
    }
  }
}
```

- [ ] **Step 6: 写图标源文件与生成脚本**

```svg @file src/icons/icon.svg
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#4a7fe0"/>
      <stop offset="1" stop-color="#2b55b8"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#g)"/>
  <text x="256" y="350" font-size="300" font-weight="600" text-anchor="middle" fill="#ffffff"
        font-family="PingFang SC, Hiragino Sans GB, Microsoft YaHei, Noto Sans CJK SC, sans-serif">译</text>
</svg>
```

```js @file scripts/make-icons.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'src/icons');
const svg = path.join(out, 'icon.svg');
const tmp = path.join(out, '.tmp');
mkdirSync(tmp, { recursive: true });

const rendered = path.join(tmp, 'icon.svg.png');
try {
  execFileSync('qlmanage', ['-t', '-s', '512', '-o', tmp, svg], { stdio: 'ignore' });
} catch {}
if (!existsSync(rendered)) {
  execFileSync('sips', ['-s', 'format', 'png', svg, '--out', rendered], { stdio: 'ignore' });
}
for (const size of [16, 32, 48, 128]) {
  execFileSync('sips', ['-z', String(size), String(size), rendered, '--out', path.join(out, `icon-${size}.png`)], { stdio: 'ignore' });
}
rmSync(tmp, { recursive: true, force: true });
console.log('icons written to src/icons');
```

- [ ] **Step 7: 写入口占位文件（后续任务会替换成正式实现）**

```ts @file src/background/index.ts
chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});
```

```ts @file src/content/index.ts
export {};
```

```css @file src/content/content.css
/* 译文块样式在 Task 4 写入 */
```

```html @file src/options/options.html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>双语对照翻译 · 设置</title>
    <link rel="stylesheet" href="options.css" />
  </head>
  <body>
    <main id="app"></main>
    <script type="module" src="options.js"></script>
  </body>
</html>
```

```css @file src/options/options.css
body { font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; margin: 24px; }
```

```ts @file src/options/options.ts
export {};
```

- [ ] **Step 8: 生成图标并构建**

Run: `npm run icons && npm run build && ls dist dist/icons`
Expected: `dist/` 下有 `manifest.json background.js content.js content.css options.html options.css options.js`，`dist/icons/` 下有 4 个 PNG。

- [ ] **Step 9: 类型检查**

Run: `npm run typecheck`
Expected: 退出码 0，无输出。

- [ ] **Step 10: 提交**

```bash
git add -A
git commit -m "chore: 脚手架（TS + esbuild + MV3 清单 + 图标）"
```

---

### Task 2: shared 层（类型、默认设置、提示词、语言工具、哈希）

**Files:**
- Create: `src/shared/types.ts`、`src/shared/constants.ts`、`src/shared/lang.ts`、`src/shared/hash.ts`
- Test: `tests/lang.test.ts`、`tests/hash.test.ts`

**Interfaces:**
- Produces:
  - `DisplayMode = 'bilingual' | 'translation-only'`
  - `ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'off'`
  - `WidgetPosition = 'bottom-right' | 'bottom-left' | 'right-middle'`
  - `PublicSettings`（不含 Key）、`Settings extends PublicSettings`（含 `apiKey`、`baseUrl`）
  - `TranslateItem { id, text }`、`TranslateResult { id, text }`、`FailedItem { id, error }`
  - `TranslateErrorCode`、`TranslateError { code, message }`
  - `TranslateResponse = { ok: true; results; failed } | { ok: false; error }`
  - `DEFAULT_SETTINGS`、`TARGET_LANG`、`LIMITS`、`SYSTEM_PROMPT`、`PRICES`
  - `looksChinese(text): boolean`、`hasLetter(text): boolean`、`sha256Hex(text): Promise<string>`

- [ ] **Step 1: 写失败的测试**

```ts @file tests/lang.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasLetter, looksChinese } from '../src/shared/lang.ts';

test('looksChinese：中文句子为 true', () => {
  assert.equal(looksChinese('今天天气很好'), true);
});

test('looksChinese：英文为 false', () => {
  assert.equal(looksChinese('Hello world'), false);
});

test('looksChinese：含假名不算中文', () => {
  assert.equal(looksChinese('今日はいい天気ですね'), false);
});

test('looksChinese：中英混排以中文为主时为 true', () => {
  assert.equal(looksChinese('NVIDIA 宣布扩大国家安全与出口管制合规项目'), true);
});

test('hasLetter：纯数字、符号为 false，文字为 true', () => {
  assert.equal(hasLetter('2026'), false);
  assert.equal(hasLetter('→ · —'), false);
  assert.equal(hasLetter('abc'), true);
  assert.equal(hasLetter('中文'), true);
});
```

```ts @file tests/hash.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex } from '../src/shared/hash.ts';

test('sha256Hex：64 位十六进制、稳定、对输入敏感', async () => {
  const a = await sha256Hex('hello');
  assert.equal(a.length, 64);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(a, await sha256Hex('hello'));
  assert.notEqual(a, await sha256Hex('hello '));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示找不到 `../src/shared/lang.ts` / `../src/shared/hash.ts`。

- [ ] **Step 3: 写实现**

```ts @file src/shared/types.ts
export type DisplayMode = 'bilingual' | 'translation-only';
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'off';
export type WidgetPosition = 'bottom-right' | 'bottom-left' | 'right-middle';
export type ApiProtocol = 'openai' | 'anthropic';

export interface ApiProfile {
  id: string;
  label: string;
  protocol: ApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort: ReasoningEffort;
}

export interface ActiveProfileInfo {
  label: string;
  protocol: ApiProtocol;
  model: string;
}

export interface PublicSettings {
  displayMode: DisplayMode;
  alwaysTranslateHosts: string[];
  disabledHosts: string[];
  widgetPosition: WidgetPosition;
  concurrency: number;
  hasApiKey: boolean;
  activeProfile: ActiveProfileInfo | null;
}

export interface Settings extends PublicSettings {
  profiles: ApiProfile[];
  activeProfileId: string;
}

export interface TranslateItem {
  id: string;
  text: string;
}

export interface TranslateResult {
  id: string;
  text: string;
}

export type TranslateErrorCode =
  | 'no-key'
  | 'auth'
  | 'balance'
  | 'rate-limit'
  | 'model'
  | 'sensitive'
  | 'network'
  | 'format'
  | 'unknown';

export interface TranslateError {
  code: TranslateErrorCode;
  message: string;
}

export interface FailedItem {
  id: string;
  error: TranslateError;
}

export type TranslateResponse =
  | { ok: true; results: TranslateResult[]; failed: FailedItem[] }
  | { ok: false; error: TranslateError };
```

```ts @file src/shared/constants.ts
import type { ApiProfile, ApiProtocol, Settings } from './types.ts';

export const TARGET_LANG = 'zh-CN';
export const DEFAULT_BASE_URL = 'https://api.minimaxi.com/v1';
export const DEFAULT_MODEL = 'MiniMax-M3.1-Flash';

export function defaultProfile(): ApiProfile {
  return {
    id: 'p1',
    label: 'MiniMax',
    protocol: 'openai',
    baseUrl: DEFAULT_BASE_URL,
    apiKey: '',
    model: DEFAULT_MODEL,
    reasoningEffort: 'medium',
  };
}

export const DEFAULT_SETTINGS: Settings = {
  profiles: [defaultProfile()],
  activeProfileId: 'p1',
  displayMode: 'bilingual',
  alwaysTranslateHosts: [],
  disabledHosts: [],
  widgetPosition: 'bottom-right',
  concurrency: 8,
  hasApiKey: false,
  activeProfile: null,
};

export interface ProviderPreset {
  label: string;
  protocol: ApiProtocol;
  baseUrl: string;
  models: string[];
}

// 预设只填协议与基址；模型建议以「拉取列表」拿到的为准
export const PROVIDER_PRESETS: ProviderPreset[] = [
  { label: 'MiniMax（国内）', protocol: 'openai', baseUrl: 'https://api.minimaxi.com/v1', models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'] },
  { label: 'MiniMax（国际）', protocol: 'openai', baseUrl: 'https://api.minimax.io/v1', models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'] },
  { label: 'MiniMax（Anthropic 协议）', protocol: 'anthropic', baseUrl: 'https://api.minimaxi.com/anthropic', models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'] },
  { label: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { label: 'Moonshot（Kimi）', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', models: [] },
  { label: '智谱 GLM', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: [] },
  { label: '通义千问（DashScope）', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: [] },
  { label: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', models: [] },
  { label: 'Anthropic（Claude）', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', models: [] },
  { label: '自定义', protocol: 'openai', baseUrl: '', models: [] },
];

export const LIMITS = {
  firstBatchItems: 3,
  firstBatchChars: 300,
  batchItems: 20,
  batchChars: 2000,
  maxUnitsPerPage: 2000,
  maxSegmentChars: 1000,
  cacheMaxEntries: 5000,
  requestTimeoutMs: 180_000,
  concurrency: 8,
  concurrencyMax: 16,
  rateLimitCooldownMs: 20_000,
  maxRetries: 3,
  backoffMs: [1000, 2000, 4000],
} as const;

export const SYSTEM_PROMPT = `你是专业的中文译者。用户会给你一个 JSON 数组，数组每个元素是一段待翻译的文本。
请把每个元素翻译成简体中文（zh-CN）。
规则：
1. 只输出一个 JSON 数组，不要输出任何解释、前后缀或 Markdown 代码块。
2. 输出数组的元素数量和顺序必须与输入完全一致。
3. 保留公司名、产品名、型号、缩写的原文（如 NVIDIA、GPU、SLA）；首次出现时可写成「原文（中文）」，其后用原文。
4. 数字、日期、金额按中文习惯书写（如 2026 年 11 月 30 日）。
5. 原文已是中文的元素原样返回。`;

export const PRICES: Record<string, { input: number; output: number }> = {
  'MiniMax-M3.1-Flash': { input: 1.0, output: 4.0 },
  'MiniMax-M3': { input: 2.1, output: 8.4 },
};
```

```ts @file src/shared/lang.ts
const HAN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/g;
const KANA_RE = /[\u3040-\u30FF]/;
const LETTER_RE = /\p{L}/u;

export function looksChinese(text: string): boolean {
  if (KANA_RE.test(text)) return false;
  const chars = text.replace(/\s+/g, '');
  if (!chars.length) return false;
  const han = chars.match(HAN_RE);
  return (han ? han.length : 0) / chars.length > 0.5;
}

export function hasLetter(text: string): boolean {
  return LETTER_RE.test(text);
}
```

```ts @file src/shared/hash.ts
export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test && npm run typecheck`
Expected: 全部 PASS，类型检查无输出。

- [ ] **Step 5: 提交**

```bash
git add src/shared tests
git commit -m "feat: shared 层（类型、默认设置、提示词、语言工具、哈希）"
```
---

### Task 3: 抽取翻译单元（extract.ts）

**Files:**
- Create: `src/content/extract.ts`
- Test: `tests/extract.test.ts`、`tests/helpers.ts`

**Interfaces:**
- Consumes: `LIMITS`、`hasLetter`、`looksChinese`（Task 2）
- Produces:
  - `UnitKind = 'heading' | 'paragraph' | 'list-item' | 'quote' | 'cell' | 'caption' | 'other'`
  - `Unit { id: string; el: HTMLElement; kind: UnitKind; segments: string[]; fontSize: number }`
  - `ExtractResult { units: Unit[]; truncated: boolean }`
  - `extractUnits(root: Element, opts?: { maxUnits?: number; maxSegmentChars?: number }): ExtractResult`
  - `prioritizeUnits(units: Unit[], viewHeight: number): Unit[]`
  - `splitLongSegment(text: string, maxChars: number): string[]`

- [ ] **Step 1: 写测试辅助与失败的测试**

```ts @file tests/helpers.ts
import { JSDOM } from 'jsdom';

export function createDom(html: string): { window: Window & typeof globalThis; document: Document } {
  const dom = new JSDOM(`<!doctype html><html lang="en"><body>${html}</body></html>`, {
    pretendToBeVisual: true,
    url: 'https://example.com/article',
  });
  return { window: dom.window as unknown as Window & typeof globalThis, document: dom.window.document };
}
```

```ts @file tests/extract.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractUnits, nearestBlockAncestor, splitLongSegment } from '../src/content/extract.ts';
import { createDom } from './helpers.ts';

test('抽取段落、标题、列表项并标注类型', () => {
  const { document } = createDom('<h1>Title here</h1><p>Hello world.</p><ul><li>Item one</li></ul>');
  const { units, truncated } = extractUnits(document.body);
  assert.equal(truncated, false);
  assert.deepEqual(units.map((u) => [u.kind, u.segments.join('|')]), [
    ['heading', 'Title here'],
    ['paragraph', 'Hello world.'],
    ['list-item', 'Item one'],
  ]);
});

test('表格单元作为 cell，引用作为 quote', () => {
  const { document } = createDom('<table><tr><td>Cell text</td></tr></table><blockquote>Quoted words</blockquote>');
  const { units } = extractUnits(document.body);
  assert.deepEqual(units.map((u) => u.kind), ['cell', 'quote']);
});

test('br 把一个单元切成多段', () => {
  const { document } = createDom('<p>Line one<br>Line two</p>');
  const { units } = extractUnits(document.body);
  assert.deepEqual(units[0]!.segments, ['Line one', 'Line two']);
});

test('行内元素文本拼在一起，不多出空格', () => {
  const { document } = createDom('<p>Hello <b>world</b>!</p>');
  const { units } = extractUnits(document.body);
  assert.deepEqual(units[0]!.segments, ['Hello world!']);
});

test('跳过代码、表单、translate=no、隐藏元素、已是中文、纯数字', () => {
  const { document } = createDom(
    '<pre>code text</pre><p>Keep this</p><input value="x"><p translate="no">Skip me</p>' +
      '<p style="display:none">Hidden text</p><p>中文段落不翻</p><p>2026</p><p>→</p>',
  );
  const { units } = extractUnits(document.body);
  assert.deepEqual(units.map((u) => u.segments.join('|')), ['Keep this']);
});

test('容器里的导语包成 btx-wrap，正文段落各自成单元', () => {
  const { document } = createDom('<div>Intro text<p>Body text</p></div>');
  const { units } = extractUnits(document.body);
  assert.equal(units.length, 2);
  assert.equal(units[0]!.el.classList.contains('btx-wrap'), true);
  assert.deepEqual(units.map((u) => u.segments[0]), ['Intro text', 'Body text']);
});

test('行内块之间的空白不会被吞掉', () => {
  const { document } = createDom('<p><span style="display:inline-block">Chip one</span> <span style="display:inline-block">Chip two</span></p>');
  const { units } = extractUnits(document.body);
  assert.deepEqual(units[0]!.segments, ['Chip one Chip two']);
});

test('宿主里已有译文块时重新抽取不会把原文拆成多段', () => {
  const { document } = createDom('<ul><li>Chief Compliance Officer: <b>NVIDIA</b> has created a new role.</li></ul>');
  const li = document.querySelector('li')!;
  const block = document.createElement('div');
  block.className = 'bt-trans';
  block.textContent = '译文';
  li.appendChild(block);
  const { units } = extractUnits(li, { ignoreMarks: true });
  assert.equal(units.length, 1);
  assert.deepEqual(units[0]!.segments, ['Chief Compliance Officer: NVIDIA has created a new role.']);
});

test('超长段落按句切分', () => {
  const long = `${'A'.repeat(600)}. ${'B'.repeat(600)}.`;
  const { document } = createDom(`<p>${long}</p>`);
  const { units } = extractUnits(document.body);
  assert.equal(units[0]!.segments.length, 2);
});

test('splitLongSegment：单句仍超长时硬切', () => {
  const parts = splitLongSegment('X'.repeat(2500), 1000);
  assert.equal(parts.length, 3);
  assert.ok(parts.every((p) => p.length <= 1000));
});

test('每页上限', () => {
  const { document } = createDom('<p>One text</p><p>Two text</p><p>Three text</p><p>Four text</p><p>Five text</p>');
  const { units, truncated } = extractUnits(document.body, { maxUnits: 3 });
  assert.equal(units.length, 3);
  assert.equal(truncated, true);
});

test('ignoreMarks 再扫描：复用已有 btx-wrap，不再嵌套新的', () => {
  const { document } = createDom('<div>Intro text<p>Body text</p></div>');
  extractUnits(document.body);
  assert.equal(document.querySelectorAll('.btx-wrap').length, 1);
  const again = extractUnits(document.body, { ignoreMarks: true });
  assert.equal(document.querySelectorAll('.btx-wrap').length, 1);
  assert.deepEqual(again.units.map((u) => u.segments[0]).sort(), ['Body text', 'Intro text']);
});

test('nearestBlockAncestor：向上找到最近的块级祖先', () => {
  const { document } = createDom('<div class="box"><span class="inner">Some text</span></div>');
  const span = document.querySelector('.inner')!;
  assert.equal(nearestBlockAncestor(span).className, 'box');
});

test('单元 id 按文档顺序编号，fontSize 取计算字号', () => {
  const { document } = createDom('<p>First text</p><p>Second text</p>');
  const { units } = extractUnits(document.body);
  assert.deepEqual(units.map((u) => u.id), ['u1', 'u2']);
  assert.ok(units[0]!.fontSize > 0);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示找不到 `../src/content/extract.ts`。

- [ ] **Step 3: 写实现**

```ts @file src/content/extract.ts
import { LIMITS } from '../shared/constants.ts';
import { hasLetter, looksChinese } from '../shared/lang.ts';

export type UnitKind = 'heading' | 'paragraph' | 'list-item' | 'quote' | 'cell' | 'caption' | 'other';

export interface Unit {
  id: string;
  el: HTMLElement;
  kind: UnitKind;
  segments: string[];
  fontSize: number;
}

export interface ExtractResult {
  units: Unit[];
  truncated: boolean;
}

export interface ExtractOptions {
  maxUnits?: number;
  maxSegmentChars?: number;
  idStart?: number;
  ignoreMarks?: boolean;
}

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const SHOW_ELEMENT = 1;
const SHOW_TEXT = 4;

const SKIP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'CODE', 'PRE', 'KBD', 'SAMP', 'VAR',
  'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'SVG', 'MATH', 'CANVAS', 'IFRAME', 'AUDIO', 'VIDEO',
]);
const BLOCK_DISPLAYS = new Set(['block', 'list-item', 'table-cell', 'table-caption', 'flow-root', 'flex', 'grid']);
const BLOCK_TAGS = new Set([
  'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TD', 'TH', 'BLOCKQUOTE', 'FIGCAPTION',
  'CAPTION', 'DT', 'DD', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'UL', 'OL',
  'TABLE', 'TR', 'ADDRESS', 'DETAILS', 'SUMMARY', 'FIELDSET', 'FORM', 'HR',
]);
const OWN_CLASSES = ['bt-trans', 'btx-wrap', 'bt-orig', 'bt-orig-host'];

interface Ctx {
  rootEl: Element;
  doc: Document;
  win: Window;
  display: WeakMap<Element, string>;
  hidden: WeakMap<Element, boolean>;
  hasBlock: WeakMap<Element, boolean>;
  maxSeg: number;
  ownClasses: string[];
}

function displayOf(el: Element, ctx: Ctx): string {
  const hit = ctx.display.get(el);
  if (hit !== undefined) return hit;
  const computed = ctx.win.getComputedStyle(el).display;
  const value = computed ? computed : BLOCK_TAGS.has(el.tagName) ? 'block' : 'inline';
  ctx.display.set(el, value);
  return value;
}

function isBlockLike(el: Element, ctx: Ctx): boolean {
  return BLOCK_DISPLAYS.has(displayOf(el, ctx));
}

function isHidden(el: Element, ctx: Ctx): boolean {
  const hit = ctx.hidden.get(el);
  if (hit !== undefined) return hit;
  let cur: Element | null = el;
  let hidden = false;
  while (cur && cur !== ctx.rootEl.parentElement) {
    const cs = ctx.win.getComputedStyle(cur);
    if (cs.display === 'none' || cs.visibility === 'hidden' || (cur as HTMLElement).hidden) {
      hidden = true;
      break;
    }
    cur = cur.parentElement;
  }
  ctx.hidden.set(el, hidden);
  return hidden;
}

function hasBlockDescendant(el: Element, ctx: Ctx): boolean {
  const hit = ctx.hasBlock.get(el);
  if (hit !== undefined) return hit;
  let found = false;
  for (const child of Array.from(el.querySelectorAll('*'))) {
    if (SKIP_TAGS.has(child.tagName)) continue;
    // 插件自己插进去的译文块不算块级后代，否则重新抽取时会把宿主拆成多段
    if (ctx.ownClasses.some((c) => child.classList.contains(c))) continue;
    if (isBlockLike(child, ctx)) {
      found = true;
      break;
    }
  }
  ctx.hasBlock.set(el, found);
  return found;
}

function shouldSkipText(node: Text, ctx: Ctx, host: Element | null = null): boolean {
  let el: Element | null = node.parentElement;
  if (!el) return true;
  while (el && el !== ctx.rootEl.parentElement) {
    const cur: Element = el;
    if (SKIP_TAGS.has(cur.tagName)) return true;
    if (cur.hasAttribute('contenteditable') && cur.getAttribute('contenteditable') !== 'false') return true;
    if (cur.getAttribute('translate') === 'no') return true;
    if (cur.getAttribute('aria-hidden') === 'true') return true;
    if (cur !== host && ctx.ownClasses.some((c) => cur.classList.contains(c))) return true;
    el = cur.parentElement;
  }
  if (!node.data.trim()) return true;
  const parent = node.parentElement;
  return parent ? isHidden(parent, ctx) : true;
}

function findHost(node: Text, ctx: Ctx): HTMLElement | null {
  let el = node.parentElement;
  while (el && el !== ctx.rootEl.parentElement) {
    if (el.classList.contains('btx-wrap')) return el as HTMLElement;
    if (isBlockLike(el, ctx)) {
      if (hasBlockDescendant(el, ctx)) {
        const wrap = ctx.doc.createElement('span');
        wrap.className = 'btx-wrap';
        node.parentNode?.insertBefore(wrap, node);
        wrap.appendChild(node);
        return wrap;
      }
      return el as HTMLElement;
    }
    el = el.parentElement;
  }
  return null;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function splitLongSegment(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const sentences = text.split(/(?<=[.!?。！？])\s+/);
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    const candidate = cur ? `${cur} ${s}` : s;
    if (cur && candidate.length > maxChars) {
      out.push(cur);
      cur = s;
    } else {
      cur = candidate;
    }
    while (cur.length > maxChars) {
      out.push(cur.slice(0, maxChars));
      cur = cur.slice(maxChars);
    }
  }
  if (cur) out.push(cur);
  return out;
}

function collectSegments(host: HTMLElement, ctx: Ctx): string[] {
  const walker = ctx.doc.createTreeWalker(host, SHOW_ELEMENT | SHOW_TEXT);
  const segs: string[] = [];
  let buf = '';
  const flush = () => {
    const t = normalize(buf);
    if (t && /[\p{L}\p{N}]/u.test(t)) segs.push(t);
    buf = '';
  };
  let node = walker.nextNode();
  while (node) {
    if (node.nodeType === ELEMENT_NODE && (node as Element).tagName === 'BR') flush();
    else if (node.nodeType === TEXT_NODE) {
      const data = (node as Text).data;
      if (!data.trim()) {
        // 纯空白文本节点是块之间的分隔，丢掉会把相邻内容粘在一起
        if (buf) buf += ' ';
      } else if (!shouldSkipText(node as Text, ctx, host)) buf += data;
    }
    node = walker.nextNode();
  }
  flush();
  return segs.flatMap((s) => splitLongSegment(s, ctx.maxSeg));
}

function kindOf(el: HTMLElement): UnitKind {
  const tag = el.tagName;
  if (/^H[1-6]$/.test(tag)) return 'heading';
  if (tag === 'LI') return 'list-item';
  if (tag === 'BLOCKQUOTE') return 'quote';
  if (tag === 'TD' || tag === 'TH') return 'cell';
  if (tag === 'FIGCAPTION' || tag === 'CAPTION') return 'caption';
  if (tag === 'P') return 'paragraph';
  if (el.classList.contains('bt-wrap')) {
    return el.parentElement?.tagName === 'LI' ? 'list-item' : 'paragraph';
  }
  return 'other';
}

export function nearestBlockAncestor(el: Element): Element {
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  let cur: Element | null = el;
  while (cur && cur !== doc.body) {
    const computed = win ? win.getComputedStyle(cur).display : '';
    const display = computed ? computed : BLOCK_TAGS.has(cur.tagName) ? 'block' : 'inline';
    if (BLOCK_DISPLAYS.has(display)) return cur;
    cur = cur.parentElement;
  }
  return doc.body ?? el;
}

export function extractUnits(root: Element, opts: ExtractOptions = {}): ExtractResult {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (!win) return { units: [], truncated: false };
  const ctx: Ctx = {
    rootEl: root,
    doc,
    win,
    display: new WeakMap(),
    hidden: new WeakMap(),
    hasBlock: new WeakMap(),
    maxSeg: opts.maxSegmentChars ?? LIMITS.maxSegmentChars,
    ownClasses: opts.ignoreMarks ? ['bt-trans'] : OWN_CLASSES,
  };
  const maxUnits = opts.maxUnits ?? LIMITS.maxUnitsPerPage;
  const idStart = opts.idStart ?? 1;

  const walker = doc.createTreeWalker(root, SHOW_TEXT);
  const texts: Text[] = [];
  let n = walker.nextNode();
  while (n) {
    const text = (n as Text).data;
    if (!shouldSkipText(n as Text, ctx) && hasLetter(text) && !looksChinese(text)) texts.push(n as Text);
    n = walker.nextNode();
  }

  const seen = new WeakSet<Element>();
  const units: Unit[] = [];
  let truncated = false;
  for (const node of texts) {
    if (!node.parentElement) continue;
    const host = findHost(node, ctx);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    const segments = collectSegments(host, ctx);
    if (!segments.length) continue;
    if (units.length >= maxUnits) {
      truncated = true;
      break;
    }
    const fontSize = parseFloat(win.getComputedStyle(host).fontSize) || 16;
    units.push({ id: `u${idStart + units.length}`, el: host, kind: kindOf(host), segments, fontSize });
  }
  return { units, truncated };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test && npm run typecheck`
Expected: 全部 PASS。若 jsdom 对 `li` / `td` 的 `display` 返回空串，`BLOCK_TAGS` 兜底会把它当块级，测试仍应通过。

- [ ] **Step 5: 提交**

```bash
git add src/content/extract.ts tests
git commit -m "feat: 抽取翻译单元（分段、切长句、视口优先）"
```

---

### Task 4: 译文块插入与恢复（inject.ts + content.css）

**Files:**
- Create: `src/content/inject.ts`、`src/content/content.css`（替换 Task 1 的占位）
- Test: `tests/inject.test.ts`

**Interfaces:**
- Consumes: `Unit`（Task 3）、`DisplayMode`（Task 2）
- Produces: `Injector` 类：
  - `constructor(doc: Document)`
  - `addPlaceholder(unit: Unit): void`
  - `setTranslation(unitId: string, text: string): void`
  - `setError(unitId: string, message: string): void`
  - `setPending(unitId: string): void`
  - `applyDisplayMode(mode: DisplayMode): void`
  - `removeAll(): void`

- [ ] **Step 1: 写失败的测试**

```ts @file tests/inject.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Injector } from '../src/content/inject.ts';
import { extractUnits } from '../src/content/extract.ts';
import { createDom } from './helpers.ts';

test('段落：占位 → 译文 → 恢复后与原始 HTML 完全一致', () => {
  const { document } = createDom('<p>Hello world.</p>');
  const before = document.body.innerHTML;
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelectorAll('.bt-trans').length, 1);
  assert.equal(document.querySelector('.bt-trans')!.getAttribute('data-bt-state'), 'pending');
  injector.setTranslation(units[0]!.id, '你好，世界。');
  const block = document.querySelector('.bt-trans')!;
  assert.equal(block.textContent, '你好，世界。');
  assert.equal(block.getAttribute('data-bt-state'), 'done');
  injector.removeAll();
  assert.equal(document.body.innerHTML, before);
});

test('列表项用 child 模式，恢复后一致', () => {
  const { document } = createDom('<ul><li>Item one</li></ul>');
  const before = document.body.innerHTML;
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelector('li > .bt-trans') !== null, true);
  assert.equal(document.querySelector('li')!.classList.contains('bt-orig-host'), true);
  assert.equal(document.querySelector('li > span.bt-orig') === null, true);
  injector.setTranslation(units[0]!.id, '第一项');
  injector.removeAll();
  assert.equal(document.body.innerHTML, before);
});

test('恢复原文时保留页面在翻译期间加上的 class', () => {
  const { document } = createDom('<p>Hello world.</p>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  document.querySelector('p')!.classList.add('page-added');
  injector.removeAll();
  assert.equal(document.querySelector('p')!.className, 'page-added');
});

test('表格单元用 child 模式', () => {
  const { document } = createDom('<table><tr><td>Cell text</td></tr></table>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelector('td > .bt-trans') !== null, true);
});

test('多段译文用换行连接', () => {
  const { document } = createDom('<p>Line one<br>Line two</p>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  injector.setTranslation(units[0]!.id, '第一行\n第二行');
  assert.equal(document.querySelector('.bt-trans')!.textContent, '第一行\n第二行');
});

test('错误状态与重试回到占位', () => {
  const { document } = createDom('<p>Hello world.</p>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  injector.setError(units[0]!.id, '翻译失败 · 点击重试');
  assert.equal(document.querySelector('.bt-trans')!.getAttribute('data-bt-state'), 'error');
  injector.setPending(units[0]!.id);
  assert.equal(document.querySelector('.bt-trans')!.getAttribute('data-bt-state'), 'pending');
});

test('深色底容器里的译文块用深色主题，浅色底用浅色主题', () => {
  const dark = createDom('<div style="background-color: rgb(17, 17, 17)"><p>Hello world.</p></div>');
  const darkInjector = new Injector(dark.document);
  const darkUnits = extractUnits(dark.document.body).units;
  darkInjector.addPlaceholder(darkUnits[0]!);
  assert.equal(dark.document.querySelector('.bt-trans')!.getAttribute('data-bt-theme'), 'dark');

  const light = createDom('<div style="background-color: rgb(255, 255, 255)"><p>Hello world.</p></div>');
  const lightInjector = new Injector(light.document);
  const lightUnits = extractUnits(light.document.body).units;
  lightInjector.addPlaceholder(lightUnits[0]!);
  assert.equal(light.document.querySelector('.bt-trans')!.getAttribute('data-bt-theme'), 'light');
});

test('flex 容器的子项：译文放进子项内部，不给容器新增子项', () => {
  const { document } = createDom('<div class="row" style="display:flex"><div class="date">Nov 30</div><div class="title">Nvidia Expands</div></div>');
  const before = document.body.innerHTML;
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  assert.equal(units.length, 2);
  injector.addPlaceholder(units[0]!);
  injector.addPlaceholder(units[1]!);
  assert.equal(document.querySelector('.date > .bt-trans') !== null, true);
  assert.equal(document.querySelector('.title > .bt-trans') !== null, true);
  assert.equal(document.querySelectorAll('.row > div').length, 2);
  injector.removeAll();
  assert.equal(document.body.innerHTML, before);
});

test('宿主自身是 flex 容器、父级也是 flex：追加到宿主末尾，不包原始子节点', () => {
  const { document } = createDom('<div class="outer" style="display:flex"><div class="inner" style="display:flex">Some text here</div></div>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelector('.inner > .bt-trans') !== null, true);
  assert.equal(document.querySelector('.inner > span.bt-orig') === null, true);
  assert.equal(document.querySelector('.inner')!.classList.contains('bt-orig-host'), true);
  injector.removeAll();
  assert.equal(document.querySelectorAll('.bt-trans').length, 0);
});

test('display:flex 的 li：仍然用 child 模式，不在 ul 里插兄弟节点', () => {
  const { document } = createDom('<ul><li style="display:flex">Nav item</li></ul>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelector('li > .bt-trans') !== null, true);
  assert.equal(document.querySelectorAll('ul > li').length, 1);
  assert.equal(document.querySelectorAll('ul > .bt-trans').length, 0);
});

test('grid 容器的子项：译文放进子项内部', () => {
  const { document } = createDom('<div class="grid" style="display:grid"><div class="cell">Cell text</div></div>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelector('.cell > .bt-trans') !== null, true);
  assert.equal(document.querySelectorAll('.grid > div').length, 1);
});

test('重复 addPlaceholder 不重复插入', () => {
  const { document } = createDom('<p>Hello world.</p>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelectorAll('.bt-trans').length, 1);
});

test('仅译文模式切换', () => {
  const { document } = createDom('<p>Hello world.</p>');
  const injector = new Injector(document);
  injector.applyDisplayMode('translation-only');
  assert.equal(document.documentElement.classList.contains('bt-translation-only'), true);
  injector.applyDisplayMode('bilingual');
  assert.equal(document.documentElement.classList.contains('bt-translation-only'), false);
});

test('混合块：bt-wrap 宿主恢复后一致', () => {
  const { document } = createDom('<div>Intro text<p>Body text</p></div>');
  const before = document.body.innerHTML;
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  for (const u of units) injector.addPlaceholder(u);
  injector.removeAll();
  assert.equal(document.body.innerHTML, before);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示找不到 `../src/content/inject.ts`。

- [ ] **Step 3: 写实现**

```ts @file src/content/inject.ts
import type { DisplayMode } from '../shared/types.ts';
import type { Unit } from './extract.ts';

interface BlockRecord {
  block: HTMLDivElement;
  unit: Unit;
}

const INSIDE_TAGS = new Set(['LI', 'TD', 'TH', 'CAPTION', 'DT', 'DD', 'SUMMARY']);

function isFlexLike(display: string): boolean {
  return display === 'flex' || display === 'grid' || display === 'inline-flex' || display === 'inline-grid';
}

const SIZE_FACTOR: Record<Unit['kind'], number> = {
  heading: 0.9,
  paragraph: 0.95,
  'list-item': 0.95,
  quote: 0.92,
  cell: 0.95,
  caption: 0.9,
  other: 0.95,
};

export class Injector {
  private records = new Map<string, BlockRecord>();
  private marked = new Set<HTMLElement>();
  private canvas: CanvasRenderingContext2D | null | undefined;
  private doc: Document;

  constructor(doc: Document) {
    this.doc = doc;
  }

  addPlaceholder(unit: Unit): void {
    if (this.records.has(unit.id)) return;
    const block = this.doc.createElement('div');
    block.className = 'bt-trans';
    block.lang = 'zh-CN';
    block.dataset.btFor = unit.id;
    block.dataset.btKind = unit.kind;
    block.dataset.btLevel = unit.el.tagName;
    block.dataset.btTheme = this.themeFor(unit.el);
    block.style.setProperty('--bt-size', `${unit.fontSize * SIZE_FACTOR[unit.kind]}px`);
    this.showSkeleton(block);

    const host = unit.el;
    if (this.insertMode(host) === 'sibling') {
      this.marked.add(host);
      host.classList.add('bt-orig');
      host.insertAdjacentElement('afterend', block);
    } else {
      // 译文作为宿主的最后一个子节点：不在 ul/ol/table/flex/grid 里新增兄弟节点，
      // 也不把原子节点包一层（包一层会打断 li > a 这类直接子选择器）
      this.marked.add(host);
      host.classList.add('bt-orig-host');
      host.appendChild(block);
    }
    this.records.set(unit.id, { block, unit });
  }

  setTranslation(unitId: string, text: string): void {
    const rec = this.records.get(unitId);
    if (!rec) return;
    rec.block.dataset.btState = 'done';
    rec.block.textContent = text;
  }

  setError(unitId: string, message: string): void {
    const rec = this.records.get(unitId);
    if (!rec) return;
    rec.block.dataset.btState = 'error';
    rec.block.textContent = message;
  }

  setPending(unitId: string): void {
    const rec = this.records.get(unitId);
    if (!rec) return;
    this.showSkeleton(rec.block);
  }

  applyDisplayMode(mode: DisplayMode): void {
    this.doc.documentElement.classList.toggle('bt-translation-only', mode === 'translation-only');
  }

  removeAll(): void {
    for (const { block } of this.records.values()) block.remove();
    this.records.clear();
    const root = this.doc.body;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('.btx-wrap'))) {
      const parent = el.parentNode;
      if (!parent) continue;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      el.remove();
    }
    for (const el of this.marked) {
      el.classList.remove('bt-orig', 'bt-orig-host');
      // 只有我们加的类被摘掉后属性为空时才删属性，页面在翻译期间自己加的类要保留
      if (el.getAttribute('class') === '') el.removeAttribute('class');
    }
    this.marked.clear();
    this.doc.documentElement.classList.remove('bt-translation-only');
  }

  private showSkeleton(block: HTMLDivElement): void {
    block.dataset.btState = 'pending';
    block.textContent = '';
    const skel = this.doc.createElement('span');
    skel.className = 'bt-skel';
    skel.appendChild(this.doc.createElement('i'));
    skel.appendChild(this.doc.createElement('i'));
    block.appendChild(skel);
  }

  private themeFor(host: HTMLElement): 'light' | 'dark' {
    const win = this.doc.defaultView;
    if (!win) return 'light';
    let el: HTMLElement | null = host;
    while (el) {
      const rgba = this.parseColor(win.getComputedStyle(el).backgroundColor);
      if (rgba && rgba[3] > 0.5) {
        const luminance = (0.2126 * rgba[0] + 0.7152 * rgba[1] + 0.0722 * rgba[2]) / 255;
        return luminance < 0.4 ? 'dark' : 'light';
      }
      el = el.parentElement;
    }
    return 'light';
  }

  private parseColor(value: string): [number, number, number, number] | null {
    if (!value || value === 'transparent') return [0, 0, 0, 0];
    const match = value.match(/rgba?\(([^)]+)\)/);
    if (match) {
      const parts = match[1]!.split(',').map((s) => parseFloat(s));
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts.length > 3 ? (parts[3] ?? 1) : 1];
    }
    // oklch() / color(srgb ...) 等新语法：用 1x1 画布读回像素
    const ctx = this.colorCtx();
    if (!ctx) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000000';
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, (data[3] ?? 0) / 255];
  }

  private colorCtx(): CanvasRenderingContext2D | null {
    if (this.canvas === undefined) {
      const canvas = this.doc.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      this.canvas = canvas.getContext('2d', { willReadFrequently: true });
    }
    return this.canvas;
  }

  private insertMode(host: HTMLElement): 'sibling' | 'inside' {
    const win = this.doc.defaultView;
    // 这些标签的父容器只接受特定子节点，插兄弟节点会多出非法子节点
    if (INSIDE_TAGS.has(host.tagName)) return 'inside';
    const position = win?.getComputedStyle(host).position ?? '';
    // 绝对 / 固定定位的宿主：译文必须跟着它走，不能落到正常流里
    if (position === 'absolute' || position === 'fixed') return 'inside';
    const parent = host.parentElement;
    const parentDisplay = parent && win ? win.getComputedStyle(parent).display : '';
    // 父级是 flex / grid：作为兄弟节点插入会多出一个 flex / grid 项，把原布局挤坏
    return isFlexLike(parentDisplay) ? 'inside' : 'sibling';
  }
}
```

- [ ] **Step 4: 写样式**

```css @file src/content/content.css
.btx-wrap { all: unset; }

.bt-trans {
  all: unset;
  --bt-border: #c9ced4;
  --bt-fg: #1f2329;
  --bt-muted: #6b7280;
  --bt-danger: #c0392b;
  --bt-font: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei",
    "Noto Sans CJK SC", "Source Han Sans SC", sans-serif;
  display: block;
  box-sizing: border-box;
  max-width: 100%;
  margin: 6px 0 12px;
  padding: 6px 10px;
  border: 1px dashed var(--bt-border);
  border-radius: 0;
  background: transparent;
  color: var(--bt-fg);
  font-family: var(--bt-font);
  font-size: var(--bt-size, 15px);
  font-weight: 400;
  line-height: 1.6;
  text-align: left;
  white-space: pre-line;
  overflow-wrap: anywhere;
  line-break: strict;
  transition: opacity .18s ease, border-color .18s ease;
}

.bt-trans[data-bt-theme="dark"] {
  --bt-border: #4a5058;
  --bt-fg: #e3e5e8;
  --bt-muted: #9aa3ad;
  --bt-danger: #ff8a80;
}

.bt-trans[data-bt-kind="heading"] { font-weight: 700; }
.bt-trans[data-bt-kind="heading"]:not([data-bt-level="H1"]) { width: fit-content; }
.bt-trans[data-bt-kind="caption"] { color: var(--bt-muted); }

.bt-trans[data-bt-state="pending"] { border-style: dotted; }
.bt-trans[data-bt-state="error"] { color: var(--bt-danger); border-color: var(--bt-danger); cursor: pointer; }

.bt-skel { display: block; }
.bt-skel i {
  display: block;
  height: 13px;
  margin: 5px 0;
  border-radius: 6px;
  background: linear-gradient(90deg, rgba(127, 137, 148, .16) 25%, rgba(127, 137, 148, .32) 37%, rgba(127, 137, 148, .16) 63%);
  background-size: 400% 100%;
  animation: bt-shimmer 1.4s ease infinite;
}
.bt-skel i:last-child { width: 62%; }

@keyframes bt-shimmer {
  0% { background-position: 100% 50%; }
  100% { background-position: 0 50%; }
}

html.bt-translation-only .bt-orig { display: none !important; }
html.bt-translation-only .bt-orig-host > :not(.bt-trans) { display: none !important; }

@media (prefers-reduced-motion: reduce) {
  .bt-trans { transition: none; }
  .bt-skel i { animation: none; }
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `npm test && npm run typecheck`
Expected: 全部 PASS；恢复后 `innerHTML` 与原始完全一致。

- [ ] **Step 6: 提交**

```bash
git add src/content/inject.ts src/content/content.css tests/inject.test.ts
git commit -m "feat: 译文块插入、骨架、显示模式与恢复"
```

---

### Task 5: 分批（batcher.ts）

**Files:**
- Create: `src/content/batcher.ts`
- Test: `tests/batcher.test.ts`

**Interfaces:**
- Consumes: `LIMITS`（Task 2）
- Produces: `planBatches<T extends { text: string }>(items: T[]): T[][]`——首批 ≤ 3 条且 ≤ 300 字符，其后每批 ≤ 20 条且 ≤ 2000 字符；单条超限独占一批；顺序不变。

- [ ] **Step 1: 写失败的测试**

```ts @file tests/batcher.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBatches } from '../src/content/batcher.ts';

const item = (id: string, len: number) => ({ id, text: 'x'.repeat(len) });

test('短条目：首批 3 条，其余每批 20 条', () => {
  const items = Array.from({ length: 25 }, (_, i) => item(String(i), 10));
  const batches = planBatches(items);
  assert.deepEqual(batches.map((b) => b.length), [3, 20, 2]);
});

test('首批受 300 字符限制', () => {
  const items = Array.from({ length: 4 }, (_, i) => item(String(i), 200));
  const batches = planBatches(items);
  assert.deepEqual(batches.map((b) => b.length), [1, 3]);
});

test('后续批受 2000 字符限制', () => {
  const items = Array.from({ length: 6 }, (_, i) => item(String(i), 900));
  const batches = planBatches(items);
  assert.deepEqual(batches.map((b) => b.length), [1, 2, 2, 1]);
});

test('单条超长独占一批', () => {
  const batches = planBatches([item('a', 2500), item('b', 10)]);
  assert.deepEqual(batches.map((b) => b.map((i) => i.id)), [['a'], ['b']]);
});

test('顺序不变且不丢条目', () => {
  const items = Array.from({ length: 57 }, (_, i) => item(String(i), 30));
  const flat = planBatches(items).flat();
  assert.deepEqual(flat.map((i) => i.id), items.map((i) => i.id));
});

test('空输入返回空数组', () => {
  assert.deepEqual(planBatches([]), []);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示找不到 `../src/content/batcher.ts`。

- [ ] **Step 3: 写实现**

```ts @file src/content/batcher.ts
import { LIMITS } from '../shared/constants.ts';

export function planBatches<T extends { text: string }>(items: T[], firstBatch = true): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let chars = 0;
  let maxItems: number = firstBatch ? LIMITS.firstBatchItems : LIMITS.batchItems;
  let maxChars: number = firstBatch ? LIMITS.firstBatchChars : LIMITS.batchChars;
  const flush = () => {
    if (!cur.length) return;
    out.push(cur);
    cur = [];
    chars = 0;
    maxItems = LIMITS.batchItems;
    maxChars = LIMITS.batchChars;
  };
  for (const item of items) {
    if (cur.length && (cur.length >= maxItems || chars + item.text.length > maxChars)) flush();
    cur.push(item);
    chars += item.text.length;
  }
  flush();
  return out;
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test && npm run typecheck`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add src/content/batcher.ts tests/batcher.test.ts
git commit -m "feat: 分批（首批 3 条 / 300 字符，其后 20 条 / 2000 字符）"
```
---

### Task 6: 后台设置与用量（settings.ts、usage.ts）

**Files:**
- Create: `src/background/settings.ts`、`src/background/usage.ts`、`tests/fake-chrome.ts`
- Test: `tests/settings.test.ts`、`tests/usage.test.ts`

**Interfaces:**
- Consumes: `DEFAULT_SETTINGS`、`PRICES`（Task 2）、`Settings` / `PublicSettings`（Task 2）
- Produces:
  - `getSettings(): Promise<Settings>`、`getPublicSettings(): Promise<PublicSettings>`（不含 `apiKey` / `baseUrl`）、`saveSettings(patch: Partial<Settings>): Promise<Settings>`
  - `recordUsage(promptTokens: number, completionTokens: number, now?: Date): Promise<void>`
  - `getUsage(model: string, now?: Date): Promise<UsageRecord & { estimatedCost: number }>`
  - `estimateCost(model: string, promptTokens: number, completionTokens: number): number`
  - `installFakeChrome(): FakeStorage`（测试用假 `chrome.storage.local`）

- [ ] **Step 1: 写假 chrome 与失败的测试**

```ts @file tests/fake-chrome.ts
export interface FakeStorage {
  data: Map<string, unknown>;
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  clear(): Promise<void>;
}

export function installFakeChrome(): FakeStorage {
  const data = new Map<string, unknown>();
  const pick = (keys?: string | string[] | null): string[] => {
    if (keys === undefined || keys === null) return [...data.keys()];
    return Array.isArray(keys) ? keys : [keys];
  };
  const storage: FakeStorage = {
    data,
    async get(keys) {
      const out: Record<string, unknown> = {};
      for (const k of pick(keys)) if (data.has(k)) out[k] = data.get(k);
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data.set(k, v);
    },
    async remove(keys) {
      for (const k of pick(keys)) data.delete(k);
    },
    async clear() {
      data.clear();
    },
  };
  (globalThis as unknown as Record<string, unknown>).chrome = { storage: { local: storage } };
  return storage;
}
```

```ts @file tests/settings.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeProfile, getPublicSettings, getSettings, saveSettings } from '../src/background/settings.ts';
import { installFakeChrome } from './fake-chrome.ts';

test('默认值：一套 MiniMax 配置、M3.1-Flash、中等思考、并发 8', async () => {
  installFakeChrome();
  const s = await getSettings();
  assert.equal(s.profiles.length, 1);
  const p = activeProfile(s);
  assert.equal(p.protocol, 'openai');
  assert.equal(p.baseUrl, 'https://api.minimaxi.com/v1');
  assert.equal(p.model, 'MiniMax-M3.1-Flash');
  assert.equal(p.reasoningEffort, 'medium');
  assert.equal(s.concurrency, 8);
  assert.equal(s.displayMode, 'bilingual');
});

test('公开设置不含 Key，只带当前配置的摘要', async () => {
  installFakeChrome();
  await saveSettings({ profiles: [{ id: 'p1', label: 'x', protocol: 'openai', baseUrl: 'https://example.com/v1', apiKey: 'secret', model: 'm', reasoningEffort: 'medium' }], activeProfileId: 'p1' });
  const pub = await getPublicSettings();
  assert.equal('profiles' in pub, false);
  assert.equal(JSON.stringify(pub).includes('secret'), false);
  assert.equal(pub.hasApiKey, true);
  assert.deepEqual(pub.activeProfile, { label: 'x', protocol: 'openai', model: 'm' });
});

test('旧版单 Key 设置迁移成一套配置', async () => {
  const storage = installFakeChrome();
  await storage.set({
    settings: { apiKey: 'old-key', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', reasoningEffort: 'high' },
  });
  const s = await getSettings();
  const p = activeProfile(s);
  assert.equal(p.apiKey, 'old-key');
  assert.equal(p.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(p.model, 'deepseek-chat');
  assert.equal(p.reasoningEffort, 'high');
});

test('多套配置：保存后按 id 切换当前配置', async () => {
  installFakeChrome();
  await saveSettings({
    profiles: [
      { id: 'a', label: 'A', protocol: 'openai', baseUrl: 'https://a/v1', apiKey: 'ka', model: 'ma', reasoningEffort: 'medium' },
      { id: 'b', label: 'B', protocol: 'anthropic', baseUrl: 'https://b', apiKey: 'kb', model: 'mb', reasoningEffort: 'medium' },
    ],
    activeProfileId: 'b',
  });
  const s = await getSettings();
  assert.equal(activeProfile(s).label, 'B');
  assert.equal(activeProfile(s).protocol, 'anthropic');
});

test('activeProfileId 指向不存在的配置时回落到第一套', async () => {
  installFakeChrome();
  await saveSettings({ activeProfileId: 'missing' });
  const s = await getSettings();
  assert.equal(activeProfile(s).id, s.profiles[0]!.id);
});
```

```ts @file tests/usage.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateCost, getUsage, recordUsage } from '../src/background/usage.ts';
import { installFakeChrome } from './fake-chrome.ts';

const nov = new Date('2026-11-30T00:00:00Z');
const dec = new Date('2026-12-01T00:00:00Z');

test('按月累计并按价目表估算费用', async () => {
  installFakeChrome();
  await recordUsage(1_000_000, 1_000_000, nov);
  await recordUsage(500_000, 0, nov);
  const u = await getUsage('MiniMax-M3.1-Flash', nov);
  assert.equal(u.requests, 2);
  assert.equal(u.promptTokens, 1_500_000);
  assert.equal(u.completionTokens, 1_000_000);
  assert.ok(Math.abs(u.estimatedCost - (1.5 * 1.0 + 1.0 * 4.0)) < 1e-9);
});

test('跨月自动清零', async () => {
  installFakeChrome();
  await recordUsage(100, 100, nov);
  const u = await getUsage('MiniMax-M3.1-Flash', dec);
  assert.equal(u.requests, 0);
  assert.equal(u.promptTokens, 0);
});

test('未知模型费用为 0', () => {
  assert.equal(estimateCost('Unknown', 1_000_000, 1_000_000), 0);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示找不到 `../src/background/settings.ts` / `usage.ts`。

- [ ] **Step 3: 写实现**

```ts @file src/background/settings.ts
import { DEFAULT_SETTINGS, defaultProfile } from '../shared/constants.ts';
import type { ApiProfile, PublicSettings, ReasoningEffort, Settings } from '../shared/types.ts';

const KEY = 'settings';

interface LegacySettings {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
}

function migrate(raw: (Partial<Settings> & LegacySettings) | undefined): Settings {
  const merged: Settings = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  // 存量设置里没有 profiles 字段（单 Key 时代）才迁移
  if (!Array.isArray(raw?.profiles) || !raw.profiles.length) {
    // 旧版单 Key 设置迁移成一套配置
    const base = defaultProfile();
    merged.profiles = [
      {
        ...base,
        baseUrl: raw?.baseUrl ?? base.baseUrl,
        apiKey: raw?.apiKey ?? '',
        model: raw?.model ?? base.model,
        reasoningEffort: raw?.reasoningEffort ?? base.reasoningEffort,
      },
    ];
  }
  if (!merged.profiles.some((p) => p.id === merged.activeProfileId)) merged.activeProfileId = merged.profiles[0]!.id;
  return merged;
}

export function activeProfile(settings: Settings): ApiProfile {
  return settings.profiles.find((p) => p.id === settings.activeProfileId) ?? settings.profiles[0]!;
}

export async function getSettings(): Promise<Settings> {
  const raw = (await chrome.storage.local.get(KEY))[KEY] as (Partial<Settings> & LegacySettings) | undefined;
  return migrate(raw);
}

export async function getPublicSettings(): Promise<PublicSettings> {
  const settings = await getSettings();
  const profile = activeProfile(settings);
  return {
    displayMode: settings.displayMode,
    alwaysTranslateHosts: settings.alwaysTranslateHosts,
    disabledHosts: settings.disabledHosts,
    widgetPosition: settings.widgetPosition,
    concurrency: settings.concurrency,
    hasApiKey: profile.apiKey.trim().length > 0,
    activeProfile: { label: profile.label, protocol: profile.protocol, model: profile.model },
  };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ [KEY]: next });
  return getSettings();
}
```

```ts @file src/background/usage.ts
import { PRICES } from '../shared/constants.ts';

export interface UsageRecord {
  month: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
}

const KEY = 'usage';

function monthOf(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

let chain: Promise<void> = Promise.resolve();

function empty(month: string): UsageRecord {
  return { month, requests: 0, promptTokens: 0, completionTokens: 0 };
}

export function recordUsage(promptTokens: number, completionTokens: number, now: Date = new Date()): Promise<void> {
  // 并发批次同时返回时读-改-写会丢更新：串行化
  const run = chain.then(async () => {
    const month = monthOf(now);
    const cur = (await chrome.storage.local.get(KEY))[KEY] as UsageRecord | undefined;
    const base = cur && cur.month === month ? cur : empty(month);
    const next: UsageRecord = {
      month,
      requests: base.requests + 1,
      promptTokens: base.promptTokens + promptTokens,
      completionTokens: base.completionTokens + completionTokens,
    };
    await chrome.storage.local.set({ [KEY]: next });
  });
  chain = run.catch(() => {});
  return run;
}

export function estimateCost(model: string, promptTokens: number, completionTokens: number): number {
  const price = PRICES[model];
  if (!price) return 0;
  return (promptTokens / 1e6) * price.input + (completionTokens / 1e6) * price.output;
}

export async function getUsage(model: string, now: Date = new Date()): Promise<UsageRecord & { estimatedCost: number }> {
  const month = monthOf(now);
  const cur = (await chrome.storage.local.get(KEY))[KEY] as UsageRecord | undefined;
  const record = cur && cur.month === month ? cur : empty(month);
  return { ...record, estimatedCost: estimateCost(model, record.promptTokens, record.completionTokens) };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test && npm run typecheck`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add src/background/settings.ts src/background/usage.ts tests
git commit -m "feat: 后台设置读写与用量统计"
```

---

### Task 7: 翻译缓存（cache.ts）

**Files:**
- Create: `src/background/cache.ts`
- Test: `tests/cache.test.ts`

**Interfaces:**
- Consumes: `LIMITS.cacheMaxEntries`（Task 2）
- Produces:
  - `StorageLike { get(keys?): Promise<Record<string, unknown>>; set(items): Promise<void>; remove(keys): Promise<void> }`（`chrome.storage.local` 天然满足）
  - `TranslationCache`：`constructor(storage: StorageLike, maxEntries?: number, now?: () => number)`、`static key(hash): string`、`getMany(hashes: string[]): Promise<Map<string, string>>`、`setMany(entries: Map<string, string>): Promise<void>`、`size(): Promise<number>`、`clear(): Promise<void>`

- [ ] **Step 1: 写失败的测试**

```ts @file tests/cache.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TranslationCache } from '../src/background/cache.ts';
import { installFakeChrome } from './fake-chrome.ts';

test('写入后命中，未写入的不命中', async () => {
  const cache = new TranslationCache(installFakeChrome());
  await cache.setMany(new Map([['h1', '译文一']]));
  const hit = await cache.getMany(['h1', 'h2']);
  assert.equal(hit.get('h1'), '译文一');
  assert.equal(hit.has('h2'), false);
});

test('重复写入覆盖且不重复计数', async () => {
  const cache = new TranslationCache(installFakeChrome());
  await cache.setMany(new Map([['h1', 'a']]));
  await cache.setMany(new Map([['h1', 'b'], ['h2', 'c']]));
  assert.equal(await cache.size(), 2);
  assert.equal((await cache.getMany(['h1'])).get('h1'), 'b');
});

test('超上限淘汰最旧的 20%', async () => {
  let t = 0;
  const cache = new TranslationCache(installFakeChrome(), 5, () => ++t);
  for (let i = 0; i < 6; i++) await cache.setMany(new Map([[`h${i}`, `t${i}`]]));
  const hit = await cache.getMany(['h0', 'h1', 'h2', 'h5']);
  assert.equal(hit.has('h0'), false);
  assert.equal(hit.has('h1'), false);
  assert.equal(hit.get('h2'), 't2');
  assert.equal(hit.get('h5'), 't5');
});

test('clear 只清缓存键，不动设置与用量', async () => {
  const storage = installFakeChrome();
  await storage.set({ settings: { apiKey: 'k' }, usage: { requests: 1 } });
  const cache = new TranslationCache(storage);
  await cache.setMany(new Map([['h1', 'a']]));
  await cache.clear();
  assert.equal(await cache.size(), 0);
  assert.equal(storage.data.has('settings'), true);
  assert.equal(storage.data.has('usage'), true);
});

test('空输入不碰存储', async () => {
  const cache = new TranslationCache(installFakeChrome());
  assert.equal((await cache.getMany([])).size, 0);
  await cache.setMany(new Map());
  assert.equal(await cache.size(), 0);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示找不到 `../src/background/cache.ts`。

- [ ] **Step 3: 写实现**

```ts @file src/background/cache.ts
import { LIMITS } from '../shared/constants.ts';

export interface StorageLike {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

interface Entry {
  t: string;
  at: number;
}

const PREFIX = 'c:';

export class TranslationCache {
  private storage: StorageLike;
  private maxEntries: number;
  private now: () => number;

  constructor(storage: StorageLike, maxEntries: number = LIMITS.cacheMaxEntries, now: () => number = Date.now) {
    this.storage = storage;
    this.maxEntries = maxEntries;
    this.now = now;
  }

  static key(hash: string): string {
    return `${PREFIX}${hash}`;
  }

  async getMany(hashes: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!hashes.length) return out;
    const keys = hashes.map(TranslationCache.key);
    const raw = await this.storage.get(keys);
    hashes.forEach((hash, i) => {
      const entry = raw[keys[i]!] as Entry | undefined;
      if (entry && typeof entry.t === 'string') out.set(hash, entry.t);
    });
    return out;
  }

  async setMany(entries: Map<string, string>): Promise<void> {
    if (!entries.size) return;
    const keys = [...entries.keys()].map(TranslationCache.key);
    const at = this.now();
    const payload: Record<string, Entry> = {};
    let i = 0;
    for (const [, text] of entries) payload[keys[i++]!] = { t: text, at };
    try {
      await this.storage.set(payload);
    } catch {
      // 配额满：先淘汰最旧的一批再试一次，仍失败就放弃缓存
      await this.evict();
      try {
        await this.storage.set(payload);
      } catch {
        return;
      }
    }
    if ((await this.countEntries()) > this.maxEntries) await this.evict();
  }

  async size(): Promise<number> {
    return this.countEntries();
  }

  async clear(): Promise<void> {
    const all = await this.storage.get(null);
    const keys = Object.keys(all).filter((k) => k.startsWith(PREFIX));
    if (keys.length) await this.storage.remove(keys);
  }

  private async countEntries(): Promise<number> {
    const all = await this.storage.get(null);
    return Object.keys(all).filter((k) => k.startsWith(PREFIX)).length;
  }

  private async evict(): Promise<void> {
    const all = await this.storage.get(null);
    const entries = Object.entries(all)
      .filter(([k]) => k.startsWith(PREFIX))
      .map(([k, v]) => ({ k, at: (v as Entry).at ?? 0 }))
      .sort((a, b) => a.at - b.at);
    const drop = Math.ceil(entries.length * 0.2);
    if (drop > 0) await this.storage.remove(entries.slice(0, drop).map((e) => e.k));
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test && npm run typecheck`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add src/background/cache.ts tests/cache.test.ts
git commit -m "feat: 翻译缓存（命中、覆盖、上限淘汰）"
```

---

### Task 8: 翻译管线（queue.ts、translator.ts）

**Files:**
- Create: `src/background/queue.ts`、`src/background/translator.ts`
- Test: `tests/queue.test.ts`、`tests/translator.test.ts`

**Interfaces:**
- Consumes: `LIMITS`、`SYSTEM_PROMPT`、`TARGET_LANG`、`sha256Hex`（Task 2）、`planBatches`（Task 5）、`TranslationCache`（Task 7）、`recordUsage`（Task 6）、`Settings` / `TranslateItem` / `TranslateResponse` / `TranslateErrorCode` / `ReasoningEffort`（Task 2）
- Produces:
  - `TaskQueue { constructor(concurrency: number); run<T>(task: () => Promise<T>): Promise<T> }`
  - `TranslatorDeps { fetch; getSettings; cache; queue; sleep; now?; recordUsage? }`
  - `translateItems(items: TranslateItem[], deps: TranslatorDeps): Promise<TranslateResponse>`
  - `testConnection(deps): Promise<{ ok: boolean; message: string; latencyMs: number }>`
  - `thinkingParams(model: string, effort: ReasoningEffort): Record<string, unknown>`
  - `buildRequestBody(texts: string[], settings: Settings, thinking: Record<string, unknown>): Record<string, unknown>`
  - `parseTranslations(content: unknown): string[] | null`
  - `mapBaseResp(code: number, msg: string | undefined, hadThinking: boolean): Error`
  - `resetTranslatorState(): void`（清空「该模型不支持思考参数」的记忆，测试用）

- [ ] **Step 1: 写失败的测试**

```ts @file tests/queue.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskQueue } from '../src/background/queue.ts';

test('并发不超过上限', async () => {
  const queue = new TaskQueue(2);
  let active = 0;
  let max = 0;
  const task = () =>
    queue.run(async () => {
      active++;
      max = Math.max(max, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
    });
  await Promise.all([task(), task(), task(), task()]);
  assert.equal(max, 2);
});

test('setConcurrency 立即生效', async () => {
  const queue = new TaskQueue(1);
  let active = 0;
  let max = 0;
  const task = () =>
    queue.run(async () => {
      active++;
      max = Math.max(max, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
    });
  const first = task();
  queue.setConcurrency(3);
  await Promise.all([first, task(), task()]);
  assert.equal(max, 3);
});

test('onRateLimit 临时减半，冷却后恢复', async () => {
  const queue = new TaskQueue(4, 100);
  queue.onRateLimit();
  let active = 0;
  let max = 0;
  const task = () =>
    queue.run(async () => {
      active++;
      max = Math.max(max, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
    });
  await Promise.all([task(), task(), task(), task()]);
  assert.equal(max, 2);
  await new Promise((resolve) => setTimeout(resolve, 140));
  max = 0;
  await Promise.all([task(), task(), task(), task()]);
  assert.equal(max, 4);
});

test('任务抛错不阻塞队列', async () => {
  const queue = new TaskQueue(1);
  await assert.rejects(queue.run(async () => { throw new Error('boom'); }));
  assert.equal(await queue.run(async () => 42), 42);
});
```

```ts @file tests/translator.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRequestBody,
  parseTranslations,
  resetTranslatorState,
  testConnection,
  thinkingParams,
  translateItems,
} from '../src/background/translator.ts';
import { TranslationCache } from '../src/background/cache.ts';
import { TaskQueue } from '../src/background/queue.ts';
import { DEFAULT_SETTINGS, defaultProfile } from '../src/shared/constants.ts';
import type { ApiProfile, Settings, TranslateItem } from '../src/shared/types.ts';
import { installFakeChrome } from './fake-chrome.ts';

type FetchMock = (url: string, init: RequestInit) => Promise<Response>;

function okResponse(texts: string[]): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(texts) } }],
      usage: { prompt_tokens: 10, completion_tokens: 20 },
      base_resp: { status_code: 0, status_msg: 'success' },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function baseResp(code: number, msg = 'err'): Response {
  return new Response(JSON.stringify({ base_resp: { status_code: code, status_msg: msg } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function anthropicResponse(texts: string[]): Response {
  return new Response(
    JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(texts) }], usage: { input_tokens: 5, output_tokens: 6 } }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function makeQueue(): TaskQueue & { rateLimitCalls: number } {
  const queue = new TaskQueue(2, 50) as TaskQueue & { rateLimitCalls: number };
  queue.rateLimitCalls = 0;
  const base = queue.onRateLimit.bind(queue);
  queue.onRateLimit = () => {
    queue.rateLimitCalls++;
    base();
  };
  return queue;
}

function makeDeps(profile: Partial<ApiProfile>, fetchMock: FetchMock) {
  const p: ApiProfile = { ...defaultProfile(), apiKey: 'k', ...profile };
  const settings: Settings = { ...DEFAULT_SETTINGS, profiles: [p], activeProfileId: p.id };
  return {
    fetch: ((url: string, init: RequestInit) => fetchMock(url, init)) as unknown as typeof fetch,
    getSettings: async (): Promise<Settings> => settings,
    cache: new TranslationCache(installFakeChrome()),
    queue: makeQueue(),
    sleep: async () => {},
    recordUsage: async () => {},
  };
}

function textsOf(init: RequestInit): string[] {
  const body = JSON.parse(String(init.body)) as { messages: Array<{ content: string }> };
  return JSON.parse(body.messages[body.messages.length - 1]!.content) as string[];
}

test('正常返回：按 id 对齐，二次调用命中缓存不再请求', async () => {
  resetTranslatorState();
  const calls: string[][] = [];
  const deps = makeDeps({}, async (_url, init) => {
    const texts = textsOf(init);
    calls.push(texts);
    return okResponse(texts.map((t) => `译:${t}`));
  });
  const items: TranslateItem[] = [{ id: 'a', text: 'one' }, { id: 'b', text: 'two' }];
  const res = await translateItems(items, deps);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual([...res.results].sort((x, y) => x.id.localeCompare(y.id)), [
      { id: 'a', text: '译:one' },
      { id: 'b', text: '译:two' },
    ]);
    assert.deepEqual(res.failed, []);
  }
  await translateItems([{ id: 'a', text: 'one' }], deps);
  assert.equal(calls.length, 1);
});

test('思考参数只对 MiniMax M3 / M3.1 生效', () => {
  resetTranslatorState();
  assert.deepEqual(thinkingParams('MiniMax-M3.1-Flash', 'max'), { reasoning_effort: 'max' });
  assert.deepEqual(thinkingParams('MiniMax-M3.1-Flash', 'low'), { reasoning_effort: 'low' });
  assert.deepEqual(thinkingParams('MiniMax-M3', 'off'), { thinking: { type: 'disabled' } });
  assert.deepEqual(thinkingParams('MiniMax-M3', 'max'), { thinking: { type: 'adaptive' } });
  assert.deepEqual(thinkingParams('deepseek-chat', 'max'), {});
  assert.deepEqual(thinkingParams('Other-Model', 'max'), {});
});

test('请求体：模型、系统提示词、用户 JSON、思考参数', () => {
  const body = buildRequestBody(['x'], { ...defaultProfile(), apiKey: 'k' }, { reasoning_effort: 'max' });
  assert.equal(body.model, 'MiniMax-M3.1-Flash');
  assert.equal(body.reasoning_effort, 'max');
  assert.equal(body.stream, false);
  const messages = body.messages as Array<{ role: string; content: string }>;
  assert.equal(messages[0]!.role, 'system');
  assert.equal(messages[1]!.content, '["x"]');
});

test('解析：代码块包裹、前后有废话、对象形式', () => {
  assert.deepEqual(parseTranslations('```json\n["a","b"]\n```'), ['a', 'b']);
  assert.deepEqual(parseTranslations('好的：["a","b"]，完成。'), ['a', 'b']);
  assert.deepEqual(parseTranslations('[{"text":"a"}]'), ['a']);
  assert.equal(parseTranslations('not json'), null);
  assert.equal(parseTranslations('["a", 1]'), null);
  assert.equal(parseTranslations(42), null);
});

test('Anthropic 协议：走 /v1/messages，用 x-api-key，按文本块解析', async () => {
  resetTranslatorState();
  const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const deps = makeDeps({ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' }, async (url, init) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return anthropicResponse(textsOf(init).map((t) => `译:${t}`));
  });
  const res = await translateItems([{ id: 'a', text: 'one' }], deps);
  assert.equal(res.ok, true);
  if (res.ok) assert.deepEqual(res.results, [{ id: 'a', text: '译:one' }]);
  assert.equal(calls[0]!.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0]!.headers['x-api-key'], 'k');
  assert.equal(calls[0]!.headers['anthropic-version'], '2023-06-01');
  assert.equal(calls[0]!.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(calls[0]!.body.model, 'claude-sonnet-4-5');
  assert.equal('thinking' in calls[0]!.body, false);
});

test('Anthropic 协议：401 映射为 auth', async () => {
  resetTranslatorState();
  const deps = makeDeps({ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com' }, async () => new Response('{}', { status: 401 }));
  const res = await translateItems([{ id: 'a', text: '1' }], deps);
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.error.code, 'auth');
});

test('长度不一致：重试一次后拆半', async () => {
  resetTranslatorState();
  const deps = makeDeps({}, async (_url, init) => {
    const texts = textsOf(init);
    if (texts.length > 1) return okResponse(['only-one']);
    return okResponse([`译:${texts[0]}`]);
  });
  const res = await translateItems([{ id: 'a', text: '1' }, { id: 'b', text: '2' }], deps);
  assert.equal(res.ok, true);
  if (res.ok) assert.deepEqual(res.results.map((r) => r.text).sort(), ['译:1', '译:2']);
});

test('一条敏感内容只失败它自己，同批其它条目照常翻译', async () => {
  resetTranslatorState();
  const deps = makeDeps({}, async (_url, init) => {
    const texts = textsOf(init);
    if (texts.includes('BAD')) return baseResp(1026, 'sensitive');
    return okResponse(texts.map((t) => `译:${t}`));
  });
  const res = await translateItems([{ id: 'a', text: 'BAD' }, { id: 'b', text: 'good1' }, { id: 'c', text: 'good2' }], deps);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.results.map((r) => r.id).sort(), ['b', 'c']);
    assert.deepEqual(res.failed.map((f) => f.id), ['a']);
    assert.equal(res.failed[0]!.error.code, 'sensitive');
  }
});

test('单条仍失败：进入 failed，错误码 format', async () => {
  resetTranslatorState();
  const deps = makeDeps({}, async () => okResponse(['x', 'y']));
  const res = await translateItems([{ id: 'a', text: '1' }], deps);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0]!.error.code, 'format');
  }
});

test('401 → 致命错误 auth', async () => {
  resetTranslatorState();
  const deps = makeDeps({}, async () => new Response('{}', { status: 401 }));
  const res = await translateItems([{ id: 'a', text: '1' }], deps);
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.error.code, 'auth');
});

test('429：退避重试 3 次后该批失败，并触发限流减半', async () => {
  resetTranslatorState();
  let n = 0;
  const deps = makeDeps({}, async () => {
    n++;
    return new Response('{}', { status: 429 });
  });
  const res = await translateItems([{ id: 'a', text: '1' }], deps);
  assert.equal(n, 4);
  assert.equal(res.ok, true);
  if (res.ok) assert.equal(res.failed[0]!.error.code, 'rate-limit');
  assert.equal(deps.queue.rateLimitCalls, 3);
});

test('200 但 base_resp 1008 → 致命错误 balance', async () => {
  resetTranslatorState();
  const deps = makeDeps({}, async () => baseResp(1008));
  const res = await translateItems([{ id: 'a', text: '1' }], deps);
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.error.code, 'balance');
});

test('2013 + 思考参数：去掉参数重试一次并记住', async () => {
  resetTranslatorState();
  const bodies: Array<Record<string, unknown>> = [];
  const deps = makeDeps({}, async (_url, init) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    bodies.push(body);
    if ('reasoning_effort' in body) return baseResp(2013, 'bad param');
    return okResponse(textsOf(init).map((t) => `译:${t}`));
  });
  const res = await translateItems([{ id: 'a', text: '1' }], deps);
  assert.equal(res.ok, true);
  assert.equal(bodies.length, 2);
  assert.equal('reasoning_effort' in bodies[0]!, true);
  assert.equal('reasoning_effort' in bodies[1]!, false);
  assert.deepEqual(thinkingParams('MiniMax-M3.1-Flash', 'max'), {});
});

test('未设置 Key：不发请求', async () => {
  resetTranslatorState();
  const deps = makeDeps({ apiKey: '' }, async () => {
    throw new Error('should not fetch');
  });
  const res = await translateItems([{ id: 'a', text: '1' }], deps);
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.error.code, 'no-key');
});

test('testConnection：成功时返回连接成功', async () => {
  resetTranslatorState();
  const deps = makeDeps({}, async (_url, init) => okResponse(textsOf(init)));
  const r = await testConnection(deps);
  assert.equal(r.ok, true);
  assert.match(r.message, /连接成功/);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示找不到 `../src/background/queue.ts` / `translator.ts`。

- [ ] **Step 3: 写队列实现**

```ts @file src/background/queue.ts
export class TaskQueue {
  private active = 0;
  private reserved = 0;
  private waiting: Array<() => void> = [];
  private base: number;
  private limit: number;
  private cooldownMs: number;
  private restoreTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(concurrency: number, cooldownMs = 20_000) {
    this.base = Math.max(1, Math.floor(concurrency));
    this.limit = this.base;
    this.cooldownMs = cooldownMs;
  }

  setConcurrency(concurrency: number): void {
    this.base = Math.max(1, Math.floor(concurrency));
    this.limit = this.base;
    this.pump();
  }

  onRateLimit(): void {
    this.limit = Math.max(1, Math.floor(this.limit / 2));
    if (this.restoreTimer) clearTimeout(this.restoreTimer);
    this.restoreTimer = setTimeout(() => {
      this.limit = this.base;
      this.restoreTimer = null;
      this.pump();
    }, this.cooldownMs);
    (this.restoreTimer as unknown as { unref?: () => void }).unref?.();
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    let waited = false;
    if (this.active + this.reserved >= this.limit) {
      waited = true;
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    if (waited) this.reserved--;
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.pump();
    }
  }

  private pump(): void {
    while (this.active + this.reserved < this.limit && this.waiting.length) {
      const next = this.waiting.shift();
      if (!next) break;
      this.reserved++;
      next();
    }
  }
}
```

- [ ] **Step 4: 写翻译管线实现**

```ts @file src/background/translator.ts
import { LIMITS, SYSTEM_PROMPT, TARGET_LANG } from '../shared/constants.ts';
import { sha256Hex } from '../shared/hash.ts';
import type {
  ApiProfile,
  FailedItem,
  ReasoningEffort,
  Settings,
  TranslateErrorCode,
  TranslateItem,
  TranslateResponse,
  TranslateResult,
} from '../shared/types.ts';
import { planBatches } from '../content/batcher.ts';
import { TranslationCache } from './cache.ts';
import { TaskQueue } from './queue.ts';
import { activeProfile } from './settings.ts';
import { recordUsage as defaultRecordUsage } from './usage.ts';

export class FatalError extends Error {
  code: TranslateErrorCode;

  constructor(code: TranslateErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export class RetryableError extends Error {
  code: TranslateErrorCode;

  constructor(code: TranslateErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export class SplitError extends Error {
  code: TranslateErrorCode;

  constructor(code: TranslateErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface TranslatorDeps {
  fetch: typeof fetch;
  getSettings: () => Promise<Settings>;
  cache: TranslationCache;
  queue: TaskQueue;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  recordUsage?: (promptTokens: number, completionTokens: number) => Promise<void>;
}

const unsupportedThinking = new Set<string>();

export function resetTranslatorState(): void {
  unsupportedThinking.clear();
}

// 思考参数只对 MiniMax M3 / M3.1 生效；其它厂商的模型一律不传
export function thinkingParams(model: string, effort: ReasoningEffort): Record<string, unknown> {
  if (unsupportedThinking.has(model)) return {};
  if (/m3\.1/i.test(model)) return { reasoning_effort: effort === 'off' ? 'low' : effort };
  if (/(^|[-_])m3$/i.test(model)) return { thinking: { type: effort === 'off' ? 'disabled' : 'adaptive' } };
  return {};
}

export function buildRequestBody(texts: string[], profile: ApiProfile, thinking: Record<string, unknown>): Record<string, unknown> {
  return {
    model: profile.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify(texts) },
    ],
    stream: false,
    max_completion_tokens: 32768,
    ...thinking,
  };
}

export function parseTranslations(content: unknown): string[] | null {
  if (typeof content !== 'string') return null;
  let text = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item === 'string') out.push(item);
    else if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
      out.push((item as { text: string }).text);
    } else return null;
  }
  return out;
}

export function mapBaseResp(code: number, msg: string | undefined, hadThinking: boolean): Error {
  const detail = msg || `错误码 ${code}`;
  switch (code) {
    case 1002:
    case 2045:
    case 2062:
      return new RetryableError('rate-limit', '请求过于频繁，请稍后重试');
    case 1004:
    case 2049:
      return new FatalError('auth', 'API Key 无效');
    case 1008:
    case 2053:
    case 2067:
      return new FatalError('balance', '账户余额不足');
    case 2022:
    case 2061:
    case 2068:
    case 2069:
      return new FatalError('model', '模型不可用，请在设置里更换模型');
    case 1026:
    case 1027:
      return new SplitError('sensitive', '内容无法翻译');
    case 2013:
      return hadThinking ? new SplitError('format', detail) : new FatalError('unknown', `参数错误：${detail}`);
    case 1000:
    case 1001:
    case 1024:
    case 1033:
    case 2064:
    case 2066:
      return new RetryableError('network', '服务暂时不可用，请稍后重试');
    default:
      return new RetryableError('network', detail);
  }
}

async function postJson(url: string, init: RequestInit, deps: TranslatorDeps): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIMITS.requestTimeoutMs);
  try {
    return await deps.fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface ChatResponse {
  base_resp?: { status_code?: number; status_msg?: string };
  choices?: Array<{ message?: { content?: unknown } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

async function callOpenAI(texts: string[], profile: ApiProfile, deps: TranslatorDeps, allowThinking: boolean, record: boolean): Promise<string[]> {
  const thinking = allowThinking ? thinkingParams(profile.model, profile.reasoningEffort) : {};
  const hadThinking = Object.keys(thinking).length > 0;
  const res = await postJson(
    `${profile.baseUrl.replace(/\/+$/, '')}/chat/completions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${profile.apiKey}` },
      body: JSON.stringify(buildRequestBody(texts, profile, thinking)),
    },
    deps,
  );
  if (res.status === 401 || res.status === 403) throw new FatalError('auth', 'API Key 无效');
  if (res.status === 429) throw new RetryableError('rate-limit', '请求过于频繁，请稍后重试');
  if (!res.ok) throw new RetryableError('network', `服务暂时不可用（HTTP ${res.status}）`);

  const json = (await res.json()) as ChatResponse;
  const code = json.base_resp?.status_code ?? 0;
  if (code !== 0) {
    if (code === 2013 && hadThinking) {
      unsupportedThinking.add(profile.model);
      return callOpenAI(texts, profile, deps, false, record);
    }
    throw mapBaseResp(code, json.base_resp?.status_msg, hadThinking);
  }
  const parsed = parseTranslations(json.choices?.[0]?.message?.content);
  if (!parsed || parsed.length !== texts.length) throw new SplitError('format', '模型返回格式不正确');
  if (record) {
    const record_ = deps.recordUsage ?? defaultRecordUsage;
    await record_(json.usage?.prompt_tokens ?? 0, json.usage?.completion_tokens ?? 0);
  }
  return parsed;
}

interface AnthropicResponse {
  content?: Array<{ type?: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
  error?: { type?: string; message?: string };
}

function mapAnthropicError(type: string | undefined, message: string | undefined): Error {
  switch (type) {
    case 'authentication_error':
    case 'permission_error':
      return new FatalError('auth', 'API Key 无效或无权限');
    case 'rate_limit_error':
      return new RetryableError('rate-limit', '请求过于频繁，请稍后重试');
    case 'overloaded_error':
      return new RetryableError('network', '服务繁忙，请稍后重试');
    case 'invalid_request_error':
      return new SplitError('format', message ?? '请求参数错误');
    default:
      return new RetryableError('network', message ?? '服务暂时不可用，请稍后重试');
  }
}

function anthropicUrl(baseUrl: string, path: string): string {
  const root = baseUrl.replace(/\/+$/, '');
  return root.endsWith('/v1') ? `${root}${path}` : `${root}/v1${path}`;
}

async function callAnthropic(texts: string[], profile: ApiProfile, deps: TranslatorDeps, record: boolean): Promise<string[]> {
  const res = await postJson(
    anthropicUrl(profile.baseUrl, '/messages'),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': profile.apiKey,
        'anthropic-version': '2023-06-01',
        // 浏览器 / 扩展环境直连 Anthropic 协议端点必须带这个头
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: profile.model,
        max_tokens: 32768,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: JSON.stringify(texts) }],
      }),
    },
    deps,
  );
  if (res.status === 401 || res.status === 403) throw new FatalError('auth', 'API Key 无效或无权限');
  if (res.status === 429) throw new RetryableError('rate-limit', '请求过于频繁，请稍后重试');
  if (res.status === 400) throw new SplitError('format', '请求参数错误');
  if (res.status === 529) throw new RetryableError('network', '服务繁忙，请稍后重试');
  if (!res.ok) throw new RetryableError('network', `服务暂时不可用（HTTP ${res.status}）`);

  const json = (await res.json()) as AnthropicResponse;
  if (json.error) throw mapAnthropicError(json.error.type, json.error.message);
  const text = (json.content ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('');
  const parsed = parseTranslations(text);
  if (!parsed || parsed.length !== texts.length) throw new SplitError('format', '模型返回格式不正确');
  if (record) {
    const record_ = deps.recordUsage ?? defaultRecordUsage;
    await record_(json.usage?.input_tokens ?? 0, json.usage?.output_tokens ?? 0);
  }
  return parsed;
}

async function callModel(texts: string[], settings: Settings, deps: TranslatorDeps, allowThinking = true, record = true): Promise<string[]> {
  const profile = activeProfile(settings);
  if (!profile.apiKey.trim()) throw new FatalError('no-key', '未设置 API Key');
  return profile.protocol === 'anthropic'
    ? callAnthropic(texts, profile, deps, record)
    : callOpenAI(texts, profile, deps, allowThinking, record);
}

async function attemptWithRetries(items: TranslateItem[], settings: Settings, deps: TranslatorDeps): Promise<TranslateResult[]> {
  let attempt = 0;
  for (;;) {
    try {
      const texts = await callModel(items.map((i) => i.text), settings, deps);
      return items.map((item, i) => ({ id: item.id, text: texts[i]! }));
    } catch (e) {
      if (e instanceof FatalError) throw e;
      if (e instanceof SplitError) {
        if (e.code === 'format' && attempt < 1) {
          attempt++;
          continue;
        }
        throw e;
      }
      if (e instanceof RetryableError && attempt < LIMITS.maxRetries) {
        if (e.code === 'rate-limit') deps.queue.onRateLimit();
        await deps.sleep(LIMITS.backoffMs[attempt]!);
        attempt++;
        continue;
      }
      throw e;
    }
  }
}

interface BatchOutcome {
  results: TranslateResult[];
  failed: FailedItem[];
}

function describeError(e: unknown): { code: TranslateErrorCode; message: string } {
  const known = e instanceof RetryableError || e instanceof SplitError;
  const code: TranslateErrorCode = known ? e.code : 'unknown';
  const message = known ? e.message : '翻译失败';
  if (!known) console.warn('[bilingual-translate] 未预期错误', e);
  return { code, message };
}

async function translateBatch(items: TranslateItem[], settings: Settings, deps: TranslatorDeps): Promise<BatchOutcome> {
  try {
    return { results: await attemptWithRetries(items, settings, deps), failed: [] };
  } catch (e) {
    if (e instanceof FatalError) throw e;
    if (e instanceof SplitError && items.length > 1) {
      const mid = Math.ceil(items.length / 2);
      const [left, right] = await Promise.all([
        translateBatch(items.slice(0, mid), settings, deps),
        translateBatch(items.slice(mid), settings, deps),
      ]);
      return { results: [...left.results, ...right.results], failed: [...left.failed, ...right.failed] };
    }
    // 叶子失败只标这一条，不连坐同批其它条目
    const error = describeError(e);
    return { results: [], failed: items.map((item) => ({ id: item.id, error })) };
  }
}

interface Miss {
  item: TranslateItem;
  hash: string;
  text: string;
}

export async function translateItems(items: TranslateItem[], deps: TranslatorDeps): Promise<TranslateResponse> {
  const settings = await deps.getSettings();
  const profile = activeProfile(settings);
  if (!profile.apiKey.trim()) return { ok: false, error: { code: 'no-key', message: '未设置 API Key' } };
  if (!items.length) return { ok: true, results: [], failed: [] };

  const hashes = await Promise.all(
    items.map((it) => sha256Hex(`${profile.protocol}\u0000${profile.model}\u0000${profile.reasoningEffort}\u0000${TARGET_LANG}\u0000${it.text}`)),
  );
  const cached = await deps.cache.getMany(hashes);
  const results: TranslateResult[] = [];
  const misses: Miss[] = [];
  items.forEach((item, i) => {
    const hit = cached.get(hashes[i]!);
    if (hit !== undefined) results.push({ id: item.id, text: hit });
    else misses.push({ item, hash: hashes[i]!, text: item.text });
  });
  if (!misses.length) return { ok: true, results, failed: [] };

  const batches = planBatches(misses, false);
  const failed: FailedItem[] = [];
  const fresh = new Map<string, string>();
  const fatals: Array<{ code: TranslateErrorCode; message: string }> = [];

  const jobs = batches.map((batch) =>
    deps.queue.run(async () => {
      if (fatals.length) return;
      const hashById = new Map(batch.map((m) => [m.item.id, m.hash]));
      try {
        const out = await translateBatch(batch.map((m) => m.item), settings, deps);
        for (const r of out.results) {
          results.push(r);
          const hash = hashById.get(r.id);
          if (hash) fresh.set(hash, r.text);
        }
        for (const f of out.failed) failed.push(f);
      } catch (e) {
        if (e instanceof FatalError) {
          fatals.push({ code: e.code, message: e.message });
          return;
        }
        const error = describeError(e);
        for (const m of batch) failed.push({ id: m.item.id, error });
      }
    }),
  );
  await Promise.all(jobs);
  if (fatals.length) return { ok: false, error: fatals[0]! };
  if (fresh.size) {
    // 缓存写失败（配额满等）不应把已经拿到的译文变成整页失败
    try {
      await deps.cache.setMany(fresh);
    } catch (e) {
      console.warn('[bilingual-translate] 缓存写入失败', e);
    }
  }
  return { ok: true, results, failed };
}

export async function testConnection(deps: TranslatorDeps): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const settings = await deps.getSettings();
  const profile = activeProfile(settings);
  const now = deps.now ?? Date.now;
  const t0 = now();
  if (!profile.apiKey.trim()) return { ok: false, message: '未设置 API Key', latencyMs: 0 };
  try {
    await callModel(['Hello'], settings, deps, true, false);
    return { ok: true, message: `连接成功（${profile.model}）`, latencyMs: now() - t0 };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : '连接失败', latencyMs: now() - t0 };
  }
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `npm test && npm run typecheck`
Expected: 全部 PASS。

- [ ] **Step 6: 提交**

```bash
git add src/background/queue.ts src/background/translator.ts tests/queue.test.ts tests/translator.test.ts
git commit -m "feat: 翻译管线（思考参数映射、解析、四级降级、错误映射、限流队列）"
```
---

### Task 9: 后台入口（background/index.ts）

**Files:**
- Modify: `src/background/index.ts`（替换 Task 1 的占位）

**Interfaces:**
- Consumes: Task 6（设置、用量）、Task 7（缓存）、Task 8（管线、队列）
- Produces: 消息协议（content script 与设置页都按这个发）：
  - `{ type: 'get-public-settings' }` → `PublicSettings`
  - `{ type: 'translate', items }` → `TranslateResponse`
  - `{ type: 'test-connection' }` → `{ ok, message, latencyMs }`
  - `{ type: 'list-models' }` → `{ ok, models: string[], message }`
  - `{ type: 'get-usage' }` → `UsageRecord & { estimatedCost }`
  - `{ type: 'clear-cache' }` → `{ ok: true }`
  - `{ type: 'open-options' }` → `{ ok: true }`
  - `{ type: 'set-display-mode', mode }` → `{ ok: true }`
  - `{ type: 'set-always-translate', host, on }` → `{ ok: true }`

- [ ] **Step 1: 写实现**

```ts @file src/background/index.ts
import { LIMITS } from '../shared/constants.ts';
import type { DisplayMode, Settings, TranslateItem } from '../shared/types.ts';
import { TranslationCache } from './cache.ts';
import { TaskQueue } from './queue.ts';
import { activeProfile, getPublicSettings, getSettings, saveSettings } from './settings.ts';
import { testConnection, translateItems, type TranslatorDeps } from './translator.ts';
import { getUsage } from './usage.ts';

const cache = new TranslationCache(chrome.storage.local);
const queue = new TaskQueue(LIMITS.concurrency);
const deps: TranslatorDeps = {
  fetch: (input, init) => fetch(input, init),
  getSettings,
  cache,
  queue,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
void getSettings().then((s) => queue.setConcurrency(s.concurrency));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const next = changes.settings.newValue as Partial<Settings> | undefined;
  if (next && typeof next.concurrency === 'number') queue.setConcurrency(next.concurrency);
  void chrome.tabs.query({}).then((tabs) => {
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      void chrome.tabs.sendMessage(tab.id, { type: 'settings-changed' }).catch(() => {});
    }
  });
});

interface ModelsResponse {
  data?: Array<{ id?: string }>;
}

async function listModels(): Promise<{ ok: boolean; models: string[]; message: string }> {
  const settings = await getSettings();
  const profile = activeProfile(settings);
  if (!profile.apiKey.trim()) return { ok: false, models: [], message: '未设置 API Key' };
  try {
    const root = profile.baseUrl.replace(/\/+$/, '');
    const url =
      profile.protocol === 'anthropic'
        ? root.endsWith('/v1')
          ? `${root}/models`
          : `${root}/v1/models`
        : `${root}/models`;
    const headers: Record<string, string> =
      profile.protocol === 'anthropic'
        ? { 'x-api-key': profile.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }
        : { Authorization: `Bearer ${profile.apiKey}` };
    const res = await fetch(url, { headers });
    if (!res.ok) return { ok: false, models: [], message: `获取模型列表失败（HTTP ${res.status}）` };
    const json = (await res.json()) as ModelsResponse;
    const models = (json.data ?? []).map((m) => m.id ?? '').filter(Boolean);
    return { ok: true, models, message: `共 ${models.length} 个模型` };
  } catch (e) {
    return { ok: false, models: [], message: e instanceof Error ? e.message : '获取模型列表失败' };
  }
}

type Message =
  | { type: 'get-public-settings' }
  | { type: 'get-settings' }
  | { type: 'translate'; items: TranslateItem[] }
  | { type: 'test-connection' }
  | { type: 'list-models' }
  | { type: 'get-usage' }
  | { type: 'clear-cache' }
  | { type: 'open-options' }
  | { type: 'set-display-mode'; mode: DisplayMode }
  | { type: 'set-always-translate'; host: string; on: boolean };

async function handle(msg: Message): Promise<unknown> {
  switch (msg.type) {
    case 'get-public-settings':
      return getPublicSettings();
    case 'get-settings':
      return getSettings();
    case 'translate':
      return translateItems(msg.items, deps);
    case 'test-connection':
      return testConnection(deps);
    case 'list-models':
      return listModels();
    case 'get-usage': {
      const settings = await getSettings();
      return getUsage(activeProfile(settings).model);
    }
    case 'clear-cache':
      await cache.clear();
      return { ok: true };
    case 'open-options':
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    case 'set-display-mode':
      await saveSettings({ displayMode: msg.mode });
      return { ok: true };
    case 'set-always-translate': {
      const settings = await getSettings();
      const set = new Set(settings.alwaysTranslateHosts);
      if (msg.on) set.add(msg.host);
      else set.delete(msg.host);
      await saveSettings({ alwaysTranslateHosts: [...set] });
      return { ok: true };
    }
    default:
      return { ok: false, error: { code: 'unknown', message: '未知消息' } };
  }
}

chrome.runtime.onMessage.addListener((msg: Message, _sender, sendResponse) => {
  handle(msg).then(sendResponse, (e: unknown) =>
    sendResponse({ ok: false, error: { code: 'unknown', message: e instanceof Error ? e.message : String(e) } }),
  );
  return true;
});

chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});

if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener((command) => {
    if (command !== 'toggle-translate') return;
    void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (tab?.id === undefined) return;
      void chrome.tabs.sendMessage(tab.id, { type: 'toggle' }).catch(() => {});
    });
  });
}
```

- [ ] **Step 2: 类型检查与构建**

Run: `npm run typecheck && npm run build`
Expected: 退出码 0；`dist/background.js` 生成。

- [ ] **Step 3: 提交**

```bash
git add src/background/index.ts
git commit -m "feat: 后台入口（消息路由、图标打开设置、快捷键）"
```

---

### Task 10: 悬浮窗（widget.ts）

**Files:**
- Create: `src/content/widget.ts`
- Test: `tests/widget.test.ts`

**Interfaces:**
- Consumes: `DisplayMode`、`WidgetPosition`（Task 2）
- Produces:
  - `WidgetStatus = 'idle' | 'translating' | 'done' | 'error'`
  - `WidgetState { status; done; total; mode; alwaysTranslate; position; message }`
  - `WidgetCallbacks { onToggle(); onModeChange(mode); onAlwaysTranslateChange(on); onOpenSettings() }`
  - `Widget`：`constructor(doc: Document, cb: WidgetCallbacks)`、`readonly host: HTMLDivElement`（id `bt-widget-host`，挂在 `documentElement`，Shadow DOM）、`update(patch: Partial<WidgetState>): void`、`destroy(): void`

- [ ] **Step 1: 写失败的测试**

```ts @file tests/widget.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Widget } from '../src/content/widget.ts';
import { createDom } from './helpers.ts';

function setup() {
  const { document } = createDom('<p>Hello world.</p>');
  const calls = { toggle: 0, mode: '', always: false, settings: 0 };
  const widget = new Widget(document, {
    onToggle: () => { calls.toggle++; },
    onModeChange: (mode) => { calls.mode = mode; },
    onAlwaysTranslateChange: (on) => { calls.always = on; },
    onOpenSettings: () => { calls.settings++; },
  });
  const root = widget.host.shadowRoot!;
  const q = <T extends Element>(sel: string) => root.querySelector(sel) as T;
  return { document, widget, calls, q };
}

test('挂在 documentElement 上、不进 body、带 Shadow DOM', () => {
  const { document, widget } = setup();
  assert.equal(document.documentElement.contains(widget.host), true);
  assert.equal(document.body.contains(widget.host), false);
  assert.ok(widget.host.shadowRoot);
});

test('点击圆钮与主按钮都触发 onToggle', () => {
  const { calls, q } = setup();
  q<HTMLButtonElement>('.ball').click();
  q<HTMLButtonElement>('.btn.primary').click();
  assert.equal(calls.toggle, 2);
});

test('状态：翻译中显示进度，完成显示对勾且主按钮变「显示原文」', () => {
  const { widget, q } = setup();
  assert.equal(q('.w').getAttribute('data-status'), 'idle');
  assert.equal(q('.btn.primary').textContent, '翻译本页');
  widget.update({ status: 'translating', done: 3, total: 10 });
  assert.equal(q('.w').getAttribute('data-status'), 'translating');
  assert.equal(q('.count').textContent, '3/10');
  widget.update({ status: 'done' });
  assert.equal(q('.glyph').textContent, '✓');
  assert.equal(q('.btn.primary').textContent, '显示原文');
});

test('模式按钮触发 onModeChange 并高亮当前模式', () => {
  const { widget, calls, q } = setup();
  widget.update({ mode: 'translation-only' });
  const buttons = Array.from(q('.seg').querySelectorAll('button'));
  assert.equal(buttons[0]!.classList.contains('on'), false);
  assert.equal(buttons[1]!.classList.contains('on'), true);
  buttons[0]!.click();
  assert.equal(calls.mode, 'bilingual');
});

test('「总是翻译此网站」勾选触发回调', () => {
  const { calls, q } = setup();
  const input = q<HTMLInputElement>('.check input');
  input.click();
  assert.equal(calls.always, true);
  assert.equal(input.checked, true);
});

test('设置入口触发 onOpenSettings；错误信息可见', () => {
  const { widget, calls, q } = setup();
  q<HTMLButtonElement>('.link').click();
  assert.equal(calls.settings, 1);
  widget.update({ status: 'error', message: 'API Key 无效' });
  assert.equal(q('.msg').textContent, 'API Key 无效');
});

test('位置可切换；destroy 移除宿主', () => {
  const { widget, q } = setup();
  widget.update({ position: 'bottom-left' });
  assert.equal(q('.w').getAttribute('data-pos'), 'bottom-left');
  widget.destroy();
  assert.equal(widget.host.isConnected, false);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示找不到 `../src/content/widget.ts`。

- [ ] **Step 3: 写实现**

```ts @file src/content/widget.ts
import type { DisplayMode, WidgetPosition } from '../shared/types.ts';

export type WidgetStatus = 'idle' | 'translating' | 'done' | 'error';

export interface WidgetState {
  status: WidgetStatus;
  done: number;
  total: number;
  mode: DisplayMode;
  alwaysTranslate: boolean;
  position: WidgetPosition;
  message: string;
}

export interface WidgetCallbacks {
  onToggle(): void;
  onModeChange(mode: DisplayMode): void;
  onAlwaysTranslateChange(on: boolean): void;
  onOpenSettings(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const RING_R = 21;
const RING_C = 2 * Math.PI * RING_R;

const CSS = `
:host { all: initial; }
.w {
  position: fixed; z-index: 2147483647; right: 20px; bottom: calc(24px + env(safe-area-inset-bottom, 0px));
  display: flex; flex-direction: column; align-items: flex-end; gap: 10px;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  color: #f2f4f7; pointer-events: none;
}
.w:hover { pointer-events: auto; }
.w[data-pos="bottom-left"] { right: auto; left: 20px; align-items: flex-start; }
.w[data-pos="right-middle"] { bottom: auto; top: 50%; transform: translateY(-50%); flex-direction: row-reverse; }
.ball {
  pointer-events: auto; position: relative; width: 48px; height: 48px; border-radius: 50%; padding: 0;
  border: 1px solid rgba(255, 255, 255, .14); background: rgba(20, 22, 26, .72);
  -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
  box-shadow: 0 6px 20px rgba(0, 0, 0, .18); color: #fff; cursor: pointer;
  opacity: .78; display: grid; place-items: center;
  transition: opacity .16s ease, transform .16s cubic-bezier(.2, .8, .2, 1);
}
.ball:hover, .ball:focus-visible { opacity: 1; transform: scale(1.06); outline: none; }
.glyph { font-size: 18px; font-weight: 600; line-height: 1; }
.count { position: absolute; font-size: 10px; font-weight: 600; letter-spacing: -.02em; display: none; }
.ring { position: absolute; inset: 0; width: 48px; height: 48px; transform: rotate(-90deg); }
.ring circle { fill: none; stroke-width: 2.5; }
.ring .track { stroke: rgba(255, 255, 255, .12); }
.ring .prog { stroke: #7aa2f7; stroke-linecap: round; transition: stroke-dashoffset .3s ease; }
.dot { position: absolute; top: 4px; right: 4px; width: 8px; height: 8px; border-radius: 50%; background: #4cc38a; display: none; }
.w[data-status="done"] .dot { display: block; }
.w[data-status="error"] .dot { background: #ff6b6b; display: block; }
.w[data-status="translating"] .glyph { display: none; }
.w[data-status="translating"] .count { display: block; }
.card {
  pointer-events: none; opacity: 0; transform: translateY(6px);
  transition: opacity .18s ease, transform .18s ease;
  width: 196px; padding: 12px; border-radius: 14px;
  background: rgba(20, 22, 26, .86); border: 1px solid rgba(255, 255, 255, .1);
  -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
  box-shadow: 0 10px 30px rgba(0, 0, 0, .24);
  display: flex; flex-direction: column; gap: 10px;
}
.w:hover .card, .w:focus-within .card { opacity: 1; transform: none; pointer-events: auto; }
.btn { appearance: none; border: 0; border-radius: 10px; height: 36px; font-size: 14px; font-weight: 600; cursor: pointer; font-family: inherit; }
.btn.primary { background: #3b6fd4; color: #fff; }
.btn.primary:hover { background: #4a7fe0; }
.seg { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 3px; border-radius: 10px; background: rgba(255, 255, 255, .08); }
.seg button { appearance: none; border: 0; height: 30px; border-radius: 8px; background: transparent; color: #c9ced6; font-size: 13px; cursor: pointer; font-family: inherit; }
.seg button.on { background: rgba(255, 255, 255, .16); color: #fff; }
.check { display: flex; align-items: center; gap: 8px; font-size: 12px; color: #c9ced6; cursor: pointer; }
.check input { accent-color: #3b6fd4; }
.link { appearance: none; border: 0; background: none; color: #9db7f0; font-size: 12px; text-align: left; padding: 0; cursor: pointer; font-family: inherit; }
.link:hover { text-decoration: underline; }
.msg { font-size: 12px; color: #ffb4ab; display: none; }
.w[data-status="error"] .msg { display: block; }
@media (prefers-reduced-motion: reduce) { .ball, .card { transition: none; } }
@media print { .w { display: none; } }
`;

export class Widget {
  readonly host: HTMLDivElement;
  private state: WidgetState = {
    status: 'idle',
    done: 0,
    total: 0,
    mode: 'bilingual',
    alwaysTranslate: false,
    position: 'bottom-right',
    message: '',
  };
  private wrap: HTMLDivElement;
  private ball: HTMLButtonElement;
  private glyph: HTMLSpanElement;
  private count: HTMLSpanElement;
  private prog: SVGCircleElement;
  private primary: HTMLButtonElement;
  private segButtons: HTMLButtonElement[] = [];
  private always: HTMLInputElement;
  private msg: HTMLSpanElement;

  private doc: Document;
  private cb: WidgetCallbacks;

  constructor(doc: Document, cb: WidgetCallbacks) {
    this.doc = doc;
    this.cb = cb;
    this.host = doc.createElement('div');
    this.host.id = 'bt-widget-host';
    const root = this.host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);

    this.wrap = doc.createElement('div');
    this.wrap.className = 'w';

    const card = doc.createElement('div');
    card.className = 'card';
    this.primary = doc.createElement('button');
    this.primary.className = 'btn primary';
    this.primary.type = 'button';
    this.primary.addEventListener('click', () => this.cb.onToggle());

    const seg = doc.createElement('div');
    seg.className = 'seg';
    for (const [mode, label] of [['bilingual', '双语'], ['translation-only', '仅译文']] as const) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.dataset.mode = mode;
      b.textContent = label;
      b.addEventListener('click', () => this.cb.onModeChange(mode));
      seg.appendChild(b);
      this.segButtons.push(b);
    }

    const check = doc.createElement('label');
    check.className = 'check';
    this.always = doc.createElement('input');
    this.always.type = 'checkbox';
    this.always.addEventListener('change', () => this.cb.onAlwaysTranslateChange(this.always.checked));
    const checkText = doc.createElement('span');
    checkText.textContent = '总是翻译此网站';
    check.append(this.always, checkText);

    const link = doc.createElement('button');
    link.className = 'link';
    link.type = 'button';
    link.textContent = '设置…';
    link.addEventListener('click', () => this.cb.onOpenSettings());

    this.msg = doc.createElement('span');
    this.msg.className = 'msg';

    card.append(this.primary, seg, check, link, this.msg);

    this.ball = doc.createElement('button');
    this.ball.className = 'ball';
    this.ball.type = 'button';
    this.ball.addEventListener('click', () => this.cb.onToggle());

    const ring = doc.createElementNS(SVG_NS, 'svg');
    ring.setAttribute('class', 'ring');
    ring.setAttribute('viewBox', '0 0 48 48');
    const track = doc.createElementNS(SVG_NS, 'circle');
    track.setAttribute('class', 'track');
    track.setAttribute('cx', '24');
    track.setAttribute('cy', '24');
    track.setAttribute('r', String(RING_R));
    this.prog = doc.createElementNS(SVG_NS, 'circle');
    this.prog.setAttribute('class', 'prog');
    this.prog.setAttribute('cx', '24');
    this.prog.setAttribute('cy', '24');
    this.prog.setAttribute('r', String(RING_R));
    ring.append(track, this.prog);

    this.glyph = doc.createElement('span');
    this.glyph.className = 'glyph';
    this.count = doc.createElement('span');
    this.count.className = 'count';
    const dot = doc.createElement('span');
    dot.className = 'dot';
    this.ball.append(ring, this.glyph, this.count, dot);

    this.wrap.append(card, this.ball);
    root.appendChild(this.wrap);
    doc.documentElement.appendChild(this.host);
    this.render();
  }

  update(patch: Partial<WidgetState>): void {
    this.state = { ...this.state, ...patch };
    this.render();
  }

  destroy(): void {
    this.host.remove();
  }

  private render(): void {
    const s = this.state;
    const translated = s.status === 'translating' || s.status === 'done';
    this.wrap.dataset.status = s.status;
    this.wrap.dataset.pos = s.position;
    this.primary.textContent = translated ? '显示原文' : '翻译本页';
    this.ball.setAttribute('aria-label', translated ? '显示原文' : '翻译本页');
    this.glyph.textContent = s.status === 'done' ? '✓' : '译';
    this.count.textContent = `${s.done}/${s.total}`;
    const progress = s.total > 0 ? Math.min(1, s.done / s.total) : 0;
    this.prog.style.strokeDasharray = String(RING_C);
    this.prog.style.strokeDashoffset = String(RING_C * (1 - progress));
    for (const b of this.segButtons) b.classList.toggle('on', b.dataset.mode === s.mode);
    this.always.checked = s.alwaysTranslate;
    this.msg.textContent = s.message;
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test && npm run typecheck`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add src/content/widget.ts tests/widget.test.ts
git commit -m "feat: 悬浮窗（Shadow DOM、折叠/展开、进度环、模式切换）"
```

---

### Task 11: 页面编排（observer.ts、content/index.ts）

**Files:**
- Create: `src/content/observer.ts`、`src/content/index.ts`（替换 Task 1 的占位）
- Modify: `src/content/extract.ts`（新增 `idStart` 与 `ignoreMarks` 选项）
- Test: `tests/observer.test.ts`

**Interfaces:**
- Consumes: Task 3（抽取）、Task 4（注入）、Task 5（分批）、Task 10（悬浮窗）、Task 9 的消息协议
- Produces:
  - `createDomObserver(root, handlers, isOwnNode, debounceMs?): { disconnect(): void }`
  - 页面编排类 `PageTranslator`：`init()`、`start()`、`stop()`、`toggle()`、`setMode(mode)`、`setAlwaysTranslate(on)`；文件末尾自动 `init()`。

- [ ] **Step 1: 写失败的测试**

```ts @file tests/observer.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDomObserver } from '../src/content/observer.ts';
import { createDom } from './helpers.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('新增节点防抖后回调，忽略插件自身节点', async () => {
  const { document } = createDom('<p>Hello world.</p>');
  const added: Node[][] = [];
  const observer = createDomObserver(
    document.body,
    { onAdded: (nodes) => added.push(nodes), onTextChanged: () => {}, onAttributes: () => {} },
    (n) => Boolean((n as Element).closest?.('.bt-trans, #bt-widget-host')),
    10,
  );
  const p = document.createElement('p');
  p.textContent = 'New paragraph';
  document.body.appendChild(p);
  const own = document.createElement('div');
  own.className = 'bt-trans';
  document.body.appendChild(own);
  await wait(40);
  assert.equal(added.length, 1);
  assert.equal(added[0]!.includes(p), true);
  assert.equal(added[0]!.includes(own), false);
  observer.disconnect();
});

test('属性变化触发 onAttributes', async () => {
  const { document } = createDom('<div class="panel" style="display:none"><p>Hidden text</p></div>');
  const attrs: Element[] = [];
  const observer = createDomObserver(
    document.body,
    { onAdded: () => {}, onTextChanged: () => {}, onAttributes: (el) => attrs.push(el) },
    () => false,
    10,
  );
  document.querySelector('.panel')!.setAttribute('style', 'display:block');
  await wait(40);
  assert.equal(attrs.length, 1);
  observer.disconnect();
});

test('文本改写触发 onTextChanged', async () => {
  const { document } = createDom('<p>Hello world.</p>');
  const changed: Text[] = [];
  const observer = createDomObserver(
    document.body,
    { onAdded: () => {}, onTextChanged: (node) => changed.push(node), onAttributes: () => {} },
    () => false,
    10,
  );
  document.querySelector('p')!.firstChild!.nodeValue = 'Changed text';
  await wait(40);
  assert.equal(changed.length, 1);
  observer.disconnect();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示找不到 `../src/content/observer.ts`。

- [ ] **Step 3: 确认 extract.ts 已带 `idStart` / `ignoreMarks` / `ownClasses`**

这两个选项与 `ownClasses` 已在 Task 3 的 `src/content/extract.ts` 里实现，本任务无需再改。

Run: `npm test`
Expected: 全部 PASS。

- [ ] **Step 4: 写 observer 实现**

```ts @file src/content/observer.ts
export interface ObserverHandlers {
  onAdded(nodes: Node[]): void;
  onTextChanged(node: Text): void;
  onAttributes(el: Element): void;
}

export interface DomObserver {
  disconnect(): void;
}

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

export function createDomObserver(
  root: Element,
  handlers: ObserverHandlers,
  isOwnNode: (node: Node) => boolean,
  debounceMs = 400,
  maxWaitMs = 2000,
): DomObserver {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstAt = 0;
  const added: Node[] = [];
  const changed: Text[] = [];
  const attrs: Element[] = [];
  const flush = () => {
    timer = null;
    firstAt = 0;
    const nodes = added.splice(0);
    const texts = changed.splice(0);
    const elements = attrs.splice(0);
    if (nodes.length) handlers.onAdded(nodes);
    for (const node of texts) handlers.onTextChanged(node);
    for (const el of elements) handlers.onAttributes(el);
  };
  const schedule = () => {
    const now = Date.now();
    if (!firstAt) firstAt = now;
    if (timer) clearTimeout(timer);
    // 页面持续变化时不能被无限推迟：距首次变化超过 maxWait 就立刻处理
    if (now - firstAt >= maxWaitMs) {
      flush();
      return;
    }
    timer = setTimeout(flush, debounceMs);
  };
  const win = root.ownerDocument.defaultView;
  if (!win) throw new Error('no window');
  const observer = new win.MutationObserver((records) => {
    for (const record of records) {
      if (isOwnNode(record.target)) continue;
      if (record.type === 'childList') {
        for (const node of Array.from(record.addedNodes)) if (!isOwnNode(node)) added.push(node);
      } else if (record.type === 'characterData' && record.target.nodeType === TEXT_NODE) {
        changed.push(record.target as Text);
      } else if (record.type === 'attributes' && record.target.nodeType === ELEMENT_NODE) {
        attrs.push(record.target as Element);
      }
    }
    if (added.length || changed.length || attrs.length) schedule();
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-hidden'],
  });
  return {
    disconnect() {
      if (timer) clearTimeout(timer);
      observer.disconnect();
    },
  };
}
```

- [ ] **Step 5: 写编排实现**

```ts @file src/content/index.ts
import type { DisplayMode, PublicSettings, TranslateItem, TranslateResponse } from '../shared/types.ts';
import { planBatches } from './batcher.ts';
import { extractUnits, nearestBlockAncestor, type Unit } from './extract.ts';
import { Injector } from './inject.ts';
import { createDomObserver, type DomObserver } from './observer.ts';
import { Widget, type WidgetStatus } from './widget.ts';

type PageStatus = WidgetStatus;

const DEFAULT_PUBLIC: PublicSettings = {
  displayMode: 'bilingual',
  alwaysTranslateHosts: [],
  disabledHosts: [],
  widgetPosition: 'bottom-right',
  concurrency: 8,
  hasApiKey: false,
  activeProfile: null,
};

const VISIBLE_MARGIN = '400px 0px';
const FLUSH_DELAY_MS = 120;

class PageTranslator {
  private settings: PublicSettings = DEFAULT_PUBLIC;
  private status: PageStatus = 'idle';
  private message = '';
  private active = false;
  private epoch = 0;
  private injector: Injector;
  private widget: Widget | null = null;
  private domObserver: DomObserver | null = null;
  private io: IntersectionObserver | null = null;
  private units = new Map<string, Unit>();
  private byEl = new Map<Element, Unit>();
  private order = new Map<string, number>();
  private queued = new Set<string>();
  private doneIds = new Set<string>();
  private pending: Unit[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private nextId = 1;
  private url = location.href;
  private doc: Document;

  constructor(doc: Document) {
    this.doc = doc;
    this.injector = new Injector(doc);
  }

  async init(): Promise<void> {
    this.settings = await this.readSettings();
    const host = location.hostname;
    if (this.settings.disabledHosts.includes(host)) return;

    this.widget = new Widget(this.doc, {
      onToggle: () => void this.toggle(),
      onModeChange: (mode) => void this.setMode(mode),
      onAlwaysTranslateChange: (on) => void this.setAlwaysTranslate(on),
      onOpenSettings: () => void this.send({ type: 'open-options' }),
    });
    this.injector.applyDisplayMode(this.settings.displayMode);
    this.syncWidget();

    chrome.runtime.onMessage.addListener((msg: { type?: string }) => {
      if (msg?.type === 'toggle') void this.toggle();
      else if (msg?.type === 'settings-changed') void this.reloadSettings();
      return undefined;
    });
    this.doc.addEventListener('click', (e) => this.onClick(e), true);
    this.watchNavigation();

    if (this.settings.alwaysTranslateHosts.includes(host)) void this.start();
  }

  async start(): Promise<void> {
    if (this.active) return;
    this.epoch++;
    this.reset();
    this.active = true;
    const { units, truncated } = extractUnits(this.doc.body);
    this.units = new Map(units.map((u) => [u.id, u]));
    this.byEl = new Map(units.map((u) => [u.el, u]));
    this.order = new Map(units.map((u, i) => [u.id, i]));
    this.nextId = units.length + 1;
    this.status = 'translating';
    this.message = truncated ? `本页内容过多，仅翻译前 ${units.length} 段` : '';
    this.startObservers();
    if (!units.length) {
      // 客户端渲染的页面此刻可能还是空壳：保持会话、继续观察，内容到达后再翻
      this.status = 'idle';
      this.message = '此页面暂时没有可翻译的外文内容';
    }
    this.syncWidget();
  }

  stop(): void {
    this.epoch++;
    this.reset();
    this.status = 'idle';
    this.syncWidget();
  }

  async toggle(): Promise<void> {
    if (this.active) this.stop();
    else await this.start();
  }

  async setMode(mode: DisplayMode): Promise<void> {
    this.settings.displayMode = mode;
    this.injector.applyDisplayMode(mode);
    this.syncWidget();
    await this.send({ type: 'set-display-mode', mode });
  }

  async setAlwaysTranslate(on: boolean): Promise<void> {
    const host = location.hostname;
    const set = new Set(this.settings.alwaysTranslateHosts);
    if (on) set.add(host);
    else set.delete(host);
    this.settings.alwaysTranslateHosts = [...set];
    this.syncWidget();
    await this.send({ type: 'set-always-translate', host, on });
  }

  private reset(): void {
    this.domObserver?.disconnect();
    this.domObserver = null;
    this.io?.disconnect();
    this.io = null;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.injector.removeAll();
    this.units.clear();
    this.byEl.clear();
    this.order.clear();
    this.queued.clear();
    this.doneIds.clear();
    this.pending = [];
    this.active = false;
    this.message = '';
  }

  private async reloadSettings(): Promise<void> {
    this.settings = await this.readSettings();
    this.injector.applyDisplayMode(this.settings.displayMode);
    this.syncWidget();
  }

  private startObservers(): void {
    if (!this.domObserver) {
      this.domObserver = createDomObserver(
        this.doc.body,
        {
          onAdded: (nodes) => this.onNodesAdded(nodes),
          onTextChanged: (node) => this.onTextChanged(node),
          onAttributes: (el) => this.onAttributesChanged(el),
        },
        (node) => this.isOwnNode(node),
      );
    }
    if (!this.io) {
      const win = this.doc.defaultView;
      if (win && 'IntersectionObserver' in win) {
        this.io = new win.IntersectionObserver((entries) => this.onIntersect(entries), { rootMargin: VISIBLE_MARGIN });
      }
    }
    if (this.io) {
      for (const unit of this.units.values()) this.io.observe(unit.el);
    } else {
      for (const unit of this.units.values()) this.enqueue(unit);
      this.scheduleFlush();
    }
  }

  private onIntersect(entries: IntersectionObserverEntry[]): void {
    if (!this.active) return;
    let added = false;
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const unit = this.byEl.get(entry.target);
      if (!unit) continue;
      this.io?.unobserve(entry.target);
      if (this.queued.has(unit.id)) continue;
      this.enqueue(unit);
      added = true;
    }
    if (added) this.scheduleFlush();
  }

  private enqueue(unit: Unit): void {
    if (this.queued.has(unit.id)) return;
    this.queued.add(unit.id);
    this.pending.push(unit);
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, FLUSH_DELAY_MS);
  }

  private async flush(): Promise<void> {
    if (!this.pending.length) return;
    const epoch = this.epoch;
    this.pruneDetached();
    const units = this.pending.splice(0).sort((a, b) => (this.order.get(a.id) ?? 0) - (this.order.get(b.id) ?? 0));
    for (const unit of units) this.injector.addPlaceholder(unit);
    this.syncWidget();
    await this.translateUnits(units, epoch);
    if (epoch !== this.epoch) return;
    if (this.active && this.doneIds.size === this.units.size) this.status = 'done';
    this.syncWidget();
  }

  private pruneDetached(): void {
    for (const [id, unit] of [...this.units]) {
      if (unit.el.isConnected) continue;
      this.units.delete(id);
      this.byEl.delete(unit.el);
      this.order.delete(id);
      this.queued.delete(id);
      this.doneIds.delete(id);
    }
    this.pending = this.pending.filter((u) => u.el.isConnected);
  }

  private async translateUnits(units: Unit[], epoch = this.epoch): Promise<void> {
    const items: TranslateItem[] = [];
    for (const unit of units) unit.segments.forEach((text, i) => items.push({ id: `${unit.id}:${i}`, text }));
    const batches = planBatches(items);
    const collected = new Map<string, string[]>();
    const errors = new Map<string, string>();
    const fatals: string[] = [];

    await Promise.all(
      batches.map(async (batch) => {
        const res = await this.request(batch);
        if (epoch !== this.epoch) return;
        if (!res.ok) {
          fatals.push(res.error.message);
          return;
        }
        for (const r of res.results) {
          const [uid, idx] = r.id.split(':');
          const arr = collected.get(uid!) ?? [];
          arr[Number(idx)] = r.text;
          collected.set(uid!, arr);
        }
        for (const f of res.failed) {
          const uid = f.id.split(':')[0]!;
          if (!errors.has(uid)) errors.set(uid, f.error.message);
        }
      }),
    );
    if (epoch !== this.epoch) return;

    for (const unit of units) {
      const parts = collected.get(unit.id);
      if (fatals.length) {
        this.injector.setError(unit.id, `${fatals[0]} · 点击重试`);
      } else if (errors.has(unit.id) || !parts || parts.some((p) => p === undefined)) {
        this.injector.setError(unit.id, `${errors.get(unit.id) ?? '翻译失败'} · 点击重试`);
      } else {
        this.injector.setTranslation(unit.id, parts.join('\n'));
        this.doneIds.add(unit.id);
      }
    }
    if (fatals.length) {
      // 致命错误（Key 无效、余额不足、模型不可用）：结束会话，错误块留在页面上；
      // 再点一次「翻译本页」会先恢复原文再重新翻译
      this.status = 'error';
      this.message = fatals[0]!;
      this.active = false;
    } else if (this.status === 'error') {
      this.status = 'translating';
      this.message = '';
    }
    this.syncWidget();
  }

  private async request(items: TranslateItem[]): Promise<TranslateResponse> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = (await chrome.runtime.sendMessage({ type: 'translate', items })) as TranslateResponse | undefined;
        if (res) return res;
      } catch {
        // 后台被回收或扩展重载：重试一次
      }
    }
    return { ok: false, error: { code: 'network', message: '扩展后台无响应，请刷新页面' } };
  }

  private async readSettings(): Promise<PublicSettings> {
    try {
      const res = (await chrome.runtime.sendMessage({ type: 'get-public-settings' })) as PublicSettings | undefined;
      if (res) return { ...DEFAULT_PUBLIC, ...res };
    } catch {
      // 扩展上下文失效：用默认值
    }
    return DEFAULT_PUBLIC;
  }

  private async send(msg: { type: string; [key: string]: unknown }): Promise<void> {
    try {
      await chrome.runtime.sendMessage(msg);
    } catch {
      // 忽略：设置保存失败不影响当前页面
    }
  }

  private onNodesAdded(nodes: Node[]): void {
    if (!this.active) return;
    const refreshed = new Set<string>();
    const scanned = new Set<Element>();
    let added = false;
    for (const node of nodes) {
      const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
      if (!el || this.isOwnNode(el)) continue;
      const owner = this.findOwner(el);
      if (owner) {
        if (!refreshed.has(owner.id)) {
          refreshed.add(owner.id);
          this.refreshUnit(owner);
        }
        continue;
      }
      const block = nearestBlockAncestor(el);
      const scanRoot = block === this.doc.body ? el : block;
      if (scanned.has(scanRoot)) continue;
      scanned.add(scanRoot);
      if (this.addNewUnits(scanRoot)) added = true;
    }
    if (added) this.syncWidget();
  }

  private onAttributesChanged(el: Element): void {
    if (!this.active || this.isOwnNode(el)) return;
    const block = nearestBlockAncestor(el);
    this.addNewUnits(block === this.doc.body ? el : block);
  }

  private addNewUnits(scanRoot: Element): boolean {
    let added = false;
    const { units } = extractUnits(scanRoot, { idStart: this.nextId });
    for (const unit of units) {
      if (this.byEl.has(unit.el)) continue;
      this.units.set(unit.id, unit);
      this.byEl.set(unit.el, unit);
      this.order.set(unit.id, this.order.size);
      this.io?.observe(unit.el);
      added = true;
    }
    this.nextId += units.length;
    return added;
  }

  private findOwner(el: Element | null): Unit | undefined {
    if (!el) return undefined;
    for (const unit of this.units.values()) {
      if (unit.el === el || unit.el.contains(el)) return unit;
    }
    return undefined;
  }

  private refreshUnit(owner: Unit): void {
    const { units } = extractUnits(owner.el, { idStart: 1, ignoreMarks: true });
    const fresh = units[0];
    if (!fresh || fresh.segments.join('\n') === owner.segments.join('\n')) return;
    fresh.id = owner.id;
    this.units.set(owner.id, fresh);
    if (fresh.el !== owner.el) {
      this.byEl.delete(owner.el);
      this.byEl.set(fresh.el, fresh);
    }
    if (!this.queued.has(owner.id)) return;
    this.injector.setPending(owner.id);
    void this.translateUnits([fresh]);
  }

  private onTextChanged(node: Text): void {
    if (!this.active) return;
    const owner = this.findOwner(node.parentElement);
    if (owner) this.refreshUnit(owner);
  }

  private onClick(e: Event): void {
    const target = e.target as Element | null;
    const block = target?.closest?.('.bt-trans[data-bt-state="error"]') as HTMLElement | null;
    if (!block) return;
    const uid = block.dataset.btFor;
    const unit = uid ? this.units.get(uid) : undefined;
    if (!unit) return;
    this.injector.setPending(unit.id);
    void this.translateUnits([unit]);
  }

  private isOwnNode(node: Node): boolean {
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (!el) return false;
    return Boolean(el.closest('.bt-trans, #bt-widget-host'));
  }

  private watchNavigation(): void {
    const nav = (window as unknown as { navigation?: { addEventListener(type: string, cb: () => void): void } }).navigation;
    if (nav?.addEventListener) nav.addEventListener('navigate', () => this.onUrlChange());
    setInterval(() => this.onUrlChange(), 500);
  }

  private onUrlChange(): void {
    const key = `${location.origin}${location.pathname}${location.search}`;
    if (key === this.url) return;
    this.url = key;
    if (this.active) {
      this.stop();
      void this.start();
    } else {
      this.syncWidget();
    }
  }

  private syncWidget(): void {
    this.widget?.update({
      status: this.status,
      done: this.doneIds.size,
      total: this.units.size,
      mode: this.settings.displayMode,
      alwaysTranslate: this.settings.alwaysTranslateHosts.includes(location.hostname),
      position: this.settings.widgetPosition,
      message: this.message,
    });
  }
}

const globalRef = window as unknown as { __btTranslator?: PageTranslator };
if (!globalRef.__btTranslator) {
  globalRef.__btTranslator = new PageTranslator(document);
  void globalRef.__btTranslator.init();
}
```

- [ ] **Step 6: 运行测试与类型检查**

Run: `npm test && npm run typecheck && npm run build`
Expected: 全部 PASS；`dist/content.js` 生成。

- [ ] **Step 7: 提交**

```bash
git add src/content tests/observer.test.ts
git commit -m "feat: 页面编排（悬浮窗触发、整页翻译、动态内容、路由变化、失败重试）"
```
---

### Task 12: 设置页（options）

**Files:**
- Modify: `src/options/options.html`、`src/options/options.css`、`src/options/options.ts`（替换 Task 1 的占位）

**Interfaces:**
- Consumes: Task 2（类型、默认设置）、Task 9 的消息协议（`test-connection`、`list-models`、`get-usage`、`clear-cache`）
- Produces: 设置页 UI：Key、基址、模型、思考强度、测试连接、默认显示模式、悬浮窗位置、网站名单、本月用量、清除缓存 / 清除 Key。

- [ ] **Step 1: 写页面结构**

```html @file src/options/options.html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>双语对照翻译 · 设置</title>
    <link rel="stylesheet" href="options.css" />
  </head>
  <body>
    <main class="page">
      <header class="head">
        <h1>双语对照翻译</h1>
        <p class="sub">把外文网页翻译成中文，原文与译文上下对照。</p>
      </header>

      <section class="card">
        <h2>接口配置</h2>
        <div class="row">
          <select id="profileSelect"></select>
          <button id="addProfile" type="button" class="ghost">添加配置</button>
          <button id="removeProfile" type="button" class="ghost danger">删除当前配置</button>
        </div>
        <label class="field">
          <span>名称</span>
          <input id="label" type="text" placeholder="例如：MiniMax 个人" />
        </label>
        <label class="field">
          <span>协议</span>
          <select id="protocol">
            <option value="openai">OpenAI 兼容（/v1/chat/completions）</option>
            <option value="anthropic">Anthropic（/v1/messages）</option>
          </select>
          <small>MiniMax、DeepSeek、Kimi、智谱、通义、OpenRouter、Ollama、vLLM 走 OpenAI 兼容；Claude 官方与 MiniMax 的 Anthropic 端点走 Anthropic。选错协议会 401 或 404。</small>
        </label>
        <label class="field">
          <span>厂商预设</span>
          <select id="preset"></select>
          <small>选一个预设会自动填好协议与基址，也可以直接手填。</small>
        </label>
        <label class="field">
          <span>基址</span>
          <input id="baseUrl" type="url" spellcheck="false" />
        </label>
        <label class="field">
          <span>API Key</span>
          <div class="row">
            <input id="apiKey" type="password" autocomplete="off" spellcheck="false" placeholder="粘贴这一套配置的 API Key" />
            <button id="toggleKey" type="button" class="ghost">显示</button>
          </div>
          <small>只保存在本机浏览器里，只发往上面填写的基址。Chrome 不加密扩展存储，同机其他扩展理论上可读。</small>
        </label>
        <label class="field">
          <span>模型</span>
          <div class="row">
            <input id="model" type="text" list="models" spellcheck="false" />
            <button id="loadModels" type="button" class="ghost">拉取列表</button>
          </div>
          <datalist id="models"></datalist>
          <small id="modelHint"></small>
        </label>
        <label class="field">
          <span>思考强度</span>
          <select id="reasoningEffort"></select>
          <small id="effortHint"></small>
        </label>
        <label class="field">
          <span>并发数</span>
          <input id="concurrency" type="number" min="1" max="16" step="1" />
          <small>同时发出的翻译请求数（1–16）。账号被限流时自动减半，20 秒后恢复。</small>
        </label>
        <div class="row">
          <button id="save" type="button" class="primary">保存</button>
          <button id="test" type="button" class="ghost">保存并测试连接</button>
          <span id="status" class="status" role="status"></span>
        </div>
      </section>

      <section class="card">
        <h2>显示</h2>
        <label class="field">
          <span>默认显示模式</span>
          <select id="displayMode">
            <option value="bilingual">双语对照</option>
            <option value="translation-only">仅译文</option>
          </select>
        </label>
        <label class="field">
          <span>悬浮窗位置</span>
          <select id="widgetPosition">
            <option value="bottom-right">右下</option>
            <option value="bottom-left">左下</option>
            <option value="right-middle">右侧居中</option>
          </select>
        </label>
      </section>

      <section class="card">
        <h2>网站名单</h2>
        <div class="field">
          <span>总是自动翻译</span>
          <ul id="alwaysList" class="list"></ul>
        </div>
        <div class="field">
          <span>不显示悬浮窗</span>
          <ul id="disabledList" class="list"></ul>
        </div>
      </section>

      <section class="card">
        <h2>本月用量</h2>
        <dl class="stats">
          <div><dt>请求数</dt><dd id="uRequests">0</dd></div>
          <div><dt>输入 token</dt><dd id="uPrompt">0</dd></div>
          <div><dt>输出 token（含思考）</dt><dd id="uCompletion">0</dd></div>
          <div><dt>估算费用</dt><dd id="uCost">¥0.00</dd></div>
        </dl>
        <div class="row">
          <button id="clearCache" type="button" class="ghost">清除翻译缓存</button>
          <button id="clearKey" type="button" class="ghost danger">清除当前配置的 API Key</button>
        </div>
      </section>
    </main>
    <script type="module" src="options.js"></script>
  </body>
</html>
```

- [ ] **Step 2: 写样式**

```css @file src/options/options.css
:root { color-scheme: light dark; --fg: #1f2329; --muted: #6b7280; --line: #e3e6ea; --bg: #f6f7f9; --card: #ffffff; --accent: #3b6fd4; --danger: #c0392b; }
@media (prefers-color-scheme: dark) { :root { --fg: #e3e5e8; --muted: #9aa3ad; --line: #2f343a; --bg: #16181b; --card: #1e2125; --accent: #7aa2f7; --danger: #ff8a80; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; }
.page { max-width: 720px; margin: 0 auto; padding: 32px 20px 64px; }
.head h1 { margin: 0; font-size: 22px; }
.sub { margin: 4px 0 20px; color: var(--muted); }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 18px 20px; margin-bottom: 16px; }
.card h2 { margin: 0 0 14px; font-size: 15px; }
.field { display: block; margin-bottom: 14px; }
.field > span { display: block; margin-bottom: 6px; color: var(--muted); }
.field small { display: block; margin-top: 6px; color: var(--muted); }
.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
input, select { width: 100%; height: 36px; padding: 0 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--fg); font: inherit; }
.row input { flex: 1; }
input:focus, select:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
button { height: 36px; padding: 0 14px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: var(--fg); font: inherit; cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
button.ghost:hover { border-color: var(--accent); }
button.danger { color: var(--danger); }
button.small { height: 28px; padding: 0 10px; font-size: 12px; }
.status { color: var(--muted); }
.status[data-kind="ok"] { color: #2f9e63; }
.status[data-kind="err"] { color: var(--danger); }
.list { list-style: none; margin: 0; padding: 0; }
.list li { display: flex; align-items: center; justify-content: space-between; padding: 6px 0; border-bottom: 1px solid var(--line); }
.list li:last-child { border-bottom: 0; }
.list li.empty { color: var(--muted); }
.stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 0 0 14px; }
.stats dt { color: var(--muted); font-size: 12px; }
.stats dd { margin: 2px 0 0; font-size: 18px; font-weight: 600; }
```

- [ ] **Step 3: 写逻辑**

```ts @file src/options/options.ts
import { DEFAULT_SETTINGS, LIMITS, PROVIDER_PRESETS, defaultProfile } from '../shared/constants.ts';
import type { ApiProfile, ApiProtocol, DisplayMode, ReasoningEffort, Settings, WidgetPosition } from '../shared/types.ts';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

let profiles: ApiProfile[] = [defaultProfile()];
let activeId = 'p1';

function current(): ApiProfile {
  return profiles.find((p) => p.id === activeId) ?? profiles[0]!;
}

function effortOptions(model: string): Array<[ReasoningEffort, string]> {
  if (/m3\.1/i.test(model)) return [['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '很高'], ['max', '最高']];
  if (/(^|[-_])m3$/i.test(model)) return [['off', '关闭'], ['max', '自适应']];
  return [['medium', '不适用（该模型不支持思考参数）']];
}

function setStatus(text: string, kind: 'ok' | 'err' | '' = ''): void {
  const el = $('status');
  el.textContent = text;
  el.dataset.kind = kind;
}

async function readSettings(): Promise<Settings> {
  const res = (await chrome.runtime.sendMessage({ type: 'get-settings' })) as Settings | undefined;
  return res ?? { ...DEFAULT_SETTINGS };
}

function renderProfileSelect(): void {
  const select = $<HTMLSelectElement>('profileSelect');
  select.textContent = '';
  for (const p of profiles) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.label}（${p.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI 兼容'}）`;
    select.appendChild(opt);
  }
  select.value = activeId;
}

function renderPresets(): void {
  const select = $<HTMLSelectElement>('preset');
  select.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '（选择预设以自动填写）';
  select.appendChild(none);
  PROVIDER_PRESETS.forEach((preset, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = preset.label;
    select.appendChild(opt);
  });
}

function fillModels(models: string[]): void {
  const datalist = $<HTMLDataListElement>('models');
  datalist.textContent = '';
  for (const id of models) {
    const opt = document.createElement('option');
    opt.value = id;
    datalist.appendChild(opt);
  }
}

function fillEfforts(model: string, value: ReasoningEffort): void {
  const select = $<HTMLSelectElement>('reasoningEffort');
  const options = effortOptions(model);
  select.textContent = '';
  for (const [v, label] of options) {
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = label;
    select.appendChild(opt);
  }
  select.value = options.some(([v]) => v === value) ? value : options[0]![0];
  $('effortHint').textContent = /m3\.1/i.test(model)
    ? '该模型强制思考，只能调档位；档位越高越慢、思考 token 越多。'
    : /(^|[-_])m3$/i.test(model)
      ? '该模型只支持关闭或自适应。'
      : '该模型不支持思考参数，此项对它无效。';
}

function presetFor(baseUrl: string) {
  return PROVIDER_PRESETS.find((p) => p.baseUrl === baseUrl);
}

function readFormIntoProfile(): ApiProfile {
  const p = current();
  const model = $<HTMLInputElement>('model').value.trim() || defaultProfile().model;
  const efforts = effortOptions(model);
  const selected = $<HTMLSelectElement>('reasoningEffort').value as ReasoningEffort;
  return {
    ...p,
    label: $<HTMLInputElement>('label').value.trim() || p.label,
    protocol: $<HTMLSelectElement>('protocol').value as ApiProtocol,
    baseUrl: $<HTMLInputElement>('baseUrl').value.trim().replace(/\/+$/, ''),
    apiKey: $<HTMLInputElement>('apiKey').value.trim(),
    model,
    reasoningEffort: efforts.some(([v]) => v === selected) ? selected : efforts[0]![0],
  };
}

function stashForm(): void {
  const updated = readFormIntoProfile();
  profiles = profiles.map((p) => (p.id === updated.id ? updated : p));
}

function loadProfileToForm(): void {
  const p = current();
  $<HTMLInputElement>('label').value = p.label;
  $<HTMLSelectElement>('protocol').value = p.protocol;
  $<HTMLInputElement>('baseUrl').value = p.baseUrl;
  $<HTMLInputElement>('apiKey').value = p.apiKey;
  $<HTMLInputElement>('model').value = p.model;
  fillEfforts(p.model, p.reasoningEffort);
  fillModels(presetFor(p.baseUrl)?.models ?? []);
  $<HTMLInputElement>('apiKey').type = 'password';
  $('toggleKey').textContent = '显示';
  $('modelHint').textContent = '';
}

async function ensureHostPermission(baseUrl: string): Promise<boolean> {
  const origin = `${new URL(baseUrl).origin}/*`;
  const permissions = (chrome as unknown as {
    permissions?: {
      contains(p: { origins: string[] }): Promise<boolean>;
      request(p: { origins: string[] }): Promise<boolean>;
    };
  }).permissions;
  // Safari 不提供运行时主机权限：清单里声明的 host_permissions 直接生效
  if (!permissions) return true;
  try {
    if (await permissions.contains({ origins: [origin] })) return true;
    return await permissions.request({ origins: [origin] });
  } catch {
    return true;
  }
}

async function save(): Promise<boolean> {
  const updated = readFormIntoProfile();
  if (updated.baseUrl) {
    try {
      new URL(updated.baseUrl);
    } catch {
      setStatus('基址不是合法的网址', 'err');
      return false;
    }
    const granted = await ensureHostPermission(updated.baseUrl);
    if (!granted) {
      setStatus('未授权访问该基址，翻译会失败', 'err');
      return false;
    }
  }
  profiles = profiles.map((p) => (p.id === updated.id ? updated : p));
  const settings = await readSettings();
  await chrome.storage.local.set({
    settings: {
      ...settings,
      profiles,
      activeProfileId: activeId,
      displayMode: $<HTMLSelectElement>('displayMode').value as DisplayMode,
      widgetPosition: $<HTMLSelectElement>('widgetPosition').value as WidgetPosition,
      concurrency: Math.min(
        LIMITS.concurrencyMax,
        Math.max(1, Math.floor(Number($<HTMLInputElement>('concurrency').value)) || DEFAULT_SETTINGS.concurrency),
      ),
    },
  });
  return true;
}

async function loadModels(silent = false): Promise<void> {
  if (!silent) setStatus('拉取中…');
  const r = (await chrome.runtime.sendMessage({ type: 'list-models' })) as
    | { ok: boolean; models: string[]; message: string }
    | undefined;
  if (!r?.ok) {
    const message = r?.message ?? '后台无响应';
    $('modelHint').textContent = message;
    if (!silent) setStatus(message, 'err');
    return;
  }
  const preset = presetFor(current().baseUrl)?.models ?? [];
  fillModels([...new Set([...preset, ...r.models])]);
  $('modelHint').textContent = `${r.message}，点模型输入框即可从下拉里选`;
  if (!silent) setStatus(r.message, 'ok');
}

function renderList(id: string, hosts: string[], onRemove: (host: string) => void): void {
  const list = $<HTMLUListElement>(id);
  list.textContent = '';
  if (!hosts.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '（空）';
    list.appendChild(li);
    return;
  }
  for (const host of hosts) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = host;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ghost small';
    btn.textContent = '移除';
    btn.addEventListener('click', () => onRemove(host));
    li.append(span, btn);
    list.appendChild(li);
  }
}

async function refreshLists(): Promise<void> {
  const s = await readSettings();
  renderList('alwaysList', s.alwaysTranslateHosts, async (host) => {
    const settings = await readSettings();
    await chrome.storage.local.set({
      settings: { ...settings, alwaysTranslateHosts: settings.alwaysTranslateHosts.filter((h) => h !== host) },
    });
    await refreshLists();
  });
  renderList('disabledList', s.disabledHosts, async (host) => {
    const settings = await readSettings();
    await chrome.storage.local.set({
      settings: { ...settings, disabledHosts: settings.disabledHosts.filter((h) => h !== host) },
    });
    await refreshLists();
  });
}

async function refreshUsage(): Promise<void> {
  const usage = (await chrome.runtime.sendMessage({ type: 'get-usage' })) as
    | { requests: number; promptTokens: number; completionTokens: number; estimatedCost: number }
    | undefined;
  if (!usage) return;
  $('uRequests').textContent = String(usage.requests);
  $('uPrompt').textContent = usage.promptTokens.toLocaleString('zh-CN');
  $('uCompletion').textContent = usage.completionTokens.toLocaleString('zh-CN');
  $('uCost').textContent = `¥${usage.estimatedCost.toFixed(2)}`;
}

async function init(): Promise<void> {
  const s = await readSettings();
  profiles = s.profiles.length ? s.profiles : [defaultProfile()];
  activeId = profiles.some((p) => p.id === s.activeProfileId) ? s.activeProfileId : profiles[0]!.id;
  renderProfileSelect();
  renderPresets();
  loadProfileToForm();
  $<HTMLSelectElement>('displayMode').value = s.displayMode;
  $<HTMLSelectElement>('widgetPosition').value = s.widgetPosition;
  $<HTMLInputElement>('concurrency').value = String(s.concurrency);
  await refreshLists();
  await refreshUsage();

  $('profileSelect').addEventListener('change', () => {
    stashForm();
    activeId = $<HTMLSelectElement>('profileSelect').value;
    renderProfileSelect();
    loadProfileToForm();
    if (current().apiKey.trim()) void loadModels(true);
  });
  $('addProfile').addEventListener('click', () => {
    stashForm();
    const id = `p${Date.now().toString(36)}`;
    profiles = [...profiles, { ...defaultProfile(), id, label: `配置 ${profiles.length + 1}` }];
    activeId = id;
    renderProfileSelect();
    loadProfileToForm();
  });
  $('removeProfile').addEventListener('click', () => {
    if (profiles.length <= 1) {
      setStatus('至少保留一套配置', 'err');
      return;
    }
    profiles = profiles.filter((p) => p.id !== activeId);
    activeId = profiles[0]!.id;
    renderProfileSelect();
    loadProfileToForm();
  });
  $('preset').addEventListener('change', () => {
    const idx = $<HTMLSelectElement>('preset').value;
    if (idx === '') return;
    const preset = PROVIDER_PRESETS[Number(idx)];
    if (!preset) return;
    $<HTMLSelectElement>('protocol').value = preset.protocol;
    if (preset.baseUrl) $<HTMLInputElement>('baseUrl').value = preset.baseUrl;
    if (preset.models.length) {
      $<HTMLInputElement>('model').value = preset.models[0]!;
      fillEfforts(preset.models[0]!, 'medium');
    }
    fillModels(preset.models);
  });
  $('toggleKey').addEventListener('click', () => {
    const input = $<HTMLInputElement>('apiKey');
    input.type = input.type === 'password' ? 'text' : 'password';
    $('toggleKey').textContent = input.type === 'password' ? '显示' : '隐藏';
  });
  const onModelChange = () => {
    fillEfforts($<HTMLInputElement>('model').value.trim(), $<HTMLSelectElement>('reasoningEffort').value as ReasoningEffort);
  };
  $('model').addEventListener('change', onModelChange);
  $('model').addEventListener('input', onModelChange);

  $('save').addEventListener('click', async () => {
    if (await save()) {
      setStatus('已保存', 'ok');
      await refreshUsage();
    }
  });
  $('test').addEventListener('click', async () => {
    if (!(await save())) return;
    setStatus('测试中…');
    const r = (await chrome.runtime.sendMessage({ type: 'test-connection' })) as
      | { ok: boolean; message: string; latencyMs: number }
      | undefined;
    if (!r) {
      setStatus('后台无响应', 'err');
      return;
    }
    setStatus(r.ok ? `${r.message}，${(r.latencyMs / 1000).toFixed(1)} 秒` : r.message, r.ok ? 'ok' : 'err');
  });
  $('loadModels').addEventListener('click', () => void loadModels());
  $('clearCache').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'clear-cache' });
    setStatus('缓存已清除', 'ok');
  });
  $('clearKey').addEventListener('click', async () => {
    $<HTMLInputElement>('apiKey').value = '';
    if (await save()) setStatus('已清除当前配置的 API Key', 'ok');
  });

  // 有 Key 就自动拉一次模型列表，模型输入框的下拉不再是空的
  if (current().apiKey.trim()) void loadModels(true);
}

void init();
```

- [ ] **Step 4: 类型检查与构建**

Run: `npm run typecheck && npm run build`
Expected: 退出码 0；`dist/options.js` 生成。

- [ ] **Step 5: 提交**

```bash
git add src/options
git commit -m "feat: 设置页（Key、基址、模型、思考强度、测试连接、名单、用量）"
```

---

### Task 13: 端到端测试（Playwright + mock 服务）

**Files:**
- Create: `playwright.config.ts`、`tests/e2e/mock-server.ts`、`tests/e2e/article.ts`、`tests/e2e/fixtures.ts`、`tests/e2e/extension.spec.ts`

**Interfaces:**
- Consumes: `dist-e2e/`（Task 1 的 `npm run build:e2e`）、全部已实现模块
- Produces: 6 条端到端用例 + `shots/` 截图（Task 14 用）。

- [ ] **Step 1: 安装 Playwright 的 Chromium**

Run: `npx playwright install chromium`
Expected: 下载完成。若国内网络失败，改用镜像重试：`PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright npx playwright install chromium`。两条都失败时，跳过本任务的自动化，改按 Task 14 的人工冒烟清单验收，并在最终说明里写明。

- [ ] **Step 2: 写配置与 mock 服务**

```ts @file playwright.config.ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
});
```

```ts @file tests/e2e/mock-server.ts
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockServer {
  baseUrl: string;
  readonly requests: number;
  setMode(mode: 'ok' | 'unauthorized'): void;
  close(): Promise<void>;
}

const DICT: Record<string, string> = {
  'Home / Newsroom': '首页 / 新闻中心',
  'NVIDIA Announces Expanded National Security and Export Controls Compliance Programs': 'NVIDIA 宣布扩大国家安全与出口管制合规项目',
  'NVIDIA today announced an expansion of its national security and export control compliance programs to strengthen oversight of how its technology is sold, deployed and accessed worldwide.':
    'NVIDIA 今日宣布扩大其国家安全与出口管制合规项目，以加强对技术在全球范围内销售、部署和访问方式的监督。',
  'Protecting U.S. national security and advancing U.S. technological leadership are core priorities for NVIDIA, said Jensen Huang.':
    '保护美国国家安全、推进美国技术领导地位是 NVIDIA 的核心优先事项，黄仁勋表示。',
  'Supporting America First-and-Best Supply': '支持美国优先且最佳的供应',
  'NVIDIA has always supported first and best access to leading U.S. chips for customers in the U.S. and allied countries.':
    'NVIDIA 始终支持美国及盟国客户优先获得领先的美国芯片。',
  'Chief Compliance Officer: NVIDIA has created a new role.': '首席合规官：NVIDIA 设立了一个新职位。',
  'Vice President of Global Intelligence: NVIDIA has a new vice president.': '全球情报副总裁：NVIDIA 新设了一位副总裁。',
  Program: '项目',
  Scope: '范围',
  Compliance: '合规',
  Worldwide: '全球',
  'A brand new paragraph': '一个全新的段落',
};

const translate = (text: string): string => DICT[text] ?? '这是一段测试用的中文译文。';

export async function startMockServer(): Promise<MockServer> {
  const state = { requests: 0, mode: 'ok' as 'ok' | 'unauthorized' };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.end(JSON.stringify({ data: [{ id: 'MiniMax-M3.1-Flash' }, { id: 'MiniMax-M3' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        state.requests++;
        if (state.mode === 'unauthorized') {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: Array<{ content: string }> };
        const texts = JSON.parse(body.messages[1]!.content) as string[];
        res.end(
          JSON.stringify({
            id: 'mock',
            choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(texts.map(translate)) }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 10 },
            base_resp: { status_code: 0, status_msg: 'success' },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    get requests() {
      return state.requests;
    },
    setMode(mode) {
      state.mode = mode;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
```

- [ ] **Step 3: 写测试页面与夹具**

```ts @file tests/e2e/article.ts
export const ARTICLE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>NVIDIA Newsroom</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 720px; margin: 40px auto; padding: 0 16px; color: #1f2329; }
  h1 { font-size: 34px; line-height: 1.2; }
  h2 { font-size: 22px; margin-top: 32px; }
  p { font-size: 16px; line-height: 1.6; }
  blockquote { margin: 16px 0; padding-left: 16px; border-left: 3px solid #ddd; }
  table { border-collapse: collapse; margin: 16px 0; }
  td, th { border: 1px solid #ddd; padding: 8px 12px; font-size: 15px; }
  pre { background: #f6f6f6; padding: 12px; }
</style>
</head>
<body>
<nav>Home / Newsroom</nav>
<h1>NVIDIA Announces Expanded National Security and Export Controls Compliance Programs</h1>
<p>NVIDIA today announced an expansion of its national security and export control compliance programs to strengthen oversight of how its technology is sold, deployed and accessed worldwide.</p>
<blockquote>Protecting U.S. national security and advancing U.S. technological leadership are core priorities for NVIDIA, said Jensen Huang.</blockquote>
<h2>Supporting America First-and-Best Supply</h2>
<p>NVIDIA has always supported first and best access to leading U.S. chips for customers in the U.S. and allied countries.</p>
<ul>
  <li>Chief Compliance Officer: NVIDIA has created a new role.</li>
  <li>Vice President of Global Intelligence: NVIDIA has a new vice president.</li>
</ul>
<table>
  <tr><th>Program</th><th>Scope</th></tr>
  <tr><td>Compliance</td><td>Worldwide</td></tr>
</table>
<pre>nvidia --version</pre>
<p translate="no">Do not translate this paragraph.</p>
<p style="display:none">Hidden paragraph text.</p>
</body>
</html>`;
```

```ts @file tests/e2e/fixtures.ts
import { chromium, test as base, type BrowserContext, type Worker } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockServer, type MockServer } from './mock-server.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const extPath = path.join(root, 'dist-e2e');

export const test = base.extend<{ context: BrowserContext; sw: Worker; extId: string; mock: MockServer }>({
  mock: async ({}, use) => {
    const server = await startMockServer();
    await use(server);
    await server.close();
  },
  context: async ({ mock }, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
    });
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker');
    await sw.evaluate(async (baseUrl: string) => {
      await chrome.storage.local.set({
        settings: {
          profiles: [
            { id: 'p1', label: 'test', protocol: 'openai', baseUrl, apiKey: 'test-key', model: 'MiniMax-M3.1-Flash', reasoningEffort: 'max' },
          ],
          activeProfileId: 'p1',
          displayMode: 'bilingual',
          alwaysTranslateHosts: [],
          disabledHosts: [],
          widgetPosition: 'bottom-right',
          concurrency: 8,
        },
      });
    }, mock.baseUrl);
    await use(context);
    await context.close();
  },
  sw: async ({ context }, use) => {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker');
    await use(sw);
  },
  extId: async ({ sw }, use) => {
    await use(new URL(sw.url()).host);
  },
});

export { expect } from '@playwright/test';
```

- [ ] **Step 4: 写用例**

```ts @file tests/e2e/extension.spec.ts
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
```

- [ ] **Step 5: 运行端到端**

Run: `npm run test:e2e`
Expected: 7 条用例全部通过；`shots/` 下生成 3 张截图。

- [ ] **Step 6: 提交**

```bash
git add playwright.config.ts tests/e2e
git commit -m "test: 端到端（悬浮窗翻译、恢复、缓存、动态内容、模式切换、错误提示、截图）"
```

---

### Task 14: 视觉走查与打磨

**Files:**
- Modify（按需）: `src/content/content.css`、`src/content/widget.ts`

**Interfaces:**
- Consumes: Task 13 的 `shots/light.png`、`shots/dark.png`、`shots/widget.png`
- Produces: 与参考图一致的译文块视觉；悬浮窗三态可用。

- [ ] **Step 1: 看截图，对照参考图逐项检查**

用 `read` 工具查看 `shots/light.png`、`shots/dark.png`、`shots/widget.png`，与用户给的参考图逐项核对：虚线框、上下间距、字号比例、行高、标题加粗、列表项左侧竖线、表格单元顶部虚线、骨架是否占位不跳动、深色下对比度、悬浮窗圆钮与展开卡片是否干净。

- [ ] **Step 2: 改样式后重跑**

每改一处 `src/content/content.css` 或 `src/content/widget.ts`，重跑 `npm run test:e2e` 重新出图再看，直到与参考图一致。改动后 `npm test && npm run typecheck` 仍须全绿。

- [ ] **Step 3: 提交**

```bash
git add src/content
git commit -m "style: 视觉走查后的样式打磨"
```

---

### Task 15: 打包与使用说明

**Files:**
- Create: `scripts/zip.mjs`、`README.md`

**Interfaces:**
- Consumes: `dist/`（`npm run build`）
- Produces: `bilingual-translate-<版本>.zip`（只含 `dist/`）；团队安装说明。

- [ ] **Step 1: 写打包脚本**

```js @file scripts/zip.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(path.join(root, 'src/manifest.json'), 'utf8')).version;
const out = path.join(root, `bilingual-translate-${version}.zip`);
execFileSync('zip', ['-r', '-q', out, 'dist'], { cwd: root });
console.log(out);
```

- [ ] **Step 2: 写 README**

````md @file README.md
# 双语对照翻译

把外文网页翻译成中文，原文保留、译文带框换行排在原文下方。Chrome 扩展，翻译引擎是 MiniMax API，每人用自己的 Key。

## 安装（给同事）

1. 解压收到的 zip，得到 `dist/` 文件夹。
2. 打开 `chrome://extensions`，右上角开启「开发者模式」。
3. 点「加载已解压的扩展程序」，选中 `dist/`。
4. 点工具栏图标打开设置，粘贴你自己的 MiniMax API Key，点「保存并测试连接」。

## 使用

- 页面右下角有一个圆形「译」按钮：点一下翻译整页，再点一下恢复原文。
- 悬停展开：切换「双语 / 仅译文」、勾选「总是翻译此网站」、打开设置。
- 快捷键 `Alt+Shift+T`：翻译 / 恢复当前页。
- 设置页可配置多套接口（名称 / 协议 / 基址 / Key / 模型 / 思考强度），默认一套 MiniMax（OpenAI 兼容、M3.1-Flash、中等思考）；模型下拉在填好 Key 后自动拉取。

## 注意

- API Key 只存在本机浏览器里，只发往设置里填写的基址；Chrome 不加密扩展存储，同机其他扩展理论上可读。
- 页面正文会发送到 MiniMax 接口。合同、报价等敏感页面请加入「不显示悬浮窗」名单。
- 思考 token 按输出计费；思考强度越高越慢、越贵。

## iOS（Safari 扩展）

工程在 `safari/BilingualTranslate/BilingualTranslate.xcodeproj`，由 Apple 官方转换器从 Chrome 扩展生成。

```bash
npm run build:safari   # 构建 dist-safari 并同步到 Xcode 工程的扩展资源目录
```

在 Xcode 里打开工程 → Signing & Capabilities 选你的 Apple ID 作为 Team → 选 iPhone → Run；手机上到「设置 → 通用 → VPN 与设备管理」信任一次，再到「设置 → Safari → 扩展」启用。免费 Apple ID 签名的 App 7 天后过期，需重新签名。

## 开发

```bash
npm install
npm run build        # 产出 dist/
npm run build:e2e    # 产出 dist-e2e/（多两条本地 mock 主机权限）
npm test             # 单元测试
npm run typecheck
npm run test:e2e     # 端到端（需先 npx playwright install chromium）
npm run zip          # 打包分发
```

设计文档：`docs/superpowers/specs/2026-11-30-bilingual-translate-design.md`
实施计划：`docs/superpowers/plans/2026-11-30-bilingual-translate.md`
````

- [ ] **Step 3: 打包并确认不含密钥**

Run: `npm run zip && unzip -l bilingual-translate-0.1.0.zip | head -20`
Expected: 包内只有 `dist/` 下的文件；没有任何 Key、`node_modules`、源码。

- [ ] **Step 4: 提交**

```bash
git add scripts/zip.mjs README.md
git commit -m "chore: 打包脚本与使用说明"
```

---

## 自检记录

- 规格覆盖：spec 第 1–20 节逐节对应到任务——目标与验收（Task 13/14）、范围（全部任务）、决策（Task 1/8/9/10）、架构（Task 9/11）、目录（Task 1）、manifest（Task 1）、设置（Task 6/12）、抽取（Task 3）、视觉（Task 4/10/14）、调度（Task 5/11）、管线（Task 7/8）、提示词（Task 2/8）、错误处理（Task 8）、界面（Task 10/12）、安全（Task 6/8/9/12）、费用与限流（Task 6/8）、测试（Task 2–11/13）、分发（Task 15）、风险（各任务内的降级与回退）、待实测事项（Task 13 之后的真实冒烟）。
- 占位符：无 TBD / TODO；每个代码步骤都带完整文件内容或完整命令。
- 类型一致：`Settings` / `PublicSettings`（Task 2）在 Task 6/9/11/12 一致；`Unit`（Task 3）在 Task 4/11 一致；`TranslateResponse`（Task 2）在 Task 8/11 一致；`WidgetState`（Task 10）在 Task 11 一致；消息类型（Task 9）在 Task 11/12 一致；`planBatches` 泛型（Task 5）在 Task 8/11 一致。
- 已知偏差：spec 第 9.1 节提到参考图里标题译文带「标签页」样式，本计划按「加粗虚线框」实现（空框加标签在真实页面上显得破碎），如需还原参考图的标签样式，在 Task 14 视觉走查时调整。
