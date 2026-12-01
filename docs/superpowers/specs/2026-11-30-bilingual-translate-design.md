# 网页双语对照翻译插件 · 设计文档（spec）

- 日期：2026-11-30（第 2 版，按 Kerwin 当日两条修订整体重写）
- 状态：待 Kerwin 审阅
- 形态：Chrome 扩展（Manifest V3）
- 项目目录：`/Users/minimax/.mavis/workspace/bilingual-translate/`（独立 git 仓库）

## 1. 目标与成功标准

把电脑端 Chrome 里打开的外文网页翻译成中文：页面边缘常驻一个悬浮窗，点一下就翻译整页；原文保留，译文带框、换行排在原文下方，呈现参考图那种双语对照。**美观是这个项目最大的价值**，视觉按第 9 节执行并逐项走查。

成功标准（验收时逐条实测）：

1. 参考图同款页面（NVIDIA Newsroom 新闻稿）：英文段落下方紧跟虚线框中文译文；标题译文加粗；列表项译文为左侧竖线；每段各占一行，版式与参考图一致。
2. 悬浮窗常驻页面右下角，点一下开始翻译整页，再点一下恢复原文。
3. 原文 DOM 与样式不被破坏；恢复后页面与翻译前完全一致（端到端测试对比 `document.body.innerHTML`）。
4. 点击后 1 秒内视口内单元出现占位骨架和悬浮窗进度；不一次性翻译整页。第一条译文出现时间取决于模型与思考强度（默认 M3.1-Flash + max 思考，以实测为准并记录）。
5. 页面处于翻译状态时，新内容进入或接近视口后 2 秒内被翻译；滚动到下半部分时该部分被翻译。
6. 「仅译文」模式隐藏原文，切回「双语」后恢复。
7. Key 错误、余额不足、限流时，译文块与悬浮窗给出明确提示，不无限重试。
8. 同一页面二次翻译命中缓存，不再发请求（端到端测试用 mock 服务计数验证）。
9. 分发包不含任何 Key。
10. 视觉走查通过：浅色 / 深色各截一张整页图，与参考图对照框线、间距、字号、行高、标题与列表样式。

## 2. 范围

做（v1）：

- 悬浮窗触发：点一下翻译整页 / 恢复原文；可选「此网站总是自动翻译」
- 双语 / 仅译文两种显示模式
- 译文块视觉：虚线框、换行、标题加粗、列表左竖线、占位骨架、深浅色自适应
- 设置页：自己的 API Key、基址、模型、思考强度、测试连接、本月用量与估算费用
- 本地翻译缓存

不做（v1）：

- PDF 页面、视频字幕、划词翻译、术语表 / 自定义词典
- Chrome 应用商店上架、团队统一 Key 的中转服务
- 移动端、多语言界面
- 悬浮窗拖拽（位置在设置里选）

## 3. 已确认的关键决策

| 决策 | 结论 | 依据 |
| :- | :- | :- |
| 形态 | Chrome 插件，不是 Mini App | Mini App 碰不到用户自己 Chrome 里已打开的网页 |
| 触发方式 | 常驻悬浮窗，点一下翻译整页；「此网站总是自动翻译」可选 | Kerwin 指定，参考沉浸式翻译 |
| 翻译引擎 | 多套接口配置：OpenAI 兼容（MiniMax / DeepSeek / Kimi / 智谱 / 通义 / OpenRouter / Ollama…）或 Anthropic 协议（Claude 官方、MiniMax Anthropic 端点）；每人用自己的 Key | Kerwin 指定；插件包不含 Key |
| 翻译管线 | 方案 A：批量 JSON | 每页 3–8 次请求，契合官方「合批」建议 |
| 模型 | 用户可选，全部为 MiniMax；默认 `MiniMax-M3.1-Flash` | Kerwin 指定 |
| 思考强度 | 用户可选；默认 `medium`（中） | Kerwin 指定 |
| 默认基址 | `https://api.minimaxi.com/v1` | 官方 OpenAI 兼容端点；设置页可改 |
| 工具栏图标 | 点击打开设置页（不做 popup） | 页面内交互全部交给悬浮窗，少一个要打磨的界面 |

