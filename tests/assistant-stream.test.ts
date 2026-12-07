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
          'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"\\nFOLLOWUPS: [\\"后续一？\\"]"}}\n\n',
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
