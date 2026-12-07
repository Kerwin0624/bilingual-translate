# 追问正文与深读卡片的 Markdown 渲染 + 思考栏自动收起 · 设计文档（spec）

- 日期：2026-12-07
- 状态：Kerwin 已在对话中批准方案 A（自写渲染器），进入实施计划
- 项目目录：`/Users/minimax/.mavis/workspace/bilingual-translate/`
- 分支：`feat/m4-support`

## 1. 背景与问题

追问答案、深读卡片、思考块目前都是纯文本渲染（`textContent`），模型输出里的 `**加粗**`、反引号、列表符号、表格竖线会原样显示。思考块在答案输出后一直保持展开，长回答里会把正文挤到下面。

## 2. 已确认的需求

| 项 | 结论 |
| --- | --- |
| 思考栏收起时机 | 第一个正文增量到达时自动收起；之后可随时点开 |
| 手动操作 | 用户手动点过标题后，这一轮不再自动收起或展开 |
| Markdown 范围 | 追问正文 + 深读卡片；思考块保持纯文本 |
| 语法范围 | 常用子集 + 表格 |
| 依赖 | 不引入任何运行时依赖 |

## 3. 已确认的决策

| 决策 | 结论 |
| --- | --- |
| 方案 | A：自写两遍解析器，输出 DOM 节点。否决「引入 marked + DOMPurify」（破坏零运行时依赖）与「只做行内替换」（块级仍是原始符号） |
| 安全 | 只用 `textContent` 创建文本节点，不使用 `innerHTML`；链接协议白名单 |
| 段落内换行 | 渲染成 `<br>`（聊天习惯，与标准 Markdown 不同） |
| 思考块 | 不渲染 Markdown |

## 4. 设计

### 4.1 渲染器（新增 `src/shared/markdown.ts`）

```ts
export function renderMarkdown(doc: Document, text: string): DocumentFragment;
```

块级（按行扫描，先去掉行尾 `\r`）：

1. 围栏代码块：```（可带语言）开始，到下一个 ``` 结束；未闭合则到文本末尾。内容原样放进 `<pre><code>`，不解析行内。
2. 表格：当前行含 `|` 且下一行是分隔行（只由 `|`、`-`、`:`、空格组成，且至少一个 `-`）→ `<table><thead><tbody>`；后续连续含 `|` 的行是数据行；单元格按 `|` 切分并去掉首尾空单元格；对齐由分隔行推断（`:---` 左、`---:` 右、`:---:` 中、其它左）。
3. 标题：`^(#{1,6})\s+` → `<h1>`…`<h6>`，内容走行内解析。
4. 引用：连续 `^>\s?` 行 → `<blockquote>`，内部按段落处理。
5. 列表：`^\s*[-*+]\s+` 无序、`^\s*\d+[.)]\s+` 有序；连续同类型行合并；缩进 ≥ 2 空格的同类型行作为一层嵌套；列表项内容走行内解析。
6. 分割线：`^\s*([-*_])\s*\1\s*\1[s\1]*$` → `<hr>`。
7. 段落：其余连续非空行合并为 `<p>`，行间插入 `<br>`；空行分段。

行内（按此顺序）：

1. 反斜杠转义：`\*`、`\_`、`\``、`\[`、`\]`、`\\` 等 → 字面字符。
2. 行内代码：`` `code` ``（内部不解析）。
3. 链接：`[text](url)`；url 去首尾空白与尖括号；协议白名单 `http` / `https` / `mailto`，否则整段当纯文本；渲染 `<a href target="_blank" rel="noopener noreferrer">`，`text` 走行内解析但不再嵌套链接。
4. 加粗：`**text**` 或 `__text__`。
5. 斜体：`*text*` 或 `_text_`；`_` 版本要求两侧不是字母数字，避免 `snake_case` 被误判。
6. 其余文本原样。

安全：所有文本节点用 `textContent` 创建；`&lt;script&gt;`、带 `onerror` 的标签、`javascript:` 链接都只会变成字面文本。

### 4.2 追问正文（`src/content/drawer.ts`）

- `renderTurn` 的 assistant 正文由 `body.textContent = t.text` 改为 `body.appendChild(renderMarkdown(this.doc, t.text))`，正文容器加类名 `md`。
- 抽屉 CSS 追加 `.msg.a .md` 下的段落、列表、代码、引用、表格、链接、标题、分割线样式，深色模式同步。
- 流式：每个增量重绘这一轮（沿用 `renderLive`）；未闭合标记先当文本显示，闭合后变成格式。

### 4.3 深读卡片（`src/content/deepcard.ts` + `src/content/content.css`）

- `one`、`background`、`procurement` 与每条 `terms` 由纯文本改为 `renderMarkdown` 的结果。
- `content.css` 追加 `.bt-deep-card .md` 下的同类样式。

### 4.4 思考栏自动收起（`src/content/drawer.ts`）

- `Turn` 增加 `thinkAuto?: boolean`（undefined 视为 true）；`thinkOpen` 语义不变（undefined 视为展开）。
- `appendText` 在该轮正文首次从空变为非空时：若 `thinkAuto !== false` 且已有思考内容 → `thinkOpen = false`。
- 手动点击标题：`thinkAuto = false`，`thinkOpen` 取反；此后这一轮不再自动处理。
- 标题文案：展开「思考」，收起「思考（已收起）」。

### 4.5 测试

- 单测 `tests/markdown.test.ts`：各块级与行内语法、表格对齐、未闭合标记、恶意输入（`<script>`、`javascript:` 链接、带 `onerror` 的标签）必须变成文本；链接带 `target` 与 `rel`。
- 端到端：mock 的回答带 Markdown（加粗、列表、行内代码、表格），断言 DOM 里出现 `<strong>` / `<ul>` / `<code>` / `<table>` 且不残留字面 `**`；断言正文开始后思考块自动收起、手动点开后不再自动收起。现有 27 个端到端用例必须继续通过。

## 5. 验收标准

1. 追问答案里的加粗、斜体、行内代码、代码块、标题、列表、引用、链接、表格、分割线都正确渲染，页面上不残留 Markdown 符号。
2. 深读卡片的一句话结论、术语、背景、启示同样渲染。
3. 思考块在正文开始输出时自动收起，可点开；手动点过之后不再自动变化。
4. 恶意内容只显示为文本，不产生可执行元素；链接只允许 http/https/mailto 且新窗口打开。
5. 流式过程中界面不闪烁、不报错。
6. 单测、类型检查、端到端全绿。

## 6. 不做

思考块渲染 Markdown、原始 HTML、任务列表、脚注、图片（避免外链加载）、引入任何依赖。

## 7. 风险

- 流式过程中未闭合的符号会短暂显示（可接受）。
- 没有分隔行的竖线文本不会被识别成表格。
- 段落内换行渲染成 `<br>`，与标准 Markdown 不同。
- 表格与列表的嵌套只支持一层，更复杂的结构会退化成段落文本。
