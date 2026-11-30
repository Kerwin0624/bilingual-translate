# 网页双语对照翻译插件 · 设计文档（spec）

- 日期：2026-11-30
- 状态：待 Kerwin 审阅
- 形态：Chrome 扩展（Manifest V3）
- 项目目录：`/Users/minimax/.mavis/workspace/bilingual-translate/`（独立 git 仓库）

## 1. 目标与成功标准

把电脑端 Chrome 里打开的外文网页翻译成中文，原文保留、译文紧跟其下，呈现参考图那种双语对照效果。

成功标准（验收时逐条实测）：

1. 在参考图同款页面（NVIDIA Newsroom 新闻稿）上，英文段落下方紧跟虚线框中文译文，标题、列表项也被翻译，版式与参考图一致。
2. 原文 DOM 与样式不被破坏；关闭后页面完全恢复原样（端到端测试里对比开关前后的 `document.body.innerHTML`）。
3. 真实 Key 下，首屏第一条译文 5 秒内出现（实测不达标时先把首批再缩小，仍不达标则改流式）。
4. 滚动加载 / 异步插入的新内容，出现后 2 秒内被翻译。
5. 「仅译文」模式可隐藏原文，切回「双语」后原文恢复。
6. Key 错误、余额不足、限流时页面给出明确提示，不无限重试。
7. 同一页面二次打开命中缓存，不再发请求（端到端测试用 mock 服务计数验证）。
8. 分发包（zip）里不含任何 Key。

## 2. 范围

做（v1）：

- 网页正文英译中（目标语言固定 zh-CN；源语言不限定，模型自动识别）
- 双语 / 仅译文两种显示模式
- 外文页面自动翻译 + 当前页一键开关 + 快捷键 + 按域名关闭
- 设置页：自己的 API Key、基址、模型、测试连接、本月用量与估算费用
- 本地翻译缓存

不做（v1）：

- PDF 页面、视频字幕、划词翻译、术语表 / 自定义词典
- Chrome 应用商店上架、团队统一 Key 的中转服务
- 移动端、多语言界面

## 3. 已确认的关键决策

| 决策 | 结论 | 依据 |
| :- | :- | :- |
| 形态 | Chrome 插件，不是 Mini App | Mini App 跑在 MCode 面板里，碰不到用户自己 Chrome 里已打开的网页 |
| 翻译引擎 | MiniMax API，每人用自己的 Key | 用户选择；插件包不含 Key |
| 触发方式 | 外文页面自动双语，可一键关 | 用户选择 |
| 翻译管线 | 方案 A：批量 JSON | 每页 3–8 次请求，契合官方「合批」建议 |
| 默认模型 | `MiniMax-M3` + `thinking: {type: "disabled"}` | M3 可关思考（快、省）；M3.1-Flash 强制思考 |
| 默认基址 | `https://api.minimaxi.com/v1` | 官方 OpenAI 兼容端点；设置页可改 |

## 4. 架构

```
网页（content script，隔离世界）          后台（service worker）              MiniMax
  抽取翻译单元 ── 批次 JSON ──▶  队列 / 缓存 / 限流 ── HTTPS ──▶  POST /v1/chat/completions
  插入译文块   ◀── 译文数组 ───  校验对齐 / 重试 / 降级 ◀────────  MiniMax-M3（关思考）
```

- content script 只负责 DOM：抽取、插入、监听、开关。不接触 Key。
- service worker 负责一切网络与存储：读 Key、调接口、缓存、限流、用量统计。
- 页面里的脚本（页面自身 JS）永远拿不到 Key，也拿不到扩展的存储。

## 5. 目录结构

```
bilingual-translate/
├── package.json / tsconfig.json / build.mjs
├── src/
│   ├── manifest.json
│   ├── background/  index.ts  translator.ts  queue.ts  cache.ts  settings.ts  usage.ts
│   ├── content/     index.ts  extract.ts  inject.ts  batcher.ts  observer.ts  content.css
│   ├── popup/       popup.html  popup.ts  popup.css
│   ├── options/     options.html  options.ts  options.css
│   └── shared/      types.ts  messages.ts  hash.ts  lang.ts  constants.ts
├── scripts/         make-icons.mjs  zip.mjs
├── tests/           extract.test.ts  inject.test.ts  batcher.test.ts  translator.test.ts  cache.test.ts
│                    e2e/ mock-server.mjs  fixtures/*.html  extension.spec.mjs
└── docs/superpowers/specs/2026-11-30-bilingual-translate-design.md
```