## 4. 架构

```
网页（content script，隔离世界）          后台（service worker）              MiniMax
 抽取翻译单元 ── 批次 JSON ──▶  队列 / 缓存 / 限流 ── HTTPS ──▶  POST /v1/chat/completions
 插入译文块   ◀── 译文数组 ───  校验对齐 / 重试 / 降级 ◀────────  用户选定的模型与思考强度
 悬浮窗（Shadow DOM）
```

- content script 只负责 DOM：悬浮窗、抽取、插入、监听。不接触 Key。
- service worker 负责一切网络与存储：读 Key、调接口、缓存、限流、用量统计。
- 页面里的脚本永远拿不到 Key，也拿不到扩展的存储。

## 5. 目录结构

```
bilingual-translate/
├── package.json / tsconfig.json / build.mjs
├── src/
│   ├── manifest.json
│   ├── background/  index.ts  translator.ts  queue.ts  cache.ts  settings.ts  usage.ts
│   ├── content/     index.ts  extract.ts  inject.ts  batcher.ts  observer.ts  widget.ts  content.css
│   ├── options/     options.html  options.ts  options.css
│   └── shared/      types.ts  messages.ts  hash.ts  lang.ts  constants.ts
├── scripts/         make-icons.mjs  zip.mjs
├── tests/           extract.test.ts  inject.test.ts  batcher.test.ts  translator.test.ts  cache.test.ts
│                    e2e/ mock-server.mjs  fixtures/*.html  extension.spec.mjs
└── docs/superpowers/specs/2026-11-30-bilingual-translate-design.md
```

技术栈：TypeScript + esbuild（打包）、`node --test` + jsdom（单元）、Playwright + Chromium（端到端与截图）。无运行时依赖。

## 6. manifest 与权限

```json
{
  "manifest_version": 3,
  "name": "双语对照翻译",
  "version": "0.1.0",
  "permissions": ["storage"],
  "host_permissions": ["https://api.minimaxi.com/*", "https://api.minimax.cn/*", "https://api.minimax.io/*"],
  "optional_host_permissions": ["https://*/*"],
  "background": { "service_worker": "background.js", "type": "module" },
  "content_scripts": [{
    "matches": ["<all_urls>"], "js": ["content.js"], "css": ["content.css"], "run_at": "document_idle"
  }],
  "action": { "default_title": "双语对照翻译（点击打开设置）" },
  "options_page": "options.html",
  "commands": { "toggle-translate": { "suggested_key": { "default": "Alt+Shift+T" }, "description": "翻译 / 恢复当前页" } }
}
```

- `<all_urls>` 只用于注入 content script；网络请求只允许发往配置的基址。
- 自定义基址走 `optional_host_permissions`，在设置页保存时由用户点击授权。
- `chrome://`、`chrome-extension://`、Chrome 应用商店页面无法注入，悬浮窗不会出现。

## 7. 数据模型与设置

```ts
interface Settings {
  apiKey: string;                 // 仅后台可读，不下发给 content script
  baseUrl: string;                // 默认 https://api.minimaxi.com/v1
  model: string;                  // 默认 MiniMax-M3.1-Flash
  reasoningEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';   // 默认 medium
  displayMode: 'bilingual' | 'translation-only';                  // 默认 bilingual
  alwaysTranslateHosts: string[]; // 打开即自动翻译的域名，默认空
  disabledHosts: string[];        // 不显示悬浮窗的域名，默认空
  widgetPosition: 'bottom-right' | 'bottom-left' | 'right-middle';
  concurrency: number;
}
```

存储：全部在 `chrome.storage.local`。命名空间：`settings`、`usage`、`c:<hash>`（缓存）。

## 8. 页面侧：抽取翻译单元

```ts
interface Unit {
  id: string;                       // 本页唯一
  el: HTMLElement;                  // 块级宿主
  kind: 'heading' | 'paragraph' | 'list-item' | 'quote' | 'cell' | 'caption' | 'other';
  segments: string[];               // 原文；<br> 与超长段落会切成多段
  fontSize: number;                 // 原文计算字号（px），用于让译文与原文视觉协调
}
```

