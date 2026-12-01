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
  const p: ApiProfile = { ...defaultProfile(), apiKey: 'k', protocol: 'openai', baseUrl: 'https://api.minimaxi.com/v1', ...profile };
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