技术栈：TypeScript + esbuild（打包）、`node --test` + jsdom（单元）、Playwright + Chromium（端到端）。无运行时依赖。

## 6. manifest 与权限

```json
{
  "manifest_version": 3,
  "permissions": ["storage"],
  "host_permissions": ["https://api.minimaxi.com/*", "https://api.minimax.cn/*", "https://api.minimax.io/*"],
  "optional_host_permissions": ["https://*/*"],
  "background": { "service_worker": "background.js", "type": "module" },
  "content_scripts": [{
    "matches": ["<all_urls>"], "js": ["content.js"], "css": ["content.css"], "run_at": "document_idle"
  }],
  "action": { "default_popup": "popup.html" },
  "options_page": "options.html",
  "commands": { "toggle-translate": { "suggested_key": { "default": "Alt+Shift+T" } } }
}
```

- `<all_urls>` 只用于注入 content script；网络请求只允许发往配置的基址。
- 自定义基址走 `optional_host_permissions`，在设置页保存时由用户点击授权。
- `chrome://`、`chrome-extension://`、Chrome 应用商店页面无法注入，popup 显示「此页面不支持」。

## 7. 数据模型与设置

```ts
interface Settings {
  apiKey: string;                 // 仅后台可读，不下发给 content script
  baseUrl: string;                // 默认 https://api.minimaxi.com/v1
  model: string;                  // 默认 MiniMax-M3
  autoTranslate: boolean;         // 默认 true
  displayMode: 'bilingual' | 'translation-only';   // 默认 bilingual
  disabledHosts: string[];        // 关闭的域名
}
```

存储：全部在 `chrome.storage.local`。命名空间：`settings`、`usage`、`c:<hash>`（缓存）。

## 8. 页面侧：抽取翻译单元

```ts
interface Unit {
  id: string;                       // 本页唯一
  el: HTMLElement;                  // 块级宿主
  kind: 'heading' | 'paragraph' | 'list-item' | 'quote' | 'cell' | 'caption' | 'other';
  chunks: string[];                 // 规范化后的原文；超长段落按句切分
}
```

算法：

1. `TreeWalker` 遍历 `document.body` 的文本节点。
2. 跳过：`script / style / noscript / template / code / pre / kbd / samp / var / textarea / input / select / option / svg / math / canvas / iframe`、`[contenteditable]`、`[translate="no"]`、`.notranslate`、`[aria-hidden="true"]`、插件自己的 `.bt-trans` / `.bt-wrap` 内的节点；不可见节点（`getClientRects().length === 0`）；去空白后不含任何字母（`/\p{L}/u`）的节点；CJK 字符占比 > 0.5 的节点（已是中文）。
3. 宿主 = 文本节点向上找到的第一个块级祖先：`display` 属于 `block / list-item / table-cell / table-caption / flow-root / flex / grid`。
4. 如果这个祖先内部还有块级后代（说明它是容器而不是叶子段落，如 `<div>导语 <p>正文</p></div>` 里的「导语」），不把整个容器当单元：把该文本节点包进 `<span class="bt-wrap">`（CSS `all: unset`，不改变排版），以这个 span 作为宿主。
5. 文本规范化：`\s+` 折叠为单个空格并 trim；多个文本节点按文档顺序用空格连接。
6. 长度：单元文本 ≥ 2 字符才保留；> 1200 字符按句号 / 问号 / 叹号边界切成 ≤ 1000 字符的块。
7. 每个宿主只处理一次（`WeakSet`）；每页上限 300 个单元，超出部分不翻并在 popup 提示。

## 9. 页面侧：插入译文块与显示模式

两种插入方式：

| 方式 | 适用 | 做法 |
| :- | :- | :- |
| sibling（默认） | 段落、标题、引用、figcaption、flex/grid 宿主 | 宿主加 class `bt-orig`；译文块作为宿主的下一个兄弟节点插入 |
| child | `li`、`td`、`th` | 把宿主的原有子节点包进 `<span class="bt-orig">`；译文块追加在宿主内部末尾 |

