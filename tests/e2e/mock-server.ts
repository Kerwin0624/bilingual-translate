import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockServer {
  baseUrl: string;
  readonly requests: number;
  setMode(mode: 'ok' | 'unauthorized'): void;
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
  const state = { requests: 0, mode: 'ok' as 'ok' | 'unauthorized' };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.end(JSON.stringify({ data: [{ id: 'MiniMax-M3.1-Flash' }, { id: 'MiniMax-M3' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        state.requests++;
        if (state.mode === 'unauthorized') {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: Array<{ content: string }> };
        const texts = JSON.parse(body.messages[1]!.content) as string[];
        res.end(
          JSON.stringify({
            id: 'mock',
            choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(texts.map(translate)) }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 10 },
            base_resp: { status_code: 0, status_msg: 'success' },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    get requests() {
      return state.requests;
    },
    setMode(mode) {
      state.mode = mode;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