算法：

1. `TreeWalker` 遍历 `document.body` 的文本节点。
2. 跳过：`script / style / noscript / template / code / pre / kbd / samp / var / textarea / input / select / option / svg / math / canvas / iframe`、`[contenteditable]`、`[translate="no"]`、`.notranslate`、`[aria-hidden="true"]`、插件自己的 `.bt-trans` / `.bt-wrap` 内的节点；不可见节点（`getClientRects().length === 0`）；去空白后不含任何字母（`/\p{L}/u`）的节点；CJK 字符占比 > 0.5 的节点（已是中文）。
3. 宿主 = 文本节点向上找到的第一个块级祖先：`display` 属于 `block / list-item / table-cell / table-caption / flow-root / flex / grid`。
4. 如果这个祖先内部还有块级后代（说明它是容器而不是叶子段落，如 `<div>导语 <p>正文</p></div>` 里的「导语」），不把整个容器当单元：把该文本节点包进 `<span class="bt-wrap">`（CSS `all: unset`，不改变排版），以这个 span 作为宿主。
5. 文本规范化：`\s+` 折叠为单个空格并 trim。
6. 换行：单元内遇到 `<br>` 就切一段，每段是一条独立翻译条目；译文块内按换行渲染（对应「带框、换行」）。
7. 长度：单元文本 ≥ 2 字符才保留；单段 > 1000 字符按句号 / 问号 / 叹号边界继续切。
8. 每个宿主只处理一次（`WeakSet`）；每页上限 300 个单元，超出部分不翻并在悬浮窗提示。

## 9. 视觉设计（本项目的核心）

### 9.1 译文块

```css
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
```

主题：底色始终透明；注入时沿祖先找到第一个不透明底色，按亮度选深色 / 浅色的文字与边框色——深色底页面用浅色字，浅色底页面用深色字，不跟随操作系统设置。

字号：注入时读取原文的 `getComputedStyle(el).fontSize`，写进 `--bt-size`（段落取 0.95 倍，标题取 1 倍），译文与原文视觉上同级，不会忽大忽小。

按类型变化：

| 类型 | 样式 |
| :- | :- |
| 段落 | 虚线框、直角、无底色（如上） |
| 标题 | 虚线框 + 加粗；H2–H6 宽度收缩到文字宽度，H1 占满一行 |
| 列表项 | 虚线框，随列表文字缩进 |

插入方式三态：`sibling`（默认，宿主后面插兄弟节点）、`child`（`li`/`td`/`th` 一律如此，或父级是 flex/grid 且宿主自身不是 flex/grid 容器时：包住原有子节点、译文追加在宿主内部）、`append`（宿主自身也是 flex/grid 容器且父级也是：直接追加到宿主末尾）。**父级是 flex/grid 时绝不新增兄弟节点**（否则会多出一个网格/弹性项把原布局挤坏）；**`ul`/`ol`/`table` 里也绝不插兄弟节点**（会多出非法子节点）。
| 引用 | 虚线框 |
| 表格单元 | 虚线框 |
| 图注 | 虚线框 + 灰色 + 字号 0.9 倍 |

状态：

| 状态 | 表现 |
| :- | :- |
| 翻译中 | 骨架：两条 14px 高的圆角灰条 + 微光扫过动画（1.4s 循环），高度先占住，译文到达时不跳动 |
| 完成 | 骨架淡出（180ms），译文淡入 |
| 失败 | 边框与文字转红，显示「翻译失败 · 点击重试」 |
| 需要设置 | 显示「未设置 API Key · 点击设置」 |

### 9.2 悬浮窗

