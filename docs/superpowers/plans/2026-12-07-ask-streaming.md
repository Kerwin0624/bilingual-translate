# 追问流式输出与思考过程显示 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 追问抽屉里的回答改成逐字吐出，思考过程实时显示（默认展开可折叠），生成中可停止，联网核对时显示阶段状态。

**Architecture:** 内容脚本用 `chrome.runtime.connect` 开一个 `ask-stream` 端口；后台 `askStream` 走 `chatStream`（SSE 解析，两种协议）并把阶段、思考增量、正文增量、完成、错误、中止事件推回端口；抽屉按 sessionId 增量更新当前这一轮。

**Tech Stack:** TypeScript、esbuild、`node:test`（`node --experimental-strip-types`）、Playwright + Chromium、Chrome MV3 端口与 `ReadableStream`。

## Global Constraints

- 深读、预填建议、翻译保持非流式；`chatOnce` 签名与行为不变。
- 思考参数被拒（HTTP 400 或 `base_resp.status_code === 2013`）时去掉参数重试。
- 截断只在一个字都没吐出来时翻倍重试；已吐出内容后不再重试。
- 流式在第一个 token 之前失败时退回非流式 `chatOnce` 重试一次；`signal` 已中止时不退回。
- 正文仍是纯文本渲染，不做 Markdown。
- 每个 Task 结束必须 `npm run typecheck` 与 `npm test` 全绿并提交。

---

### Task 1: 流式请求 `chatStream`

**Files:**
- Modify: `src/background/chat.ts`
- Test: `tests/chat-stream.test.ts`（新增）

**Interfaces:**
- Consumes: `thinkingParams`、`maxOutputTokens`（`src/shared/models.ts`）；`ChatDeps`、`ChatError`、`chatOnce`、`resetChatState`（同文件）。
- Produces:
  ```ts
  export interface StreamHandlers { onThinking(delta: string): void; onText(delta: string): void; }
  export interface StreamResult { text: string; promptTokens: number; completionTokens: number; }
  export async function chatStream(
    profile: ApiProfile,
    model: string,
    effort: ReasoningEffort,
    system: string,
    user: string,
    deps: ChatDeps,
    handlers: StreamHandlers,
    signal: AbortSignal,
  ): Promise<StreamResult>;
  ```

- [ ] **Step 1: 写失败的测试**

创建 `tests/chat-stream.test.ts`：

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatStream, resetChatState } from '../src/background/chat.ts';
import { defaultProfile } from '../src/shared/constants.ts';
import type { ApiProfile } from '../src/shared/types.ts';

function sseResponse(chunks: string[], status = 200): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'Content-Type': 'text/event-stream' } });
}

function profile(over: Partial<ApiProfile> = {}): ApiProfile {
  return { ...defaultProfile(), apiKey: 'k', ...over };
}

function collect() {
  const events: string[] = [];
  return {
    events,
    handlers: {
      onThinking: (d: string) => events.push('T:' + d),
      onText: (d: string) => events.push('A:' + d),
    },
  };
}

test('OpenAI 兼容：思考与正文增量按顺序到达，跨 chunk 半行要拼起来', async () => {
  resetChatState();
  const { events, handlers } = collect();
  const deps = {
    fetch: (async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"先想"}}]}\n\n',
        'data: {"choices":[{"delta":{"reasoning_content":"一下"}}]}\n',
        'data: {"choices":[{"delta":{"content":"这是"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"回答"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch,
  };
  const res = await chatStream(profile({ protocol: 'openai', baseUrl: 'https://api.minimaxi.com/v1' }), 'MiniMax-M4', 'high', 'sys', 'user', deps, handlers, new AbortController().signal);
  assert.equal(res.text, '这是回答');
  assert.equal(res.promptTokens, 3);
  assert.equal(res.completionTokens, 4);
  assert.deepEqual(events, ['T:先想', 'T:一下', 'A:这是', 'A:回答']);
});

test('Anthropic：thinking_delta 与 text_delta', async () => {
  resetChatState();
  const { events, handlers } = collect();
  const deps = {
    fetch: (async () =>
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5,"output_tokens":0}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"先想一下"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"这是回答"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ])) as unknown as typeof fetch,
  };
  const res = await chatStream(profile(), 'MiniMax-M4', 'high', 'sys', 'user', deps, handlers, new AbortController().signal);
  assert.equal(res.text, '这是回答');
  assert.equal(res.promptTokens, 5);
  assert.equal(res.completionTokens, 7);
  assert.deepEqual(events, ['T:先想一下', 'A:这是回答']);
});

test('请求体带 stream: true，上限取模型能力表', async () => {
  resetChatState();
  const bodies: Array<Record<string, unknown>> = [];
  const deps = {
    fetch: (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n']);
    }) as unknown as typeof fetch,
  };
  await chatStream(profile({ protocol: 'openai', baseUrl: 'https://api.minimaxi.com/v1' }), 'MiniMax-M4', 'low', 'sys', 'user', deps, collect().handlers, new AbortController().signal);
  assert.equal(bodies[0]!.stream, true);
  assert.equal(bodies[0]!.max_completion_tokens, 32768);
  assert.equal(bodies[0]!.reasoning_effort, 'low');
});

test('思考参数被拒（400）：去掉参数重试', async () => {
  resetChatState();
  const bodies: Array<Record<string, unknown>> = [];
  let n = 0;
  const deps = {
    fetch: (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      n++;
      if (n === 1) return new Response('{}', { status: 400 });
      return sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n']);
    }) as unknown as typeof fetch,
  };
  const res = await chatStream(profile({ protocol: 'openai', baseUrl: 'https://api.minimaxi.com/v1' }), 'MiniMax-M4', 'high', 'sys', 'user', deps, collect().handlers, new AbortController().signal);
  assert.equal(res.text, 'ok');
  assert.equal('reasoning_effort' in bodies[0]!, true);
  assert.equal('reasoning_effort' in bodies[1]!, false);
});

