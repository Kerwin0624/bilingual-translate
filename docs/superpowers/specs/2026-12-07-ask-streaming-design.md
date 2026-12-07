# 追问流式输出与思考过程显示 · 设计文档（spec）

- 日期：2026-12-07
- 状态：Kerwin 已在对话中批准方案 A（端口流式），进入实施计划
- 项目目录：`/Users/minimax/.mavis/workspace/bilingual-translate/`
- 分支：`feat/m4-support`

## 1. 背景与问题

追问抽屉里的回答是「憋一口然后一起显示」：`chatOnce` 用 `stream: false` 一次拿完整文本，`sendAsk` 收到后一次性 `appendAnswer`。M4 强制思考且默认高档，等待期没有任何反馈，也看不到模型在想什么。

## 2. 已确认的需求

| 项 | 结论 |
| --- | --- |
| 范围 | 只做追问抽屉；深读、预填建议、翻译保持非流式 |
| 思考显示 | 默认展开，可折叠；下次追问重新展开 |
| 停止 | 生成中「发送」变「停止」，点击中断本次请求，已输出内容保留 |
| 检索阶段 | 开了联网核对时显示阶段状态：生成检索词 → 联网检索 → 思考中 → 回答 |
| 传输 | `chrome.runtime.connect` 长连接端口 |

## 3. 已确认的决策

| 决策 | 结论 |
| --- | --- |
| 方案 | A：端口流式。否决「后台攒片段 + 轮询」（不是真流式）与「内容脚本直接请求」（Key 会离开后台） |
| 协议解析 | OpenAI 兼容读 `choices[0].delta.reasoning_content` / `delta.content`；Anthropic 读 `thinking_delta` / `text_delta` |
| 参数回退 | 保留：思考参数被拒（400 / 2013）去掉参数重试 |
| 截断回退 | 只在「一个字都没吐出来」时上限翻倍重试；已经吐出思考就不再重试，直接报「思考占满输出上限，请调低思考强度」 |
| 兜底 | 流式在第一个 token 之前失败（网络错误或非 2xx）时，退回非流式 `chatOnce` 重试一次 |
| 正文渲染 | 仍是纯文本增量；Markdown 渲染不在本次范围 |

## 4. 设计

### 4.1 端口协议（后台新增 `src/background/stream.ts`，`index.ts` 挂 `chrome.runtime.onConnect`）

端口名 `ask-stream`。

```ts
// 内容脚本 → 后台
type StreamIn =
  | { type: 'start'; request: AskRequest }
  | { type: 'abort' };

// 后台 → 内容脚本
type StreamOut =
  | { type: 'phase'; phase: 'queries' | 'search' | 'thinking' | 'answer' }
  | { type: 'thinking'; delta: string }
  | { type: 'text'; delta: string }
  | { type: 'done'; answer: string; sources: SearchSource[]; webUsed: boolean; followups: string[]; model: string; effort: ReasoningEffort }
  | { type: 'error'; message: string }
  | { type: 'aborted' };
```

- `request.feature` 只接受 `'ask'`；传 `'deep'` 直接回 `error`。
- 端口断开（service worker 被回收）：后台 abort 正在进行的请求；内容脚本提示「连接中断，可重试」。
- 每次 `start` 只允许一个在途请求；重复 `start` 先 abort 前一个。

### 4.2 流式请求（`src/background/chat.ts` 新增 `chatStream`）

```ts
export interface StreamHandlers {
  onThinking(delta: string): void;
  onText(delta: string): void;
}
export async function chatStream(
  profile: ApiProfile,
  model: string,
  effort: ReasoningEffort,
  system: string,
  user: string,
  deps: ChatDeps,
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<{ text: string; promptTokens: number; completionTokens: number }>;
```

- 请求体在 `chatOnce` 的基础上加 `stream: true`（两种协议都支持），上限取 `maxOutputTokens(model)`。
- 用 `res.body.getReader()` + `TextDecoder` 读流，按行缓冲（跨 chunk 的半行要拼起来再解析），只处理 `data:` 行。
- OpenAI 兼容：`choices[0].delta.reasoning_content` → `onThinking`；`choices[0].delta.content` → `onText`；`data: [DONE]` 结束；末帧 `finish_reason` 用于截断判断。
- Anthropic：`content_block_delta` 且 `delta.type === 'thinking_delta'` → `delta.thinking`；`text_delta` → `delta.text`；`message_stop` 结束；`message_delta.delta.stop_reason` 用于截断判断。
- 解析不了的行直接忽略；非法 JSON 不抛错。
- 回退顺序：400 且带思考参数 → 去掉参数重试；非 2xx → `mapStatus`；流结束但没有任何输出 → 截断则按 3 的规则处理，否则报「模型没有返回内容」。
- `chatOnce` 保持不变：深读、预填建议、检索词生成继续用它。

