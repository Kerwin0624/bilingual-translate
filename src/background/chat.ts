import { LIMITS } from '../shared/constants.ts';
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

const unsupportedThinking = new Set<string>();

function thinkingFor(model: string, effort: ReasoningEffort): Record<string, unknown> {
  if (unsupportedThinking.has(model)) return {};
  if (/m3\.1/i.test(model)) return { reasoning_effort: effort === 'off' ? 'low' : effort };
  if (/(^|[-_])m3$/i.test(model)) return { thinking: { type: effort === 'off' ? 'disabled' : 'adaptive' } };
  return {};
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

/** 一次普通对话（非 JSON 数组模式），按配置的协议分发；思考参数被拒时去掉重试一次。 */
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
  try {
    let extra = thinkingFor(model, effort);
    for (let attempt = 0; attempt < 2; attempt++) {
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
      const body = anthropic
        ? { model, max_tokens: 8192, system, messages: [{ role: 'user', content: user }], ...extra }
        : {
            model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            stream: false,
            max_completion_tokens: 8192,
            ...extra,
          };
      const res = await deps.fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
      if (res.status === 400 && Object.keys(extra).length) {
        unsupportedThinking.add(model);
        extra = {};
        continue;
      }
      if (!res.ok) throw mapStatus(res.status);
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: unknown } }>;
        content?: Array<{ type?: string; text?: string }>;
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
          unsupportedThinking.add(model);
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
      if (!text.trim()) throw new ChatError('format', '模型没有返回内容');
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