译文块：`<div class="bt-trans" data-bt-for="单元 id" data-bt-kind="..." data-bt-state="pending|done|error" lang="zh-CN">`，内容用 `textContent` 写入（绝不 innerHTML，杜绝注入）。先插入「翻译中…」占位，拿到译文后替换，布局不跳动。

样式（content.css，全部带 `bt-` 前缀，`all: unset` 起步避免被页面样式污染）：

```css
.bt-trans { all: unset; display: block; box-sizing: border-box; margin: 6px 0 10px; padding: 8px 12px;
  border: 1px dashed #c8ccd2; border-radius: 4px; line-height: 1.7; font-size: .95em; color: #1f2329;
  font-family: -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  overflow-wrap: anywhere; text-align: left; direction: ltr; }
.bt-trans[data-bt-kind="heading"] { font-weight: 700; font-size: 1em; }
.bt-trans[data-bt-kind="list-item"] { border: 0 0 0 3px solid #c8ccd2; padding-left: 10px; }
.bt-trans[data-bt-state="pending"] { color: #8a9099; border-style: dotted; }
.bt-trans[data-bt-state="error"] { color: #c0392b; border-color: #e3a29a; cursor: pointer; }
html.bt-translation-only .bt-orig { display: none !important; }
```

关闭：移除全部 `.bt-trans`，把 `.bt-orig` 包裹层拆回原节点，移除 `bt-orig` class 与 `html` 上的模式 class → 页面恢复原样。

## 10. 页面侧：调度

- 启动判断（自动）：`autoTranslate` 为真 ∧ 域名不在 `disabledHosts` ∧ `<html lang>` 不是 zh ∧ 抽样文本 CJK 占比 ≤ 0.3 ∧ 长度 ≥ 40 字符的单元 ≥ 5 个（过滤后台面板、代码仓库这类应用型页面）。任一不满足则不自动翻，用户仍可手动点开。
- 排序：视口内单元优先（`getBoundingClientRect()` 与视口相交），其余按文档顺序。
- 分批：首批 ≤ 3 个条目且 ≤ 300 字符（只为最快出第一条译文）；其后每批 ≤ 20 个条目且 ≤ 2000 字符。
- `disabledHosts` 只拦自动翻译；在该域名手动点开仍然生效，只对本次会话有效。
- 动态内容：`MutationObserver`（childList + subtree + characterData），忽略插件自己造成的变更，防抖 400ms，只扫描新增节点子树里的新单元；已翻译单元的文本被改写时，该单元重新翻译。
- 单页应用路由：优先用 `navigation` API 监听，缺失时每 500ms 比对 `location.href`；URL 变化后清空状态、重新判断、重新扫描。
- 每次翻译调用是一条 `chrome.runtime.sendMessage({type:'translate', items})`；若后台被回收导致失败，content script 重试一次（重试会唤醒后台）。

## 11. 后台：翻译管线

请求：

```http
POST {baseUrl}/chat/completions
Authorization: Bearer {apiKey}
Content-Type: application/json

{
  "model": "MiniMax-M3",
  "messages": [
    { "role": "system", "content": "<见第 12 节>" },
    { "role": "user", "content": "["text 1","text 2",...]" }
  ],
  "thinking": { "type": "disabled" },
  "stream": false,
  "max_completion_tokens": 16384
}
```

- 模型名含 `M3.1` 时改用 `reasoning_effort: "low"`（该模型强制思考，传 disabled 会 400）。
- 若接口对思考参数返回 400 / 2013，去掉该参数重试一次，并在本次会话内记住。
- 超时 60s（AbortController）。

校验与降级（每批）：

