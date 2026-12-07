import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatOnce, resetChatState } from '../src/background/chat.ts';
import { defaultProfile } from '../src/shared/constants.ts';
import type { ApiProfile } from '../src/shared/types.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function profile(over: Partial<ApiProfile> = {}): ApiProfile {
  return { ...defaultProfile(), apiKey: 'k', ...over };
}

test('M4 + Anthropic：发 output_config.effort，上限 32768', async () => {
  resetChatState();
  const bodies: Array<Record<string, unknown>> = [];
  const deps = {
    fetch: (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return jsonResponse({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 2 } });
    }) as unknown as typeof fetch,
  };
  const res = await chatOnce(profile(), 'MiniMax-M4', 'high', 'sys', 'user', deps);
  assert.equal(res.text, 'ok');
  assert.deepEqual(bodies[0]!.output_config, { effort: 'high' });
  assert.equal(bodies[0]!.max_tokens, 32768);
  assert.equal('reasoning_effort' in bodies[0]!, false);
});

test('M4 + OpenAI 兼容：发 reasoning_effort', async () => {
  resetChatState();
  const bodies: Array<Record<string, unknown>> = [];
  const deps = {
    fetch: (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return jsonResponse({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 2 } });
    }) as unknown as typeof fetch,
  };
  await chatOnce(profile({ protocol: 'openai', baseUrl: 'https://api.minimaxi.com/v1' }), 'MiniMax-M4', 'low', 'sys', 'user', deps);
  assert.equal(bodies[0]!.reasoning_effort, 'low');
  assert.equal(bodies[0]!.max_completion_tokens, 32768);
});

test('输出被思考占满：上限翻倍重试一次', async () => {
  resetChatState();
  const caps: number[] = [];
  let n = 0;
  const deps = {
    fetch: (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { max_tokens: number };
      caps.push(body.max_tokens);
      n++;
      if (n === 1) return jsonResponse({ content: [{ type: 'thinking', thinking: '…' }], stop_reason: 'max_tokens' });
      return jsonResponse({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 2 } });
    }) as unknown as typeof fetch,
  };
  const res = await chatOnce(profile(), 'MiniMax-M4', 'max', 'sys', 'user', deps);
  assert.equal(res.text, 'ok');
  assert.deepEqual(caps, [32768, 65536]);
});

test('两次都被占满：给出明确提示', async () => {
  resetChatState();
  const deps = {
    fetch: (async () => jsonResponse({ content: [], stop_reason: 'max_tokens' })) as unknown as typeof fetch,
  };
  await assert.rejects(chatOnce(profile(), 'MiniMax-M4', 'max', 'sys', 'user', deps), /思考占满输出上限/);
});

test('思考参数被拒（400）：去掉参数重试一次', async () => {
  resetChatState();
  const bodies: Array<Record<string, unknown>> = [];
  let n = 0;
  const deps = {
    fetch: (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      n++;
      if (n === 1) return jsonResponse({ error: { message: 'bad param' } }, 400);
      return jsonResponse({ content: [{ type: 'text', text: 'ok' }] });
    }) as unknown as typeof fetch,
  };
  const res = await chatOnce(profile(), 'MiniMax-M4', 'high', 'sys', 'user', deps);
  assert.equal(res.text, 'ok');
  assert.equal('output_config' in bodies[0]!, true);
  assert.equal('output_config' in bodies[1]!, false);
});
