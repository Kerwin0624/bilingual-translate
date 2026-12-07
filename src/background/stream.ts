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