- 宿主 `<div id="bt-widget-host">` 挂在 `document.documentElement` 下，`position: fixed; z-index: 2147483647;`，用 Shadow DOM（`open`）隔离样式，页面 CSS 影响不到它，它也影响不到页面。
- 折叠态：48×48 圆形按钮，深色毛玻璃（`background: rgba(20, 22, 26, .72); backdrop-filter: blur(12px)`），白色「译」字（18px / 600），1px 半透明描边，阴影 `0 6px 20px rgba(0, 0, 0, .18)`；空闲时 `opacity: .78`，悬停 `opacity: 1` 且放大到 1.06（160ms 缓动）。
- 展开态（悬停或聚焦）：横向药丸（高 48，圆角 24），依次为主按钮「翻译本页」/「显示原文」、分隔线、模式切换「双语 / 仅译文」、「设置」图标按钮；宽度 200ms 过渡。
- 翻译中：按钮外圈 SVG 环形进度，中心显示「12/38」。
- 完成：中心短暂显示对勾（1.5s）后回到「译」字，右上角留一个小绿点表示本页已翻译。
- 出错：右上角红点，悬停提示原因，点击打开设置。
- 位置：默认右下（距边 20 / 24px），设置里可选左下、右侧居中。
- 深浅色跟随 `prefers-color-scheme`；打印时隐藏；可键盘聚焦（Enter / Space 触发）。

### 9.3 动效与克制

- 只用 opacity / transform / width 过渡，不用会影响页面布局的动画。
- 尊重 `prefers-reduced-motion: reduce`：关闭微光与缩放。
- 所有样式带 `bt-` 前缀并以 `all: unset` 起步，避免被页面样式污染，也不污染页面。

## 10. 页面侧：调度与触发

- 悬浮窗常驻（域名在 `disabledHosts` 的除外）。点击主按钮 = 翻译整页；再点 = 恢复原文。快捷键 `Alt+Shift+T` 同效。
- `alwaysTranslateHosts` 里的域名在页面打开后自动翻译；默认空，即默认完全由用户点击触发。
- 按视口逐步翻译：扫描出全部单元 → 只为进入或接近视口（IntersectionObserver，上下各 400px）的单元插入骨架并分批发送 → 滚动时新进入视口的单元再排队翻译；首屏之外的单元在滚动到之前不请求、不占位。
- 分批：首批 ≤ 3 个条目且 ≤ 300 字符（最快出第一条译文）；其后每批 ≤ 20 个条目且 ≤ 2000 字符。
- 动态内容：`MutationObserver`（childList + subtree + characterData），只把译文块与悬浮窗视为插件自身节点，防抖 400ms。新增节点按「最近的块级祖先」扫描（这样追加到行内的内容也能翻），已知宿主按元素去重、同一回调里同一扫描根只扫一遍；新增或改写的内容落在已翻译单元里时，该单元重新翻译。
- 单页应用路由：优先用 `navigation` API 监听，缺失时每 500ms 比对 `location.href`；URL 变化后若本页处于翻译状态则清空并重新扫描，否则只复位悬浮窗状态。
- 每次翻译调用是一条 `chrome.runtime.sendMessage({type:'translate', items})`；后台被回收导致失败时重试一次（重试会唤醒后台）。

## 11. 后台：翻译管线

请求按当前配置的协议分发。OpenAI 兼容：

```http
POST {baseUrl}/chat/completions
Authorization: Bearer {apiKey}
Content-Type: application/json

{
  "model": "MiniMax-M3.1-Flash",
  "messages": [
    { "role": "system", "content": "<见第 12 节>" },
    { "role": "user", "content": "[\"text 1\",\"text 2\",...]" }
  ],
  "reasoning_effort": "max",
  "stream": false,
  "max_completion_tokens": 32768
}
```

思考参数按模型能力映射（官方文档：M3.1-Flash 强制思考、只接受 `reasoning_effort`；M3 用 `thinking`，不接受 `reasoning_effort`）：

| 模型 | 思考强度选项 | 请求参数 |
| :- | :- | :- |
| MiniMax-M3.1-Flash | low / medium / high / xhigh / max | `reasoning_effort: <档位>` |
| MiniMax-M3 | 关闭 / 自适应 | `thinking: {type: "disabled"}` 或 `{type: "adaptive"}` |
| 其他模型 | 跟随模型默认 | 不传思考参数 |

