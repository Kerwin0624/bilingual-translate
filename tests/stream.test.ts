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
