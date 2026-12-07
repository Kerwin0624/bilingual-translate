import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockServer {
  baseUrl: string;
  tavilyBaseUrl: string;
  readonly requests: number;
  /** 每次翻译请求带上去的原文数组，按到达顺序记录。 */
  readonly batches: string[][];
  /** 每次模型请求的原始请求体，按到达顺序记录（用来断言多轮历史）。 */
  readonly askBodies: string[];
  setMode(mode: 'ok' | 'unauthorized'): void;
  /** 流式返回的节奏：fast 立刻写完，slow 每帧间隔 400ms（给「停止」用例留时间） */
  setStreamMode(mode: 'fast' | 'slow'): void;
  close(): Promise<void>;
}

const DICT: Record<string, string> = {
  'Home / Newsroom': '首页 / 新闻中心',
  'NVIDIA Announces Expanded National Security and Export Controls Compliance Programs': 'NVIDIA 宣布扩大国家安全与出口管制合规项目',
  'NVIDIA today announced an expansion of its national security and export control compliance programs to strengthen oversight of how its technology is sold, deployed and accessed worldwide.':
    'NVIDIA 今日宣布扩大其国家安全与出口管制合规项目，以加强对技术在全球范围内销售、部署和访问方式的监督。',
  'Protecting U.S. national security and advancing U.S. technological leadership are core priorities for NVIDIA, said Jensen Huang.':
    '保护美国国家安全、推进美国技术领导地位是 NVIDIA 的核心优先事项，黄仁勋表示。',
  'Supporting America First-and-Best Supply': '支持美国优先且最佳的供应',
  'NVIDIA has always supported first and best access to leading U.S. chips for customers in the U.S. and allied countries.':
    'NVIDIA 始终支持美国及盟国客户优先获得领先的美国芯片。',
  'Chief Compliance Officer: NVIDIA has created a new role.': '首席合规官：NVIDIA 设立了一个新职位。',
  'Vice President of Global Intelligence: NVIDIA has a new vice president.': '全球情报副总裁：NVIDIA 新设了一位副总裁。',
  Program: '项目',
  Scope: '范围',
  Compliance: '合规',
  Worldwide: '全球',
  'A brand new paragraph': '一个全新的段落',
};

const translate = (text: string): string => DICT[text] ?? '这是一段测试用的中文译文。';

export async function startMockServer(): Promise<MockServer> {
  const state = { requests: 0, mode: 'ok' as 'ok' | 'unauthorized', batches: [] as string[][], askBodies: [] as string[], streamMode: 'fast' as 'fast' | 'slow' };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      const url = req.url ?? '';
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {};
      if (req.method === 'GET' && url === '/v1/models') {
        res.end(JSON.stringify({ data: [{ id: 'MiniMax-M3.1-Flash' }, { id: 'MiniMax-M3' }] }));
        return;
      }
      if (req.method === 'POST' && url === '/tavily/search') {
        res.end(JSON.stringify({ results: [{ title: '来源一', url: 'https://example.com/s1', content: '检索到的正文片段' }] }));
        return;
      }
      if (req.method === 'POST' && (url === '/v1/messages' || url === '/v1/chat/completions')) {
        state.requests++;
        state.askBodies.push(JSON.stringify(body));
        if (state.mode === 'unauthorized') {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: { type: 'authentication_error', message: 'unauthorized' } }));
          return;
        }
        const anthropic = url === '/v1/messages';
        const system = anthropic ? String(body.system ?? '') : String((body.messages as Array<{ content: string }>)[0]?.content ?? '');
        const userText = anthropic
          ? String((body.messages as Array<{ content: string }>)[0]?.content ?? '')
          : String((body.messages as Array<{ content: string }>)[1]?.content ?? '');
        let text: string;
        if (system.includes('最值得追问的问题')) text = JSON.stringify(['建议问题一？', '建议问题二？', '建议问题三？']);
        else if (system.includes('查询词')) text = JSON.stringify(['核对查询词']);
        else if (system.includes('解读成一个 JSON 对象')) {
          text = JSON.stringify({
            one: '这是一段**测试**结论',
            terms: ['术语一：解释 `缩写`'],
            background: '测试背景',
            procurement: '测试启示',
            questions: ['追问一？', '追问二？'],
          });
        } else if (system.includes('网页阅读助手')) {
          text = [
            '这是测试回答 [1]',
            '',
            '- 要点一',
            '- 要点二',
            '',
            '**重点** 与 `code`',
            '',
            '| 列 | 值 |',
            '| --- | --- |',
            '| a | 1 |',
            '',
            'FOLLOWUPS: ["后续问题一？","后续问题二？"]',
          ].join('\n');
        }
        else {
          const items = JSON.parse(userText) as string[];
          state.batches.push(items);
          text = JSON.stringify(items.map(translate));
        }
        if (body.stream === true) {
          res.setHeader('Content-Type', 'text/event-stream');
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
          // 慢速模式：每帧间隔 1 秒，给「停止」与「手动折叠思考块」的用例留出稳定的操作窗口
          const gap = state.streamMode === 'slow' ? 1000 : 0;
          void (async () => {
            for (const frame of frames) {
              // 客户端中止后连接已断，别再往里写
              if (res.writableEnded || res.destroyed) return;
              res.write(frame);
              if (gap) await new Promise((r) => setTimeout(r, gap));
            }
            if (!res.writableEnded && !res.destroyed) res.end();
          })();
          return;
        }
        const usage = anthropic ? { input_tokens: 10, output_tokens: 10 } : { prompt_tokens: 10, completion_tokens: 10 };
        res.end(
          JSON.stringify(
            anthropic
              ? { content: [{ type: 'text', text }], usage, base_resp: { status_code: 0 } }
              : { choices: [{ message: { content: text } }], usage, base_resp: { status_code: 0 } },
          ),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  return {
    baseUrl: base + '/v1',
    tavilyBaseUrl: base + '/tavily',
    get requests() {
      return state.requests;
    },
    get batches() {
      return state.batches;
    },
    get askBodies() {
      return state.askBodies;
    },
    setMode(mode) {
      state.mode = mode;
    },
    setStreamMode(mode) {
      state.streamMode = mode;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