- 若接口对思考参数返回 400 / 2013，去掉该参数重试一次，并在本次会话内记住该模型不支持。
- 超时 180s（max 思考下批次耗时长，AbortController）。

校验与降级（每批）：

1. 去掉可能的 ```json 代码块包裹，取首个 `[` 到最后一个 `]`，`JSON.parse`。
2. 数组长度必须等于输入条数；元素必须是字符串（容忍 `{text: "..."}` 形式）。
3. 失败 → 原样重试 1 次 → 仍失败 → 批次对半拆开递归 → 单条仍失败 → 该条标记失败，译文块显示「翻译失败 · 点击重试」。

队列与限流：默认并发 8（设置里可调 1–16）；遇到 429 或 `base_resp.status_code = 1002 / 2045 / 2062` 时把并发临时减半、20 秒后恢复，并指数退避 1s → 2s → 4s，最多 3 次。

缓存：键 `c:` + sha256(`model\0reasoningEffort\0zh-CN\0原文`).slice(0, 32)；值 `{t: 译文, at: 时间戳}`。每批先批量查缓存，命中部分不进入请求。上限 5000 条，超限时按 `at` 删除最旧的 20%。`storage.local` 不加 `unlimitedStorage`（5,000 条约 1.5 MB，远低于 10 MB 配额）。

用量：每次成功响应后累加 `usage`（prompt_tokens / completion_tokens / 请求数），按月分桶；费用按第 16 节价目表估算。`completion_tokens` 含思考 token，统计里单列「其中思考」一项（接口未拆分时按总量计）。

## 12. 提示词

System：

```
你是专业的中文译者。用户会给你一个 JSON 数组，数组每个元素是一段待翻译的文本。
请把每个元素翻译成简体中文（zh-CN）。
规则：
1. 只输出一个 JSON 数组，不要输出任何解释、前后缀或 Markdown 代码块。
2. 输出数组的元素数量和顺序必须与输入完全一致。
3. 保留公司名、产品名、型号、缩写的原文（如 NVIDIA、GPU、SLA）；首次出现时可写成「原文（中文）」，其后用原文。
4. 数字、日期、金额按中文习惯书写（如 2026 年 11 月 30 日）。
5. 原文已是中文的元素原样返回。
```

User：`JSON.stringify(texts)`。

## 13. 错误处理

| 情况 | 判定 | 表现 | 后台行为 |
| :- | :- | :- | :- |
| 未设置 Key | 设置里 `apiKey` 为空 | 译文块「未设置 API Key · 点击设置」；悬浮窗红点 | 不发请求 |
| Key 无效 | HTTP 401/403，或 `base_resp` 1004 / 2049 | 「API Key 无效 · 点击设置」 | 停止本轮全部批次 |
| 余额不足 | `base_resp` 1008 / 2053 / 2067 | 「账户余额不足」 | 停止本轮全部批次 |
| 限流 | HTTP 429，或 1002 / 2045 / 2062 | 退避后重试；耗尽则「请求过于频繁，请稍后重试」 | 指数退避 3 次 |
| 模型不可用 | 2022 / 2061 / 2068 / 2069 | 「模型不可用，请在设置里更换模型」 | 停止本轮 |
| 参数错误 | 2013 | 无感 | 去掉思考参数重试一次 |
| 内容涉敏 | 1026 / 1027 | 该条「内容无法翻译」 | 不重试 |
| 系统错误 / 超时 | 1000 / 1001 / 1024 / 1033 / 2064 / 2066 / 5xx / 网络失败 | 该批「翻译失败 · 点击重试」 | 退避重试 3 次 |
| 单条对齐失败 | 拆批后仍失败 | 该条「翻译失败 · 点击重试」 | 记 `console.warn`（不含原文） |

错误码来源：[MiniMax 错误码查询](https://platform.minimaxi.com/docs/api-reference/errorcode.md)。

## 14. 界面

悬浮窗（第 9.2 节）：翻译本页 / 显示原文、双语 / 仅译文切换、设置入口、进度与错误状态、「此网站总是自动翻译」勾选项。

设置页（options）：

- API Key（密码框 + 显示/隐藏；保存后只显示掩码）
- 基址（默认 `https://api.minimaxi.com/v1`，备选 `https://api.minimax.cn/v1`、`https://api.minimax.io/v1`，可手填）
- 模型（填好 Key 后从 `GET {baseUrl}/models` 拉取，只列 MiniMax 语言模型；也可手填。默认 `MiniMax-M3.1-Flash`）
- 思考强度（选项随模型变化，见第 11 节；默认 `max`）
- 「测试连接」：发一条极短翻译，返回成功 / 失败原因 + 延迟
- 默认显示模式、悬浮窗位置
- 「此网站总是自动翻译」名单、「不显示悬浮窗」名单（可删除）
- 本月用量：请求数、输入 / 输出 token、其中思考 token、估算费用
- 「清除缓存」「清除 Key」