### 4.3 追问流程（`src/background/assistant.ts` 新增 `askStream`）

1. 现读设置，取 `features.ask` 的模型、档位、联网开关。
2. 开了联网核对且有 Tavily Key：`phase:queries` → `genQueries`（非流式）→ `phase:search` → `searchTavily`。
3. `phase:thinking` → `chatStream`；第一个正文增量到达时发 `phase:answer`。
4. 流结束：`parseFollowups` 剥掉 FOLLOWUPS 行 → `done`（带 `answer`、`sources`、`webUsed`、`followups`、`model`、`effort`）。
5. 用量：`recordUsage(promptTokens, completionTokens, model)`，中止的请求不记账。
6. `signal` 已中止：发 `aborted`，不再发 `done`。

### 4.4 抽屉（`src/content/drawer.ts` + `src/content/index.ts`）

Turn 增加字段：

```ts
interface Turn {
  role: 'user' | 'assistant';
  text: string;
  thinking?: string;
  phase?: 'queries' | 'search' | 'thinking' | 'answer';
  streaming?: boolean;
  stopped?: boolean;
  sources?: SearchSource[];
  webUsed?: boolean;
}
```

新增方法（都按 sessionId 落回正确的记录）：

- `beginAnswer(sessionId)`：问题之后立刻插入一条空的 assistant 轮次，`streaming = true`。
- `setPhase(sessionId, phase)`、`appendThinking(sessionId, delta)`、`appendText(sessionId, delta)`：只更新当前这一轮的 DOM，不整段重绘。
- `finishAnswer(sessionId, { answer, sources, webUsed, followups })`：用最终文本覆盖正文，补来源与后续问题，`streaming = false`。
- `stopAnswer(sessionId)`：保留已输出内容，标「已停止」。
- `failAnswer(sessionId, message)`：复用现有错误样式。

界面：

- 状态行：`正在生成检索词…` / `正在联网检索…` / `思考中…`；正文开始后隐藏。
- 思考块：标题「思考」可点收起，默认展开，小字灰底；正文开始后仍保留，可随时折叠。
- 发送按钮：生成中显示「停止」且可点，点击触发 `onStop`；否则显示「发送」。

内容脚本 `sendAsk` 改为：`chrome.runtime.connect({ name: 'ask-stream' })` → `postMessage({ type: 'start', request })` → 按事件更新抽屉；`done` / `error` / `aborted` 后 `port.disconnect()`。保存当前端口以便发 `abort`。

### 4.5 测试

- 单测 `tests/chat-stream.test.ts`：两种协议的 SSE 解析（含跨 chunk 半行）、思考与正文增量顺序、参数被拒回退、无输出时截断翻倍、已吐思考后不再重试、abort。
- 端到端：mock server 支持 `stream: true`（两种协议，按 `text/event-stream` 分块返回）；新增 `tests/e2e/ask-stream.spec.ts` 断言状态行、思考块、正文增量、停止后保留内容；现有追问用例必须继续通过（它们现在走端口流式）。

## 5. 验收标准

1. 追问时先看到状态行，再看到思考块逐字增长，然后正文逐字增长。
2. 思考块可折叠；下一次追问默认展开。
3. 生成中点「停止」后请求被中断，已输出内容保留并标「已停止」，按钮恢复「发送」。
4. 开了联网核对时状态行依次出现「正在生成检索词…」「正在联网检索…」。
5. 完成后来源与后续问题照常显示，标签显示实际使用的模型与档位。
6. 深读、预填建议、翻译行为不变。
7. 单测、类型检查、端到端全绿。

## 6. 不做

- 深读流式、预填建议流式、翻译流式。
- Markdown 渲染（正文目前是纯文本，`**加粗**` 与反引号原样显示）。

## 7. 风险

- service worker 被回收导致端口断开：提示「连接中断，可重试」。
- 流式与 `max_tokens` 截断：只在无输出时重试，避免重复内容。
- Anthropic 多轮对话要求原样回带 thinking 块：当前历史只传纯文本，不受影响。
