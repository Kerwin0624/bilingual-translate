import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ask, parseDeep, parseFollowups, suggest } from '../src/background/assistant.ts';
import { searchTavily } from '../src/background/tavily.ts';
import { DEFAULT_SETTINGS, defaultProfile } from '../src/shared/constants.ts';
import type { ApiProfile, Settings } from '../src/shared/types.ts';
import { installFakeChrome } from './fake-chrome.ts';

function settingsWith(profile: Partial<ApiProfile>, features?: Partial<Settings['features']>): Settings {
  const p: ApiProfile = { ...defaultProfile(), apiKey: 'k', ...profile };
  return { ...DEFAULT_SETTINGS, profiles: [p], activeProfileId: p.id, tavilyKey: 'tvly-test', features: { ...DEFAULT_SETTINGS.features, ...(features ?? {}) } };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('parseDeep：容忍代码块包裹与缺字段', () => {
  const deep = parseDeep('好的：```json\n{"one":"结论","terms":["术语"],"background":"背景","procurement":"启示","questions":["q1","q2","q3","q4"]}\n```');
  assert.equal(deep?.one, '结论');
  assert.deepEqual(deep?.terms, ['术语']);
  assert.equal(deep?.questions.length, 4);
  assert.equal(parseDeep('not json'), null);
});

test('parseFollowups：剥掉末尾的 FOLLOWUPS 行；格式不对就整段当回答', () => {
  const ok = parseFollowups('回答正文 [1]\nFOLLOWUPS: ["问题一？", "问题二？"]');
  assert.equal(ok.answer, '回答正文 [1]');
  assert.deepEqual(ok.followups, ['问题一？', '问题二？']);
  const wrapped = parseFollowups('回答正文\n```json\nFOLLOWUPS: ["问题一？"]\n```');
  assert.equal(wrapped.answer, '回答正文');
  assert.deepEqual(wrapped.followups, ['问题一？']);
  const none = parseFollowups('只有回答');
  assert.equal(none.answer, '只有回答');
  assert.deepEqual(none.followups, []);
  const broken = parseFollowups('回答\nFOLLOWUPS: [不是 JSON]');
  assert.equal(broken.answer, '回答\nFOLLOWUPS: [不是 JSON]');
  assert.deepEqual(broken.followups, []);
});

test('suggest：按选区生成预填问题，失败时返回空数组', async () => {
  installFakeChrome();
  const systems: string[] = [];
  const deps = {
    fetch: (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { system: string };
      systems.push(body.system);
      return jsonResponse({ content: [{ type: 'text', text: '["问题一？", "问题二？", "问题三？", "问题四？"]' }] });
    }) as unknown as typeof fetch,
    getSettings: async () => settingsWith({}),
  };
  const res = await suggest({ context: 'ctx' }, deps);
  assert.equal(res.ok, true);
  assert.deepEqual(res.questions, ['问题一？', '问题二？', '问题三？']);
  assert.equal(systems.length, 1);

  const bad = await suggest({ context: 'ctx' }, { ...deps, fetch: (async () => jsonResponse({}, 401)) as unknown as typeof fetch });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.questions, []);
});

test('searchTavily：映射结果并截断正文；401 报错', async () => {
  const results = await searchTavily('q', 'tvly-x', 'https://api.tavily.com', {
    fetch: (async () => jsonResponse({ results: [{ title: 'T', url: 'https://a', content: 'x'.repeat(2000) }, { url: '' }] })) as unknown as typeof fetch,
  });
  assert.equal(results.length, 1);
  assert.equal(results[0]!.title, 'T');
  assert.equal(results[0]!.content.length, 1200);
  await assert.rejects(
    searchTavily('q', 'bad', 'https://api.tavily.com', { fetch: (async () => jsonResponse({}, 401)) as unknown as typeof fetch }),
    /Tavily Key 无效/,
  );
});