## 15. 安全与隐私

- Key 明文存于 `chrome.storage.local`（Chrome 不加密扩展存储）；同机其他扩展理论上可读。这是「各自 Key、不做中转」的固有代价，设置页会写明。
- Key 只发往用户配置的基址；不进日志、不进缓存键、不进分发包、不下发给 content script。
- 页面正文会发送到 MiniMax 接口。合同、报价等敏感页面建议加入「不显示悬浮窗」名单。
- 译文块只用 `textContent` 写入；不使用 innerHTML；不向页面注入脚本；无第三方脚本、无统计上报、无远程代码。

## 16. 费用与限流

官方价目（国内，人民币 / 百万 tokens，2026-11-30 读取）：

| 模型 | 输入 | 输出 | 缓存读取 |
| :- | :-: | :-: | :-: |
| MiniMax-M3.1-Flash | 1.00 | 4.00 | 0.10 |
| MiniMax-M3（≤ 512k 输入，永久五折） | 2.10 | 8.40 | 0.42 |

思考 token 按输出计费。默认档（M3.1-Flash + max 思考）的每页成本主要取决于思考 token 数，粗估：每批思考 3,000 tokens、每页 8 批 → 24,000 tokens × ¥4/百万 ≈ ¥0.10/页；关掉思考或用 M3 关思考时约 ¥0.01–0.02/页。**具体数字以实现后实测为准**，设置页会显示本月实际用量与估算费用。

限流（官方）：M3 / M3.1-Flash 充值用户 200 RPM、1000 万 TPM；免费用户 20 RPM、100 万 TPM。批量方案每页 3–8 次请求，两种账户都够用。