test('一个字都没吐出来就截断：上限翻倍重试一次', async () => {
  resetChatState();
  const caps: number[] = [];
  let n = 0;
  const deps = {
    fetch: (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { max_completion_tokens: number };
      caps.push(body.max_completion_tokens);
      n++;
      if (n === 1) return sseResponse(['data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n', 'data: [DONE]\n\n']);
      return sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n']);
    }) as unknown as typeof fetch,
  };
  const res = await chatStream(profile({ protocol: 'openai', baseUrl: 'https://api.minimaxi.com/v1' }), 'MiniMax-M4', 'max', 'sys', 'user', deps, collect().handlers, new AbortController().signal);
  assert.equal(res.text, 'ok');
  assert.deepEqual(caps, [32768, 65536]);
});

test('已经吐出思考后截断：不再重试，给出明确提示', async () => {
  resetChatState();
  let n = 0;
  const deps = {
    fetch: (async () => {
      n++;
      return sseResponse(['data: {"choices":[{"delta":{"reasoning_content":"想了很多"},"finish_reason":"length"}]}\n\n', 'data: [DONE]\n\n']);
    }) as unknown as typeof fetch,
  };
  await assert.rejects(
    chatStream(profile({ protocol: 'openai', baseUrl: 'https://api.minimaxi.com/v1' }), 'MiniMax-M4', 'max', 'sys', 'user', deps, collect().handlers, new AbortController().signal),
    /思考占满输出上限/,
  );
  assert.equal(n, 1);
});