test('追问（不联网）：返回回答', async () => {
  installFakeChrome();
  const calls: string[] = [];
  const res = await ask(
    { feature: 'ask', context: 'ctx', question: '这是什么意思？' },
    {
      fetch: (async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as { system: string };
        calls.push(body.system);
        return jsonResponse({ content: [{ type: 'text', text: '回答正文' }], usage: { input_tokens: 1, output_tokens: 2 } });
      }) as unknown as typeof fetch,
      getSettings: async () => settingsWith({}, { ask: { model: 'm', reasoningEffort: 'medium', web: false } }),
    },
  );
  assert.equal(res.ok, true);
  assert.equal(res.answer, '回答正文');
  assert.equal(res.webUsed, false);
  assert.deepEqual(res.sources, []);
  assert.deepEqual(res.followups, []);
  assert.equal(calls.length, 1);
});

test('追问（联网）：先查再答，回答带来源', async () => {
  installFakeChrome();
  const urls: string[] = [];
  const res = await ask(
    { feature: 'ask', context: 'ctx', question: 'q' },
    {
      fetch: (async (url: string, init: RequestInit) => {
        urls.push(url);
        if (url.includes('/search')) return jsonResponse({ results: [{ title: '来源一', url: 'https://s1', content: 'c1' }] });
        const body = JSON.parse(String(init.body)) as { system: string };
        if (body.system.includes('查询词')) return jsonResponse({ content: [{ type: 'text', text: '["query one"]' }] });
        return jsonResponse({ content: [{ type: 'text', text: '基于检索的回答 [1]' }] });
      }) as unknown as typeof fetch,
      getSettings: async () => settingsWith({}, { ask: { model: 'm', reasoningEffort: 'medium', web: true } }),
    },
  );
  assert.equal(res.ok, true);
  assert.equal(res.webUsed, true);
  assert.deepEqual(res.sources, [{ title: '来源一', url: 'https://s1' }]);
  assert.equal(urls.filter((u) => u.includes('/search')).length, 1);
});

test('深读：解析成结构化卡片', async () => {
  installFakeChrome();
  const res = await ask(
    { feature: 'deep', context: 'ctx', question: '请解读这段原文' },
    {
      fetch: (async () =>
        jsonResponse({
          content: [{ type: 'text', text: JSON.stringify({ one: '一句话', terms: ['t'], background: 'bg', procurement: 'biz', questions: ['q1'] }) }],
        })) as unknown as typeof fetch,
      getSettings: async () => settingsWith({}, { deep: { model: 'm', reasoningEffort: 'max', web: false } }),
    },
  );
  assert.equal(res.ok, true);
  assert.equal(res.deep?.one, '一句话');
  assert.equal(res.answer, '一句话');
});

test('ask：返回实际使用的模型与档位', async () => {
  installFakeChrome();
  const res = await ask(
    { feature: 'ask', context: 'ctx', question: 'q' },
    {
      fetch: (async () => jsonResponse({ content: [{ type: 'text', text: '回答正文' }], usage: { input_tokens: 1, output_tokens: 2 } })) as unknown as typeof fetch,
      getSettings: async () => settingsWith({}, { ask: { model: 'MiniMax-M4', reasoningEffort: 'high', web: false } }),
    },
  );
  assert.equal(res.ok, true);
  assert.equal(res.model, 'MiniMax-M4');
  assert.equal(res.effort, 'high');
});

test('未设置 Key：返回错误', async () => {
  installFakeChrome();
  const res = await ask(
    { feature: 'ask', context: 'ctx', question: 'q' },
    {
      fetch: (async () => jsonResponse({})) as unknown as typeof fetch,
      getSettings: async () => settingsWith({ apiKey: '' }, { ask: { model: 'm', reasoningEffort: 'medium', web: false } }),
    },
  );
  assert.equal(res.ok, false);
  assert.match(res.error ?? '', /Key/);
});