来源：[定价概览](https://platform.minimaxi.com/docs/pricing/overview.md)、[速率限制](https://platform.minimaxi.com/docs/guides/rate-limits.md)、[思考控制](https://platform.minimax.cn/docs/api-reference/text-openai-api)。

## 17. 测试与验收

单元（`node --test` + jsdom）：

- 抽取：段落 / 标题 / 列表 / 表格 / 混合块（导语 + 子块）/ `<br>` 分段 / 跳过代码与表单 / 已是中文 / 隐藏元素 / 超长切句 / 每页上限。
- 插入：两种方式、骨架→译文、恢复后 `innerHTML` 与初始完全一致、仅译文模式。
- 分批：首批与后续批的条数 / 字符上限。
- 管线：正常数组、代码块包裹、长度不一致、非法 JSON、拆半、单条失败、429 退避、200 但 `base_resp` 非 0、思考参数 400 后回退、思考参数按模型映射。
- 缓存：命中不请求、上限淘汰。

端到端（Playwright + 本地 mock 服务，mock 把每条原文原样回传并计数）：

- 启动方式：`chromium.launchPersistentContext('', { channel: 'chromium', args: ['--disable-extensions-except=dist', '--load-extension=dist'] })`。普通 `browser.newContext()` 不会加载扩展。
- 测试页面用 `context.route()` 提供固定 HTML（Chrome 按 URL 注入 content script，不依赖真实站点）。
- 设置页以 `chrome-extension://<扩展 id>/options.html` 当普通页面打开测试；扩展 id 取自 service worker 的 URL。
- 后台用 `serviceWorker.evaluate()` 读写 `chrome.storage`、发消息。
- 断言前先等正向信号（悬浮窗就绪标记、storage 写入完成），避免「数量为 0」这类假通过。
- 用例：悬浮窗点击后段落 / 标题 / 列表 / 表格都被翻译且原文不变；再点恢复原样；再点翻译命中缓存、mock 请求数不增加；页面 2 秒后追加内容被翻译；切换仅译文模式；Key 错误时页面提示。

视觉走查：Playwright 截取浅色 / 深色整页图 + 悬浮窗三态（折叠 / 展开 / 翻译中）特写，由我对照参考图逐项检查第 9 节的样式。

真实冒烟：你在设置页填自己的 Key 后，我用你的 Chrome 打开参考图那个 NVIDIA 页面，与参考图逐项对照，并记录首条译文耗时与 token 用量。

## 18. 分发

- `npm run zip` 产出 `bilingual-translate-<版本>.zip`（只含 `dist/`，不含源码、Key、`node_modules`）。
- 每位同事：解压 → `chrome://extensions` → 右上角开启「开发者模式」→「加载已解压的扩展程序」→ 选文件夹 → 点工具栏图标 → 设置 → 粘贴自己的 Key。
- 更新：重发 zip，各自重新加载。
- iOS：工程在 `safari/BilingualTranslate/`，由 `safari-web-extension-converter` 从 `dist/` 生成（`npm run build:safari` 构建 `dist-safari` 并同步到工程资源目录）。Safari 侧差异：去掉 `background.type`（不支持模块后台）、去掉 `commands`（iOS 无键盘命令）、`chrome.permissions` 不存在时直接放行（清单里的 host_permissions 直接生效）、悬浮窗底部加 `env(safe-area-inset-bottom)`。Key 仍只在后台使用。
- 品牌版 Chrome 自 Chrome 137 起移除了命令行 `--load-extension`（[官方公告](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/1-g8EFx2BBY/m/S0ET5wPjCAAJ)），Chromium 与 Chrome for Testing 仍支持。所以同事安装走上面的手动加载，自动化测试用 Playwright 自带的 Chromium。

## 19. 风险与应对

| 风险 | 应对 |
| :- | :- |
| 模型偶尔返回格式不齐 | 四级降级：校验 → 重试 → 拆半 → 逐条 |
| 注入译文破坏原页面排版 | 作用域样式 + 两种插入方式 + 单元测试覆盖刁钻结构；出问题一键恢复 |
| max 思考下等待时间长 | 点击即出骨架 + 悬浮窗进度；首批只放 3 条；实测后若过慢，在设置里调低思考强度或换 M3 即可，无需改代码 |
| 悬浮窗遮挡页面内容 | 位置可选；空闲时半透明；打印隐藏 |
| 后台 service worker 被回收 | 每次调用是独立消息，失败重试一次即唤醒 |
| 端到端测试依赖下载 Chromium（国内网络可能慢或失败） | 失败则改为人工冒烟清单，单元测试仍全量跑 |
| Key 明文存储 | 已在第 15 节写明；需要更强隔离时改走团队中转（v2） |

## 20. 实现时需实测确认的事项

1. 你的 Key 属于哪个基址（`api.minimaxi.com` / `api.minimax.cn` / `api.minimax.io`）——「测试连接」按钮会给出结论。
2. `GET {baseUrl}/models` 返回的模型清单里有哪些 MiniMax 语言模型（设置页据此生成下拉）。
3. M3.1-Flash + max 思考时，每批的实际耗时、思考 token 数与每页成本（写入第 16 节，替换粗估）。
4. M3 是否如文档所述不接受 `reasoning_effort`（不接受则按第 11 节映射，收到 2013 自动回退）。
5. 账户是充值用户还是免费用户（决定 200 RPM 还是 20 RPM）。
6. Playwright Chromium 能否在本机网络下下载成功。