test('流式在第一个 token 前失败：退回非流式重试一次', async () => {
  resetChatState();
  let n = 0;
  const deps = {
    fetch: (async () => {
      n++;
      if (n === 1) throw new TypeError('network down');
      return new Response(JSON.stringify({ choices: [{ message: { content: '非流式回答' } }], usage: { prompt_tokens: 1, completion_tokens: 2 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch,
  };
  const { events, handlers } = collect();
  const res = await chatStream(profile({ protocol: 'openai', baseUrl: 'https://api.minimaxi.com/v1' }), 'MiniMax-M4', 'high', 'sys', 'user', deps, handlers, new AbortController().signal);
  assert.equal(res.text, '非流式回答');
  assert.deepEqual(events, ['A:非流式回答']);
});

test('已中止：不请求、不退回', async () => {
  resetChatState();
  const ac = new AbortController();
  ac.abort();
  let n = 0;
  const deps = {
    fetch: (async () => {
      n++;
      throw new TypeError('should not fetch');
    }) as unknown as typeof fetch,
  };
  await assert.rejects(chatStream(profile(), 'MiniMax-M4', 'high', 'sys', 'user', deps, collect().handlers, ac.signal));
  assert.equal(n, 0);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL（`chatStream` 不存在）。

- [ ] **Step 3: 写实现**

在 `src/background/chat.ts` 末尾追加（放在 `chatOnce` 之后）：

```ts
export interface StreamHandlers {
  onThinking(delta: string): void;
  onText(delta: string): void;
}

export interface StreamResult {
  text: string;
  promptTokens: number;
  completionTokens: number;
}

/** 只处理 data: 行；跨 chunk 的半行留在缓冲里等下一块。 */
async function readSse(body: ReadableStream<Uint8Array>, onData: (json: Record<string, unknown>) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx = buf.indexOf('\n');
    while (idx >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (line.startsWith('data:')) {
        const payload = line.slice(5).trim();
        if (payload && payload !== '[DONE]') {
          try {
            onData(JSON.parse(payload) as Record<string, unknown>);
          } catch {
            // 坏行直接忽略，不影响后面的增量
          }
        }
      }
      idx = buf.indexOf('\n');
    }
  }
}

function shouldFallback(e: unknown): boolean {
  if (e instanceof ChatError) return e.code === 'network' || e.code === 'unknown';
  return true;
}

/** 流式对话：思考与正文增量通过 handlers 实时吐出；失败回退与 chatOnce 一致。 */
export async function chatStream(
  profile: ApiProfile,
  model: string,
  effort: ReasoningEffort,
  system: string,
  user: string,
  deps: ChatDeps,
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<StreamResult> {
  if (!profile.apiKey.trim()) throw new ChatError('no-key', '未设置 API Key');
  if (signal.aborted) throw new ChatError('unknown', '请求已中止');
  const anthropic = profile.protocol === 'anthropic';
  const url = anthropic ? anthropicUrl(profile.baseUrl, '/messages') : `${profile.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = anthropic
    ? {
        'Content-Type': 'application/json',
        'x-api-key': profile.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      }
    : { 'Content-Type': 'application/json', Authorization: `Bearer ${profile.apiKey}` };
  const guard = `${profile.protocol}:${model}`;
  let extra = unsupportedThinking.has(guard) ? {} : thinkingParams(model, effort, profile.protocol);
  let cap = maxOutputTokens(model);
  let doubled = false;
  let emitted = false;

  const run = async (): Promise<StreamResult> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const body = anthropic
        ? { model, max_tokens: cap, system, messages: [{ role: 'user', content: user }], stream: true, ...extra }
        : {
            model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            stream: true,
            max_completion_tokens: cap,
            ...extra,
          };
      const res = await deps.fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
      if (res.status === 400 && Object.keys(extra).length) {
        unsupportedThinking.add(guard);
        extra = {};
        continue;
      }
      if (!res.ok) throw mapStatus(res.status);
      if (!res.body) throw new ChatError('unknown', '接口没有返回流');

      const acc = { text: '', promptTokens: 0, completionTokens: 0, truncated: false };
      await readSse(res.body, (json) => {
        if (anthropic) {
          const type = json.type as string | undefined;
          if (type === 'content_block_delta') {
            const delta = json.delta as { type?: string; text?: string; thinking?: string } | undefined;
            if (delta?.type === 'thinking_delta' && delta.thinking) {
              emitted = true;
              handlers.onThinking(delta.thinking);
            } else if (delta?.type === 'text_delta' && delta.text) {
              emitted = true;
              acc.text += delta.text;
              handlers.onText(delta.text);
            }
          } else if (type === 'message_delta') {
            const delta = json.delta as { stop_reason?: string } | undefined;
            if (delta?.stop_reason === 'max_tokens') acc.truncated = true;
            const usage = json.usage as { output_tokens?: number } | undefined;
            if (usage?.output_tokens) acc.completionTokens = usage.output_tokens;
          } else if (type === 'message_start') {
            const message = json.message as { usage?: { input_tokens?: number; output_tokens?: number } } | undefined;
            if (message?.usage) {
              acc.promptTokens = message.usage.input_tokens ?? 0;
              acc.completionTokens = message.usage.output_tokens ?? 0;
            }
          }
          return;
        }
        const choice = (json.choices as Array<{ delta?: { content?: unknown; reasoning_content?: unknown }; finish_reason?: string }> | undefined)?.[0];
        const delta = choice?.delta;
        if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content) {
          emitted = true;
          handlers.onThinking(delta.reasoning_content);
        }
        if (typeof delta?.content === 'string' && delta.content) {
          emitted = true;
          acc.text += delta.content;
          handlers.onText(delta.content);
        }
        if (choice?.finish_reason === 'length') acc.truncated = true;
        const usage = json.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
        if (usage) {
          acc.promptTokens = usage.prompt_tokens ?? acc.promptTokens;
          acc.completionTokens = usage.completion_tokens ?? acc.completionTokens;
        }
      });

      if (acc.text.trim()) return { text: acc.text, promptTokens: acc.promptTokens, completionTokens: acc.completionTokens };
      if (acc.truncated && !emitted && !doubled && cap < HARD_OUTPUT_CAP) {
        cap = Math.min(cap * 2, HARD_OUTPUT_CAP);
        doubled = true;
        continue;
      }
      throw new ChatError('format', acc.truncated ? '思考占满输出上限，请调低思考强度' : '模型没有返回内容');
    }
    throw new ChatError('unknown', '请求失败');
  };

  try {
    return await run();
  } catch (e) {
    // 已经吐出内容、或用户中止：不能再退回，否则内容会重复
    if (emitted || signal.aborted || !shouldFallback(e)) throw e;
    const r = await chatOnce(profile, model, effort, system, user, deps);
    if (r.text) handlers.onText(r.text);
    return r;
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npm test`
Expected: PASS。

- [ ] **Step 5: 类型检查并提交**

```bash
npm run typecheck
git add src/background/chat.ts tests/chat-stream.test.ts
git commit -m "feat: 新增流式对话 chatStream（两种协议 SSE 解析与回退）"
```

---

### Task 2: 追问流式流程 `askStream`

**Files:**
- Modify: `src/background/assistant.ts`
- Test: `tests/assistant-stream.test.ts`（新增）

**Interfaces:**
- Consumes: `chatStream`、`StreamHandlers`（Task 1）；`genQueries`、`buildUser`、`parseFollowups`、`ASK_SYSTEM`、`LIMITS`（同文件 / constants）。
- Produces:
  ```ts
  export interface AskStreamEmit {
    phase(phase: 'queries' | 'search' | 'thinking' | 'answer'): void;
    thinking(delta: string): void;
    text(delta: string): void;
  }
  export interface AskStreamResult {
    answer: string;
    sources: SearchSource[];
    webUsed: boolean;
    followups: string[];
    model: string;
    effort: ReasoningEffort;
  }
  export async function askStream(req: AskRequest, deps: AssistantDeps, emit: AskStreamEmit, signal: AbortSignal): Promise<AskStreamResult>;
  ```

- [ ] **Step 1: 写失败的测试**

创建 `tests/assistant-stream.test.ts`：

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askStream } from '../src/background/assistant.ts';
import { DEFAULT_SETTINGS, defaultProfile } from '../src/shared/constants.ts';
import type { ApiProfile, Settings } from '../src/shared/types.ts';
import { installFakeChrome } from './fake-chrome.ts';

function settingsWith(profile: Partial<ApiProfile>, features?: Partial<Settings['features']>): Settings {
  const p: ApiProfile = { ...defaultProfile(), apiKey: 'k', ...profile };
  return { ...DEFAULT_SETTINGS, profiles: [p], activeProfileId: p.id, tavilyKey: 'tvly-test', features: { ...DEFAULT_SETTINGS.features, ...(features ?? {}) } };
}

function sse(chunks: string[]): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const s of chunks) c.enqueue(enc.encode(s));
        c.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

test('联网核对：依次发出阶段事件，再流式吐思考与正文', async () => {
  installFakeChrome();
  const phases: string[] = [];
  const events: string[] = [];
  const deps = {
    fetch: (async (url: string, init: RequestInit) => {
      if (url.includes('/search')) return new Response(JSON.stringify({ results: [{ title: '来源一', url: 'https://s1', content: 'c1' }] }), { status: 200 });
      const body = JSON.parse(String(init.body)) as { system?: string; stream?: boolean };
      if (body.stream) {
        return sse([
          'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"想"}}\n\n',
          'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"这是回答 [1]"}}\n\n',
          'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"\nFOLLOWUPS: [\"后续一？\"]"}}\n\n',
          'data: {"type":"message_stop"}\n\n',
        ]);
      }
      if (body.system?.includes('查询词')) return new Response(JSON.stringify({ content: [{ type: 'text', text: '["query one"]' }] }), { status: 200 });
      throw new Error('unexpected call');
    }) as unknown as typeof fetch,
    getSettings: async () => settingsWith({}, { ask: { model: 'MiniMax-M4', reasoningEffort: 'high', web: true } }),
    recordUsage: async () => {},
  };
  const res = await askStream(
    { feature: 'ask', context: 'ctx', question: 'q' },
    deps,
    {
      phase: (p) => phases.push(p),
      thinking: (d) => events.push('T:' + d),
      text: (d) => events.push('A:' + d),
    },
    new AbortController().signal,
  );
  assert.deepEqual(phases, ['queries', 'search', 'thinking', 'answer']);
  assert.deepEqual(events, ['T:想', 'A:这是回答 [1]', 'A:\nFOLLOWUPS: ["后续一？"]']);
  assert.equal(res.answer, '这是回答 [1]');
  assert.deepEqual(res.followups, ['后续一？']);
  assert.equal(res.model, 'MiniMax-M4');
  assert.equal(res.effort, 'high');
  assert.equal(res.webUsed, true);
});

test('不联网：只有 thinking 与 answer 两个阶段', async () => {
  installFakeChrome();
  const phases: string[] = [];
  const deps = {
    fetch: (async () =>
      sse([
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"直接回答"}}\n\n',
        'data: {"type":"message_stop"}\n\n',
      ])) as unknown as typeof fetch,
    getSettings: async () => settingsWith({}, { ask: { model: 'MiniMax-M3.1-Flash', reasoningEffort: 'medium', web: false } }),
    recordUsage: async () => {},
  };
  const res = await askStream({ feature: 'ask', context: 'ctx', question: 'q' }, deps, { phase: (p) => phases.push(p), thinking: () => {}, text: () => {} }, new AbortController().signal);
  assert.deepEqual(phases, ['thinking', 'answer']);
  assert.equal(res.answer, '直接回答');
  assert.equal(res.webUsed, false);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL（`askStream` 不存在）。

- [ ] **Step 3: 写实现**

在 `src/background/assistant.ts` 顶部改两行 import：

1. 把 `import { chatOnce, type ChatDeps } from './chat.ts';` 改为 `import { chatOnce, chatStream, type ChatDeps } from './chat.ts';`。
2. 在 `import type { AskRequest, AskResponse, DeepCard, SearchSource, Settings, SuggestRequest, SuggestResponse } from '../shared/types.ts';` 里加上 `ReasoningEffort`（插在 `DeepCard` 之后）。

在文件末尾追加：

```ts
export interface AskStreamEmit {
  phase(phase: 'queries' | 'search' | 'thinking' | 'answer'): void;
  thinking(delta: string): void;
  text(delta: string): void;
}

export interface AskStreamResult {
  answer: string;
  sources: SearchSource[];
  webUsed: boolean;
  followups: string[];
  model: string;
  effort: ReasoningEffort;
}

/** 追问的流式版本：阶段、思考增量、正文增量通过 emit 实时吐出。 */
export async function askStream(req: AskRequest, deps: AssistantDeps, emit: AskStreamEmit, signal: AbortSignal): Promise<AskStreamResult> {
  const settings = await deps.getSettings();
  const profile = activeProfile(settings);
  const feature = settings.features.ask;
  const model = feature.model || profile.model;
  const effort = feature.reasoningEffort;

  let results: TavilyResult[] = [];
  let webNote = '';
  if (feature.web) {
    if (!settings.tavilyKey.trim()) {
      webNote = '未配置 Tavily Key，本次未联网核对';
    } else {
      try {
        emit.phase('queries');
        const queries = await genQueries(profile, model, req.context, req.question, deps);
        emit.phase('search');
        const seen = new Set<string>();
        for (const q of queries.slice(0, 3)) {
          for (const r of await searchTavily(q, settings.tavilyKey.trim(), settings.tavilyBaseUrl, deps)) {
            if (seen.has(r.url)) continue;
            seen.add(r.url);
            results.push(r);
          }
        }
        results = results.slice(0, LIMITS.searchResults);
        if (!results.length) webNote = '联网检索没有返回结果';
      } catch (e) {
        webNote = e instanceof Error ? e.message : '联网核对失败';
      }
    }
  }

  const sources: SearchSource[] = results.map((r) => ({ title: r.title, url: r.url }));
  const user = buildUser(req.context, req.question, req.history, results);
  emit.phase('thinking');
  let answered = false;
  const res = await chatStream(
    profile,
    model,
    effort,
    ASK_SYSTEM,
    user,
    deps,
    {
      onThinking: (delta) => emit.thinking(delta),
      onText: (delta) => {
        if (!answered) {
          answered = true;
          emit.phase('answer');
        }
        emit.text(delta);
      },
    },
    signal,
  );
  await deps.recordUsage?.(res.promptTokens, res.completionTokens, model);
  const suffix = webNote ? `\n\n（${webNote}）` : '';
  const { answer, followups } = parseFollowups(res.text);
  return { answer: answer + suffix, sources, webUsed: sources.length > 0, followups, model, effort };
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npm test`
Expected: PASS。

- [ ] **Step 5: 类型检查并提交**

```bash
npm run typecheck
git add src/background/assistant.ts tests/assistant-stream.test.ts
git commit -m "feat: 新增流式追问流程 askStream（阶段事件 + 增量 + 用量记账）"
```

---

### Task 3: 端口接线

**Files:**
- Create: `src/background/stream.ts`
- Modify: `src/background/index.ts`
- Test: `tests/stream.test.ts`（新增）

**Interfaces:**
- Consumes: `askStream`、`AskStreamEmit`、`AskStreamResult`（Task 2）；`AssistantDeps`。
- Produces:
  ```ts
  export const ASK_STREAM_PORT = 'ask-stream';
  export interface StreamPort {
    postMessage(message: unknown): void;
    onMessage: { addListener(cb: (msg: unknown) => void): void };
    onDisconnect: { addListener(cb: () => void): void };
  }
  export function handleAskStream(port: StreamPort, deps: AssistantDeps): void;
  ```

- [ ] **Step 1: 写失败的测试**

创建 `tests/stream.test.ts`：

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASK_STREAM_PORT, handleAskStream } from '../src/background/stream.ts';
import { DEFAULT_SETTINGS, defaultProfile } from '../src/shared/constants.ts';
import type { Settings } from '../src/shared/types.ts';
import { installFakeChrome } from './fake-chrome.ts';

function fakePort() {
  const posted: unknown[] = [];
  const listeners: Array<(msg: unknown) => void> = [];
  const disconnects: Array<() => void> = [];
  return {
    posted,
    emit: (msg: unknown) => listeners.forEach((l) => l(msg)),
    disconnect: () => disconnects.forEach((l) => l()),
    port: {
      postMessage: (m: unknown) => posted.push(m),
      onMessage: { addListener: (cb: (msg: unknown) => void) => listeners.push(cb) },
      onDisconnect: { addListener: (cb: () => void) => disconnects.push(cb) },
    },
  };
}

function depsWith(answer = '回答') {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    profiles: [{ ...defaultProfile(), apiKey: 'k' }],
    activeProfileId: 'p1',
    // 关掉联网核对：不配 Tavily Key 时回答会附带提示，这里要断言纯回答文本
    features: { ...DEFAULT_SETTINGS.features, ask: { ...DEFAULT_SETTINGS.features.ask, web: false } },
  };
  return {
    fetch: (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode(`data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"${answer}"}}\n\n`));
            c.enqueue(new TextEncoder().encode('data: {"type":"message_stop"}\n\n'));
            c.close();
          },
        }),
        { status: 200 },
      )) as unknown as typeof fetch,
    getSettings: async () => settings,
    recordUsage: async () => {},
  };
}

test('端口名常量', () => {
  assert.equal(ASK_STREAM_PORT, 'ask-stream');
});

test('start：按阶段、增量、done 的顺序推消息', async () => {
  installFakeChrome();
  const { port, posted, emit } = fakePort();
  handleAskStream(port, depsWith('回答'));
  emit({ type: 'start', request: { feature: 'ask', context: 'ctx', question: 'q' } });
  await new Promise((r) => setTimeout(r, 30));
  const types = posted.map((m) => (m as { type: string }).type);
  assert.deepEqual(types, ['phase', 'phase', 'text', 'done']);
  const phases = posted.filter((m) => (m as { type: string }).type === 'phase').map((m) => (m as { phase: string }).phase);
  assert.deepEqual(phases, ['thinking', 'answer']);
  const done = posted[posted.length - 1] as { answer: string; model: string };
  assert.equal(done.answer, '回答');
  assert.equal(done.model, 'MiniMax-M3.1-Flash');
});

test('只接受追问：深读请求直接报错', async () => {
  installFakeChrome();
  const { port, posted, emit } = fakePort();
  handleAskStream(port, depsWith());
  emit({ type: 'start', request: { feature: 'deep', context: 'ctx', question: 'q' } });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(posted, [{ type: 'error', message: '流式只支持追问' }]);
});

test('端口断开：中止在途请求', async () => {
  installFakeChrome();
  const { port, posted, emit, disconnect } = fakePort();
  handleAskStream(port, depsWith());
  emit({ type: 'start', request: { feature: 'ask', context: 'ctx', question: 'q' } });
  disconnect();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(posted.some((m) => (m as { type: string }).type === 'done'), false);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL（`src/background/stream.ts` 不存在）。

- [ ] **Step 3: 写实现**

创建 `src/background/stream.ts`：

```ts
import type { AskRequest } from '../shared/types.ts';
import { askStream, type AssistantDeps } from './assistant.ts';

export const ASK_STREAM_PORT = 'ask-stream';

export interface StreamPort {
  postMessage(message: unknown): void;
  onMessage: { addListener(cb: (msg: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

/** 一个端口对应一次追问会话：start 开始流式，abort 中止，断开时清理。 */
export function handleAskStream(port: StreamPort, deps: AssistantDeps): void {
  let controller: AbortController | null = null;
  const post = (message: unknown): void => {
    try {
      port.postMessage(message);
    } catch {
      // 端口已断开：内容脚本会自己提示连接中断
    }
  };

  port.onMessage.addListener((raw) => {
    const msg = raw as { type?: string; request?: AskRequest };
    if (msg?.type === 'abort') {
      controller?.abort();
      return;
    }
    if (msg?.type !== 'start' || !msg.request) return;
    controller?.abort();
    const ac = new AbortController();
    controller = ac;
    if (msg.request.feature !== 'ask') {
      post({ type: 'error', message: '流式只支持追问' });
      return;
    }
    void askStream(
      msg.request,
      deps,
      {
        phase: (phase) => post({ type: 'phase', phase }),
        thinking: (delta) => post({ type: 'thinking', delta }),
        text: (delta) => post({ type: 'text', delta }),
      },
      ac.signal,
    )
      .then((r) => {
        if (ac.signal.aborted) return;
        post({ type: 'done', ...r });
      })
      .catch((e: unknown) => {
        if (ac.signal.aborted) {
          post({ type: 'aborted' });
          return;
        }
        post({ type: 'error', message: e instanceof Error ? e.message : '请求失败' });
      });
  });

  port.onDisconnect.addListener(() => {
    controller?.abort();
    controller = null;
  });
}
```

在 `src/background/index.ts` 里：

1. import 增加：

```ts
import { ASK_STREAM_PORT, handleAskStream } from './stream.ts';
```

2. 在 `chrome.runtime.onMessage.addListener(...)` 之后追加：

```ts
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== ASK_STREAM_PORT) return;
  handleAskStream(port, assistantDeps);
});
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npm test`
Expected: PASS。

- [ ] **Step 5: 类型检查并提交**

```bash
npm run typecheck
git add src/background/stream.ts src/background/index.ts tests/stream.test.ts
git commit -m "feat: 追问流式端口接线（start / abort / 断开清理）"
```

---

### Task 4: 抽屉流式界面与内容脚本接线

**Files:**
- Modify: `src/content/drawer.ts`
- Modify: `src/content/index.ts`

**Interfaces:**
- Consumes: 端口协议（Task 3）；`AskRequest`（`src/shared/types.ts`）。
- Produces（`Drawer` 新增方法）：
  ```ts
  beginAnswer(sessionId: number): void;
  setPhase(sessionId: number, phase: 'queries' | 'search' | 'thinking' | 'answer'): void;
  appendThinking(sessionId: number, delta: string): void;
  appendText(sessionId: number, delta: string): void;
  finishAnswer(sessionId: number, r: { answer: string; sources: SearchSource[]; webUsed: boolean; followups: string[] }): void;
  stopAnswer(sessionId: number): void;
  ```
  以及 `DrawerCallbacks.onStop?(): void`。

- [ ] **Step 1: 改 `src/content/drawer.ts`**

1. `DrawerCallbacks` 增加 `onStop?(): void;`。

2. `Turn` 与 `Session` 改为：

```ts
interface Turn {
  role: 'user' | 'assistant';
  text: string;
  thinking?: string;
  /** 思考块是否展开；undefined 视为展开 */
  thinkOpen?: boolean;
  phase?: 'queries' | 'search' | 'thinking' | 'answer';
  streaming?: boolean;
  stopped?: boolean;
  sources?: SearchSource[];
  webUsed?: boolean;
}
```

3. 常量：

```ts
const PHASE_TEXT: Record<string, string> = {
  queries: '正在生成检索词…',
  search: '正在联网检索…',
  thinking: '思考中…',
};
```

4. 类字段增加：

```ts
  private liveSessionId = -1;
  private liveEl: HTMLElement | null = null;
```

5. 发送按钮：把 `this.sendBtn.addEventListener('click', () => this.submit());` 改为：

```ts
    this.sendBtn.addEventListener('click', () => {
      if (this.current?.busy) this.cb.onStop?.();
      else this.submit();
    });
```

`renderSend` 改为：

```ts
  private renderSend(): void {
    const busy = Boolean(this.current?.busy);
    this.sendBtn.disabled = false;
    this.sendBtn.textContent = busy ? '停止' : '发送';
    this.sendBtn.classList.toggle('stop', busy);
  }
```

6. 新增方法（放在 `appendAnswer` 之后）：

```ts
  /** 问题发出后立刻插入一条空的回答轮次，后续增量都落在它上面。 */
  beginAnswer(sessionId: number): void {
    const s = this.sessions.find((x) => x.id === sessionId);
    if (!s) return;
    s.turns.push({ role: 'assistant', text: '', streaming: true });
    s.busy = true;
    s.suggesting = false;
    if (s !== this.current) return;
    this.renderMain();
    this.liveSessionId = sessionId;
    this.liveEl = this.thread.lastElementChild as HTMLElement | null;
  }

  setPhase(sessionId: number, phase: 'queries' | 'search' | 'thinking' | 'answer'): void {
    const t = this.lastTurn(sessionId);
    if (!t) return;
    t.phase = phase;
    this.renderLive();
  }

  appendThinking(sessionId: number, delta: string): void {
    const t = this.lastTurn(sessionId);
    if (!t) return;
    t.thinking = (t.thinking ?? '') + delta;
    this.renderLive();
  }

  appendText(sessionId: number, delta: string): void {
    const t = this.lastTurn(sessionId);
    if (!t) return;
    t.text += delta;
    this.renderLive();
  }

  finishAnswer(sessionId: number, r: { answer: string; sources: SearchSource[]; webUsed: boolean; followups: string[] }): void {
    const s = this.sessions.find((x) => x.id === sessionId);
    const t = this.lastTurn(sessionId);
    if (!s || !t) return;
    t.text = r.answer;
    t.sources = r.sources;
    t.webUsed = r.webUsed;
    t.streaming = false;
    t.phase = undefined;
    s.busy = false;
    s.suggesting = false;
    s.suggestions = r.followups.map((q) => q.trim()).filter(Boolean).slice(0, 3);
    s.index = 0;
    this.renderLive();
    this.renderGhost();
    this.renderSend();
  }

  stopAnswer(sessionId: number): void {
    const s = this.sessions.find((x) => x.id === sessionId);
    const t = this.lastTurn(sessionId);
    if (!s || !t) return;
    t.streaming = false;
    t.stopped = true;
    t.phase = undefined;
    s.busy = false;
    s.suggesting = false;
    this.renderLive();
    this.renderGhost();
    this.renderSend();
  }

  private lastTurn(sessionId: number): Turn | undefined {
    const s = this.sessions.find((x) => x.id === sessionId);
    const t = s?.turns[s.turns.length - 1];
    return t && t.role === 'assistant' ? t : undefined;
  }

  /** 只重绘当前流式那一轮，不动历史轮次。 */
  private renderLive(): void {
    if (this.liveSessionId < 0 || !this.liveEl) return;
    const s = this.sessions.find((x) => x.id === this.liveSessionId);
    const t = s ? this.lastTurn(this.liveSessionId) : undefined;
    if (!s || !t || s !== this.current) return;
    const fresh = this.renderTurn(t);
    this.liveEl.replaceWith(fresh);
    this.liveEl = fresh;
    this.thread.scrollTop = this.thread.scrollHeight;
  }
```

7. `renderMain` 末尾（`this.renderSend();` 之前）重置流式引用：

```ts
    this.liveSessionId = -1;
    this.liveEl = null;
```

8. `renderTurn` 的 assistant 分支改为先渲染状态行与思考块：

```ts
    if (t.streaming && t.phase && t.phase !== 'answer' && !t.text) {
      const st = this.doc.createElement('div');
      st.className = 'status';
      st.textContent = PHASE_TEXT[t.phase] ?? '';
      el.appendChild(st);
    }
    if (t.thinking) {
      const box = this.doc.createElement('div');
      box.className = 'think';
      const open = t.thinkOpen !== false;
      const head = this.doc.createElement('button');
      head.type = 'button';
      head.className = 'think-head';
      head.textContent = open ? '思考' : '思考（已收起）';
      const body = this.doc.createElement('div');
      body.className = 'think-body';
      body.textContent = t.thinking;
      body.hidden = !open;
      head.addEventListener('click', () => {
        t.thinkOpen = !open;
        this.renderLive();
      });
      box.append(head, body);
      el.appendChild(box);
    }
```

并在 `el.append(badge, body);` 之后加：

```ts
    if (t.stopped) {
      const note = this.doc.createElement('div');
      note.className = 'stopped';
      note.textContent = '已停止';
      el.appendChild(note);
    }
```

9. `appendError` 改为：流式失败时去掉空白的回答轮次，已有内容则只收尾状态。

```ts
  appendError(sessionId: number, message: string): void {
    const s = this.sessions.find((x) => x.id === sessionId);
    if (!s) return;
    s.busy = false;
    const last = s.turns[s.turns.length - 1];
    if (last && last.role === 'assistant' && last.streaming) {
      if (!last.text.trim() && !last.thinking) s.turns.pop();
      else {
        last.streaming = false;
        last.phase = undefined;
      }
    }
    if (s !== this.current) return;
    this.renderMain();
    const el = this.doc.createElement('div');
    el.className = 'msg err';
    el.textContent = message;
    this.thread.appendChild(el);
    this.thread.scrollTop = this.thread.scrollHeight;
    this.renderSend();
  }
```

10. CSS 字符串里追加：

```css
.status { font-size: 12px; color: #6b7280; padding: 2px 0 6px; }
.think { margin: 2px 0 8px; border: 1px solid #e3e6ea; border-radius: 8px; background: #f7f8fa; }
.think-head { display: block; width: 100%; text-align: left; padding: 6px 10px; border: 0; background: transparent; font: inherit; font-size: 12px; color: #6b7280; cursor: pointer; }
.think-body { padding: 0 10px 8px; font-size: 12px; line-height: 1.6; color: #6b7280; white-space: pre-wrap; word-break: break-word; }
.stopped { margin-top: 6px; font-size: 12px; color: #9aa3ad; }
.send.stop { background: #c0392b; border-color: #c0392b; color: #fff; }
```

- [ ] **Step 2: 改 `src/content/index.ts`**

1. `Drawer` 构造参数增加 `onStop: () => this.stopAsk(),`。

2. 类字段增加 `private streamPort: chrome.runtime.Port | null = null;`。

3. `sendAsk` 整体替换为：

```ts
  private async sendAsk(question: string): Promise<void> {
    const drawer = this.drawer;
    if (!drawer) return;
    const context = drawer.currentContext();
    // 历史要在插入本轮问题与空回答之前取，否则会把它们算进去
    const history = drawer.history().slice(0, -1);
    const sessionId = drawer.appendQuestion(question);
    drawer.beginAnswer(sessionId);
    this.streamPort?.disconnect();
    const port = chrome.runtime.connect({ name: 'ask-stream' });
    this.streamPort = port;
    const close = (): void => {
      if (this.streamPort !== port) return;
      this.streamPort = null;
      port.disconnect();
    };
    port.onMessage.addListener((raw) => {
      if (this.streamPort !== port) return;
      const msg = raw as
        | { type: 'phase'; phase: 'queries' | 'search' | 'thinking' | 'answer' }
        | { type: 'thinking'; delta: string }
        | { type: 'text'; delta: string }
        | { type: 'done'; answer: string; sources: SearchSource[]; webUsed: boolean; followups: string[] }
        | { type: 'error'; message: string }
        | { type: 'aborted' };
      if (msg.type === 'phase') drawer.setPhase(sessionId, msg.phase);
      else if (msg.type === 'thinking') drawer.appendThinking(sessionId, msg.delta);
      else if (msg.type === 'text') drawer.appendText(sessionId, msg.delta);
      else if (msg.type === 'done') {
        drawer.finishAnswer(sessionId, msg);
        close();
      } else if (msg.type === 'error') {
        drawer.appendError(sessionId, msg.message);
        close();
      } else if (msg.type === 'aborted') {
        drawer.stopAnswer(sessionId);
        close();
      }
    });
    port.onDisconnect.addListener(() => {
      if (this.streamPort !== port) return;
      this.streamPort = null;
      drawer.appendError(sessionId, '连接中断，可重试');
    });
    port.postMessage({ type: 'start', request: { feature: 'ask', context, question, history } });
  }

  private stopAsk(): void {
    this.streamPort?.postMessage({ type: 'abort' });
  }
```

- [ ] **Step 3: 类型检查与单测**

Run: `npm run typecheck && npm test`
Expected: PASS（单测不覆盖内容脚本，但类型必须通过）。

- [ ] **Step 4: 提交**

```bash
git add src/content/drawer.ts src/content/index.ts
git commit -m "feat: 抽屉流式渲染（状态行、思考块、停止按钮）与端口接线"
```

---

### Task 5: 端到端（mock 流式 + 新用例）

**Files:**
- Modify: `tests/e2e/mock-server.ts`
- Test: `tests/e2e/ask-stream.spec.ts`（新增）

**Interfaces:**
- Consumes: 端口协议、抽屉新方法（Task 3、Task 4）。
- Produces: `MockServer.setStreamMode(mode: 'fast' | 'slow')`；`shots/ask-stream.png`。

- [ ] **Step 1: 给 mock server 加流式**

在 `tests/e2e/mock-server.ts` 里：

1. `MockServer` 接口增加 `setStreamMode(mode: 'fast' | 'slow'): void;`。

2. `state` 增加 `streamMode: 'fast' | 'slow' = 'fast'`。

3. 在 `if (req.method === 'POST' && (url === '/v1/messages' || url === '/v1/chat/completions'))` 分支里，算出 `text` 之后、`res.end(...)` 之前插入：

```ts
        if (body.stream === true) {
          res.setHeader('Content-Type', 'text/event-stream');
          const anthropic = url === '/v1/messages';
          const half = Math.max(1, Math.ceil(text.length / 2));
          const parts = [text.slice(0, half), text.slice(half)];
          const frames = anthropic
            ? [
                `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } })}\n\n`,
                `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '先想一下' } })}\n\n`,
                ...parts.map((p) => `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: p } })}\n\n`),
                `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10 } })}\n\n`,
                'data: {"type":"message_stop"}\n\n',
              ]
            : [
                `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '先想一下' } }] })}\n\n`,
                ...parts.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`),
                `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10 } })}\n\n`,
                'data: [DONE]\n\n',
              ];
          const gap = state.streamMode === 'slow' ? 400 : 0;
          void (async () => {
            for (const frame of frames) {
              res.write(frame);
              if (gap) await new Promise((r) => setTimeout(r, gap));
            }
            res.end();
          })();
          return;
        }
```

4. 返回对象增加：

```ts
    setStreamMode(mode) {
      state.streamMode = mode;
    },
```

- [ ] **Step 2: 写端到端用例**

创建 `tests/e2e/ask-stream.spec.ts`：

```ts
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

test('追问：思考块出现，正文逐字到达，完成后有来源与后续问题', async ({ context, mock }) => {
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

test('追问：思考块可折叠', async ({ context }) => {
  const page = await openArticle(context);
  await openAsk(page);
  await page.locator('#bt-drawer-host textarea').fill('测试问题');
  await page.locator('#bt-drawer-host textarea').press('Enter');
  await expect(page.locator('#bt-drawer-host .think-body')).toBeVisible();
  await page.locator('#bt-drawer-host .think-head').click();
  await expect(page.locator('#bt-drawer-host .think-body')).toBeHidden();
  await expect(page.locator('#bt-drawer-host .think-head')).toContainText('已收起');
});
```

- [ ] **Step 3: 跑端到端**

```bash
npm run build:e2e
npx playwright test --reporter=line
```

Expected: 全部通过（含原有 23 个用例——追问类用例现在走端口流式）。

- [ ] **Step 4: 提交**

```bash
git add tests/e2e/mock-server.ts tests/e2e/ask-stream.spec.ts
git commit -m "test: mock 支持流式返回，新增追问流式端到端用例"
```

---

### Task 6: 构建与交付

**Files:**
- 生成：`dist/`、`dist-safari/`、`safari/.../Resources/*`、`bilingual-translate-0.9.5-m4-stream-demo.zip`、`shots/ask-stream.png`

- [ ] **Step 1: 全量验证**

```bash
npm run typecheck
npm test
npm run build
npm run build:safari
npx playwright test --reporter=line
```

Expected: 全部通过；Safari 资源已同步。

- [ ] **Step 2: 打 demo 包**

```bash
rm -f bilingual-translate-0.9.5-m4-stream-demo.zip
zip -r -q bilingual-translate-0.9.5-m4-stream-demo.zip dist
```

- [ ] **Step 3: 提交**

```bash
git add safari
git commit -m "chore: 同步 Safari 构建产物"
```

---

## 自检记录

- 规格覆盖：4.1 端口协议 → Task 3；4.2 `chatStream` → Task 1；4.3 `askStream` → Task 2；4.4 抽屉与内容脚本 → Task 4；4.5 测试 → Task 1、2、3、5；第 5 节验收 → Task 5、6；第 6 节「不做」→ 无对应任务（明确排除）。
- 类型一致性：`chatStream(profile, model, effort, system, user, deps, handlers, signal)` 在 Task 1 定义、Task 2 调用；`askStream(req, deps, emit, signal)` 在 Task 2 定义、Task 3 调用；端口事件字段与 Task 4 的 `msg.type` 分支一一对应。
- 占位符：无。
