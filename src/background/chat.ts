import { LIMITS } from '../shared/constants.ts';
import { maxOutputTokens, thinkingParams } from '../shared/models.ts';
import type { ApiProfile, ReasoningEffort } from '../shared/types.ts';

export interface ChatDeps {
  fetch: typeof fetch;
}

export interface ChatResult {
  text: string;
  promptTokens: number;
  completionTokens: number;
}

export class ChatError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const HARD_OUTPUT_CAP = 262144;
const unsupportedThinking = new Set<string>();

/** 测试用：清空「思考参数被拒」的记忆。 */
export function resetChatState(): void {
  unsupportedThinking.clear();
}

function anthropicUrl(baseUrl: string, path: string): string {
  const root = baseUrl.replace(/\/+$/, '');
  return root.endsWith('/v1') ? `${root}${path}` : `${root}/v1${path}`;
}

function mapStatus(status: number): ChatError {
  if (status === 401 || status === 403) return new ChatError('auth', 'API Key 无效或无权限');
  if (status === 429) return new ChatError('rate-limit', '请求过于频繁，请稍后重试');
  if (status >= 500) return new ChatError('network', `服务暂时不可用（HTTP ${status}）`);
  return new ChatError('unknown', `请求失败（HTTP ${status}）`);
}

/** 一次普通对话（非 JSON 数组模式），按配置的协议分发；思考参数被拒时去掉重试，输出被思考占满时提高上限重试一次。 */
export async function chatOnce(
  profile: ApiProfile,
  model: string,
  effort: ReasoningEffort,
  system: string,
  user: string,
  deps: ChatDeps,
): Promise<ChatResult> {
  if (!profile.apiKey.trim()) throw new ChatError('no-key', '未设置 API Key');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIMITS.requestTimeoutMs);
  const anthropic = profile.protocol === 'anthropic';
  const url = anthropic ? anthropicUrl(profile.baseUrl, '/messages') : `${profile.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = anthropic
    ? {
        'Content-Type': 'application/json',
        'x-api-key': profile.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      }
    : { 'Content-Type': 'application/json', Authorization: `Bearer ${profile.apiKey}` };
  const guard = `${profile.protocol}:${model}`;
  let extra = unsupportedThinking.has(guard) ? {} : thinkingParams(model, effort, profile.protocol);
  let cap = maxOutputTokens(model);
  let doubled = false;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const body = anthropic
        ? { model, max_tokens: cap, system, messages: [{ role: 'user', content: user }], ...extra }
        : {
            model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            stream: false,
            max_completion_tokens: cap,
            ...extra,
          };
      const res = await deps.fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
      if (res.status === 400 && Object.keys(extra).length) {
        unsupportedThinking.add(guard);
        extra = {};
        continue;
      }
      if (!res.ok) throw mapStatus(res.status);
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>;
        content?: Array<{ type?: string; text?: string }>;
        stop_reason?: string;
        usage?: { prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number };
        base_resp?: { status_code?: number; status_msg?: string };
        error?: { type?: string; message?: string };
      };
      const code = json.base_resp?.status_code ?? 0;
      if (code !== 0) {
        if (code === 1004 || code === 2049) throw new ChatError('auth', 'API Key 无效');
        if (code === 1008 || code === 2053 || code === 2067) throw new ChatError('balance', '账户余额不足');
        if (code === 1002 || code === 2045 || code === 2062) throw new ChatError('rate-limit', '请求过于频繁，请稍后重试');
        if (code === 2013 && Object.keys(extra).length) {
          unsupportedThinking.add(guard);
          extra = {};
          continue;
        }
        throw new ChatError('unknown', json.base_resp?.status_msg ?? `错误码 ${code}`);
      }
      if (json.error) throw new ChatError('unknown', json.error.message ?? '请求失败');
      const text = anthropic
        ? (json.content ?? [])
            .filter((block) => block.type === 'text')
            .map((block) => block.text ?? '')
            .join('')
        : typeof json.choices?.[0]?.message?.content === 'string'
          ? (json.choices[0]!.message!.content as string)
          : '';
      if (!text.trim()) {
        const truncated = anthropic ? json.stop_reason === 'max_tokens' : json.choices?.[0]?.finish_reason === 'length';
        if (truncated && !doubled && cap < HARD_OUTPUT_CAP) {
          cap = Math.min(cap * 2, HARD_OUTPUT_CAP);
          doubled = true;
          continue;
        }
        throw new ChatError('format', truncated ? '思考占满输出上限，请调低思考强度' : '模型没有返回内容');
      }
      return {
        text,
        promptTokens: json.usage?.prompt_tokens ?? json.usage?.input_tokens ?? 0,
        completionTokens: json.usage?.completion_tokens ?? json.usage?.output_tokens ?? 0,
      };
    }
    throw new ChatError('unknown', '请求失败');
  } finally {
    clearTimeout(timer);
  }
}

export interface StreamHandlers {
  onThinking(delta: string): void;
  onText(delta: string): void;
}

export interface StreamResult {
  text: string;
  promptTokens: number;
  completionTokens: number;
}

/** 只处理 data: 行；跨 chunk 的半行留在缓冲里等下一块。 */
async function readSse(body: ReadableStream<Uint8Array>, onData: (json: Record<string, unknown>) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx = buf.indexOf('\n');
    while (idx >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (line.startsWith('data:')) {
        const payload = line.slice(5).trim();
        if (payload && payload !== '[DONE]') {
          try {
            onData(JSON.parse(payload) as Record<string, unknown>);
          } catch {
            // 坏行直接忽略，不影响后面的增量
          }
        }
      }
      idx = buf.indexOf('\n');
    }
  }
}

function shouldFallback(e: unknown): boolean {
  if (e instanceof ChatError) return e.code === 'network' || e.code === 'unknown';
  return true;
}

/** 流式对话：思考与正文增量通过 handlers 实时吐出；失败回退与 chatOnce 一致。 */
export async function chatStream(
  profile: ApiProfile,
  model: string,
  effort: ReasoningEffort,
  system: string,
  user: string,
  deps: ChatDeps,
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<StreamResult> {
  if (!profile.apiKey.trim()) throw new ChatError('no-key', '未设置 API Key');
  if (signal.aborted) throw new ChatError('unknown', '请求已中止');
  const anthropic = profile.protocol === 'anthropic';
  const url = anthropic ? anthropicUrl(profile.baseUrl, '/messages') : `${profile.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = anthropic
    ? {
        'Content-Type': 'application/json',
        'x-api-key': profile.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      }
    : { 'Content-Type': 'application/json', Authorization: `Bearer ${profile.apiKey}` };
  const guard = `${profile.protocol}:${model}`;
  let extra = unsupportedThinking.has(guard) ? {} : thinkingParams(model, effort, profile.protocol);
  let cap = maxOutputTokens(model);
  let doubled = false;
  let emitted = false;

  const run = async (): Promise<StreamResult> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const body = anthropic
        ? { model, max_tokens: cap, system, messages: [{ role: 'user', content: user }], stream: true, ...extra }
        : {
            model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            stream: true,
            max_completion_tokens: cap,
            ...extra,
          };
      const res = await deps.fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
      if (res.status === 400 && Object.keys(extra).length) {
        unsupportedThinking.add(guard);
        extra = {};
        continue;
      }
      if (!res.ok) throw mapStatus(res.status);
      if (!res.body) throw new ChatError('unknown', '接口没有返回流');

      const acc = { text: '', promptTokens: 0, completionTokens: 0, truncated: false };
      await readSse(res.body, (json) => {
        if (anthropic) {
          const type = json.type as string | undefined;
          if (type === 'content_block_delta') {
            const delta = json.delta as { type?: string; text?: string; thinking?: string } | undefined;
            if (delta?.type === 'thinking_delta' && delta.thinking) {
              emitted = true;
              handlers.onThinking(delta.thinking);
            } else if (delta?.type === 'text_delta' && delta.text) {
              emitted = true;
              acc.text += delta.text;
              handlers.onText(delta.text);
            }
          } else if (type === 'message_delta') {
            const delta = json.delta as { stop_reason?: string } | undefined;
            if (delta?.stop_reason === 'max_tokens') acc.truncated = true;
            const usage = json.usage as { output_tokens?: number } | undefined;
            if (usage?.output_tokens) acc.completionTokens = usage.output_tokens;
          } else if (type === 'message_start') {
            const message = json.message as { usage?: { input_tokens?: number; output_tokens?: number } } | undefined;
            if (message?.usage) {
              acc.promptTokens = message.usage.input_tokens ?? 0;
              acc.completionTokens = message.usage.output_tokens ?? 0;
            }
          }
          return;
        }
        const choice = (json.choices as Array<{ delta?: { content?: unknown; reasoning_content?: unknown }; finish_reason?: string }> | undefined)?.[0];
        const delta = choice?.delta;
        if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content) {
          emitted = true;
          handlers.onThinking(delta.reasoning_content);
        }
        if (typeof delta?.content === 'string' && delta.content) {
          emitted = true;
          acc.text += delta.content;
          handlers.onText(delta.content);
        }
        if (choice?.finish_reason === 'length') acc.truncated = true;
        const usage = json.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
        if (usage) {
          acc.promptTokens = usage.prompt_tokens ?? acc.promptTokens;
          acc.completionTokens = usage.completion_tokens ?? acc.completionTokens;
        }
      });

      if (acc.text.trim()) return { text: acc.text, promptTokens: acc.promptTokens, completionTokens: acc.completionTokens };
      if (acc.truncated && !emitted && !doubled && cap < HARD_OUTPUT_CAP) {
        cap = Math.min(cap * 2, HARD_OUTPUT_CAP);
        doubled = true;
        continue;
      }
      throw new ChatError('format', acc.truncated ? '思考占满输出上限，请调低思考强度' : '模型没有返回内容');
    }
    throw new ChatError('unknown', '请求失败');
  };

  try {
    return await run();
  } catch (e) {
    // 已经吐出内容、或用户中止：不能再退回，否则内容会重复
    if (emitted || signal.aborted || !shouldFallback(e)) throw e;
    const r = await chatOnce(profile, model, effort, system, user, deps);
    if (r.text) handlers.onText(r.text);
    return r;
  }
}