1. 去掉可能的 ```json 代码块包裹，取首个 `[` 到最后一个 `]`，`JSON.parse`。
2. 数组长度必须等于输入条数；元素必须是字符串（容忍 `{text: "..."}` 形式）。
3. 失败 → 原样重试 1 次 → 仍失败 → 批次对半拆开递归 → 单条仍失败 → 该条标记失败，页面显示「翻译失败 · 点击重试」。

队列与限流：全局并发 2；遇到 429 或 `base_resp.status_code = 1002 / 2045 / 2062` 指数退避 1s → 2s → 4s，最多 3 次。

缓存：键 `c:` + sha256(`model\0zh-CN\0原文`).slice(0, 32)；值 `{t: 译文, at: 时间戳}`。每批先批量查缓存，命中部分不进入请求。上限 5000 条，超限时按 `at` 删除最旧的 20%。`storage.local` 不加 `unlimitedStorage`（5,000 条约 1.5 MB，远低于 10 MB 配额）。

用量：每次成功响应后累加 `usage`（prompt_tokens / completion_tokens / 请求数），按月分桶；费用按第 16 节价目表估算。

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

| 情况 | 判定 | 页面表现 | 后台行为 |
| :- | :- | :- | :- |
| 未设置 Key | 设置里 `apiKey` 为空 | 译文块显示「未设置 API Key · 点击设置」 | 不发请求 |
| Key 无效 | HTTP 401/403，或 `base_resp` 1004 / 2049 | 「API Key 无效 · 点击设置」 | 停止本轮全部批次 |
| 余额不足 | `base_resp` 1008 / 2053 / 2067 | 「账户余额不足」 | 停止本轮全部批次 |
| 限流 | HTTP 429，或 1002 / 2045 / 2062 | 退避后重试；耗尽则「请求过于频繁，请稍后重试」 | 指数退避 3 次 |
| 模型不可用 | 2022 / 2061 / 2068 / 2069 | 「模型不可用，请在设置里更换模型」 | 停止本轮 |
| 参数错误 | 2013 | 无感 | 去掉思考参数重试一次 |
| 内容涉敏 | 1026 / 1027 | 该条显示「内容无法翻译」 | 不重试 |
| 系统错误 / 超时 | 1000 / 1001 / 1024 / 1033 / 2064 / 2066 / 5xx / 网络失败 | 该批显示「翻译失败 · 点击重试」 | 退避重试 3 次 |
| 单条对齐失败 | 拆批后仍失败 | 该条显示「翻译失败 · 点击重试」 | 记 `console.warn`（不含原文） |

错误码来源：[MiniMax 错误码查询](https://platform.minimaxi.com/docs/api-reference/errorcode.md)。

## 14. 界面

popup（点地址栏图标）：

- 当前域名 + 状态（已开启 / 未开启 / 此页面不支持）
- 当前页双语开关
- 显示模式：双语 / 仅译文
- 进度：已翻译 n / m，失败 k（k > 0 时可点击重试全部失败项）；超过 300 个单元时提示「本页内容过多，仅翻译前 300 段」
- 「设置」入口

options（设置页）：

- API Key（密码框 + 显示/隐藏；保存后只显示掩码）
- 基址（默认 `https://api.minimaxi.com/v1`，备选 `https://api.minimax.cn/v1`、`https://api.minimax.io/v1`，可手填）
- 模型（填好 Key 后从 `GET {baseUrl}/models` 拉取列表；也可手填）
- 「测试连接」：发一条极短翻译，返回成功 / 失败原因 + 延迟
- 全局自动翻译开关、默认显示模式
- 已关闭域名列表（可删除）
- 本月用量：请求数、输入 / 输出 token、估算费用
- 「清除缓存」「清除 Key」

## 15. 安全与隐私

- Key 明文存于 `chrome.storage.local`（Chrome 不加密扩展存储）；同机其他扩展理论上可读。这是「各自 Key、不做中转」的固有代价，设置页会写明。
- Key 只发往用户配置的基址；不进日志、不进缓存键、不进分发包、不下发给 content script。
- 页面正文会发送到 MiniMax 接口。合同、报价等敏感页面建议用域名名单关掉。
- 译文块只用 `textContent` 写入；不使用 innerHTML；不向页面注入脚本；无第三方脚本、无统计上报、无远程代码。

## 16. 费用与限流

官方价目（国内，人民币 / 百万 tokens，2026-11-30 读取）：

| 模型 | 输入 | 输出 | 缓存读取 |
| :- | :-: | :-: | :-: |
| MiniMax-M3（≤ 512k 输入，永久五折） | 2.10 | 8.40 | 0.42 |
| MiniMax-M3.1-Flash | 1.00 | 4.00 | 0.10 |

估算：800 词英文页面 ≈ 1900 输入 + 1400 输出 tokens ≈ M3 约 ¥0.016 / 页；M3.1-Flash 因强制思考多出约 800 输出 tokens，约 ¥0.011 / 页。每天 100 页约 ¥1–2。

