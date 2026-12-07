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
