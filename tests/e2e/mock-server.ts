import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockServer {
  baseUrl: string;
  readonly requests: number;
  setMode(mode: 'ok' | 'unauthorized'): void;
  close(): Promise<void>;
}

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
            choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(texts.map((t) => `【译】${t}`)) }, finish_reason: 'stop' }],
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