限流（官方）：M3 / M3.1-Flash 充值用户 200 RPM、1000 万 TPM；免费用户 20 RPM、100 万 TPM。批量方案每页 3–8 次请求，两种账户都够用。

来源：[定价概览](https://platform.minimaxi.com/docs/pricing/overview.md)、[速率限制](https://platform.minimaxi.com/docs/guides/rate-limits.md)。

## 17. 测试与验收

单元（`node --test` + jsdom）：

- 抽取：段落 / 标题 / 列表 / 表格 / 混合块（导语 + 子块）/ 跳过代码与表单 / 已是中文 / 隐藏元素 / 超长切句 / 每页上限。
- 插入：两种方式、占位→译文、关闭后 `innerHTML` 与初始完全一致、仅译文模式。
- 分批：首批与后续批的条数 / 字符上限。
- 管线：正常数组、代码块包裹、长度不一致、非法 JSON、拆半、单条失败、429 退避、200 但 `base_resp` 非 0、思考参数 400 后回退。
- 缓存：命中不请求、上限淘汰。

端到端（Playwright + 本地 mock 服务，mock 把每条原文原样回传并计数）：

- 启动方式：`chromium.launchPersistentContext('', { channel: 'chromium', args: ['--disable-extensions-except=dist', '--load-extension=dist'] })`。普通 `browser.newContext()` 不会加载扩展。
- 测试页面用 `context.route()` 提供固定 HTML（Chrome 按 URL 注入 content script，不依赖真实站点）。
- popup / options 以 `chrome-extension://<扩展 id>/popup.html` 当普通页面打开测试；扩展 id 取自 service worker 的 URL。
- 后台用 `serviceWorker.evaluate()` 读写 `chrome.storage`、发消息。
- 断言前先等正向信号（content script 就绪标记、storage 写入完成），避免「数量为 0」这类假通过。

- 打开文章页 → 段落 / 标题 / 列表 / 表格都被翻译，原文不变。
- popup 关闭 → 页面恢复原样；再打开 → 命中缓存，mock 服务请求数不增加。
- 页面 2 秒后追加内容 → 被翻译。
- 切换仅译文模式。
- Key 错误 → 页面提示。

真实冒烟：你在设置页填自己的 Key 后，我用你的 Chrome 打开参考图那个 NVIDIA 页面，与参考图逐项对照。

## 18. 分发

- `npm run zip` 产出 `bilingual-translate-<版本>.zip`（只含 `dist/`，不含源码、Key、`node_modules`）。
- 每位同事：解压 → `chrome://extensions` → 右上角开启「开发者模式」→「加载已解压的扩展程序」→ 选文件夹 → 点图标 → 设置 → 粘贴自己的 Key。
- 更新：重发 zip，各自重新加载。
- 品牌版 Chrome 自 Chrome 137 起移除了命令行 `--load-extension`（[官方公告](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/1-g8EFx2BBY/m/S0ET5wPjCAAJ)），Chromium 与 Chrome for Testing 仍支持。所以同事安装走上面的手动加载，自动化测试用 Playwright 自带的 Chromium。

## 19. 风险与应对

| 风险 | 应对 |
| :- | :- |
| 模型偶尔返回格式不齐 | 四级降级：校验 → 重试 → 拆半 → 逐条 |
| 注入译文破坏原页面排版 | 作用域样式 + 两种插入方式 + 单元测试覆盖刁钻结构；出问题可一键关 |
| 应用型页面被自动翻译显得杂乱 | 长单元 < 5 个不自动翻；按域名关闭 |
| 后台 service worker 被回收 | 每次调用是独立消息，失败重试一次即唤醒 |
| 端到端测试依赖下载 Chromium（国内网络可能慢或失败） | 失败则改为人工冒烟清单，单元测试仍全量跑 |
| Key 明文存储 | 已在第 15 节写明；需要更强隔离时改走团队中转（v2） |

## 20. 实现时需实测确认的事项

1. `thinking: {type: "disabled"}` 在 M3 上是否被你的账户接受（文档说支持；不接受则自动去掉参数重试）。
2. 你的 Key 属于哪个基址（`api.minimaxi.com` / `api.minimax.cn` / `api.minimax.io`）——「测试连接」按钮会给出结论。
3. 账户是充值用户还是免费用户（决定 200 RPM 还是 20 RPM）。
4. Playwright Chromium 能否在本机网络下下载成功。
