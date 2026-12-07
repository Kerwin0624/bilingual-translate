import { LIMITS, SYSTEM_PROMPT, TARGET_LANG } from '../shared/constants.ts';
import { sha256Hex } from '../shared/hash.ts';
import { thinkingParams } from '../shared/models.ts';
import type {
  ApiProfile,
  FailedItem,
  ReasoningEffort,
  Settings,
  TranslateErrorCode,
  TranslateItem,
  TranslateResponse,
  TranslateResult,
} from '../shared/types.ts';
import { planBatches } from '../content/batcher.ts';
import { TranslationCache } from './cache.ts';
import { TaskQueue } from './queue.ts';
import { activeProfile } from './settings.ts';
import { recordUsage as defaultRecordUsage } from './usage.ts';

export class FatalError extends Error {
  code: TranslateErrorCode;

  constructor(code: TranslateErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export class RetryableError extends Error {
  code: TranslateErrorCode;

  constructor(code: TranslateErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export class SplitError extends Error {
  code: TranslateErrorCode;

  constructor(code: TranslateErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** 思考占满输出上限：翻译链路已翻倍重试过，交给拆批处理。 */
export class TruncatedError extends SplitError {
  constructor(message: string) {
    super('format', message);
  }
}

export interface TranslatorDeps {
  fetch: typeof fetch;
  getSettings: () => Promise<Settings>;
  cache: TranslationCache;
  queue: TaskQueue;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  recordUsage?: (promptTokens: number, completionTokens: number, model: string) => Promise<void>;
}

const TRANSLATE_MAX_TOKENS = 32768;
const HARD_OUTPUT_CAP = 262144;
const unsupportedThinking = new Set<string>();

export function resetTranslatorState(): void {
  unsupportedThinking.clear();
}

/** 翻译用「功能与模型」里「翻译」那一行的模型与档位；为空时回退到当前配置的模型。 */
export function resolveTranslate(settings: Settings): { profile: ApiProfile; model: string; effort: ReasoningEffort } {
  const profile = activeProfile(settings);
  const feature = settings.features.translate;
  return {
    profile,
    model: feature.model || profile.model,
    effort: feature.reasoningEffort || profile.reasoningEffort,
  };
}

export function buildRequestBody(texts: string[], model: string, thinking: Record<string, unknown>): Record<string, unknown> {
  return {
    model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify(texts) },
    ],
    stream: false,
    max_completion_tokens: TRANSLATE_MAX_TOKENS,
    ...thinking,
  };
}

export function parseTranslations(content: unknown): string[] | null {
  if (typeof content !== 'string') return null;
  let text = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item === 'string') out.push(item);
    else if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
      out.push((item as { text: string }).text);
    } else return null;
  }
  return out;
}

export function mapBaseResp(code: number, msg: string | undefined, hadThinking: boolean): Error {
  const detail = msg || `错误码 ${code}`;
  switch (code) {
    case 1002:
    case 2045:
    case 2062:
      return new RetryableError('rate-limit', '请求过于频繁，请稍后重试');
    case 1004:
    case 2049:
      return new FatalError('auth', 'API Key 无效');
    case 1008:
    case 2053:
    case 2067:
      return new FatalError('balance', '账户余额不足');
    case 2022:
    case 2061:
    case 2068:
    case 2069:
      return new FatalError('model', '模型不可用，请在设置里更换模型');
    case 1026:
    case 1027:
      return new SplitError('sensitive', '内容无法翻译');
    case 2013:
      return hadThinking ? new SplitError('format', detail) : new FatalError('unknown', `参数错误：${detail}`);
    case 1000:
    case 1001:
    case 1024:
    case 1033:
    case 2064:
    case 2066:
      return new RetryableError('network', '服务暂时不可用，请稍后重试');
    default:
      return new RetryableError('network', detail);
  }
}

async function postJson(url: string, init: RequestInit, deps: TranslatorDeps): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIMITS.requestTimeoutMs);
  try {
    return await deps.fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface ChatResponse {
  base_resp?: { status_code?: number; status_msg?: string };
  choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

async function callOpenAI(
  texts: string[],
  profile: ApiProfile,
  model: string,
  effort: ReasoningEffort,
  deps: TranslatorDeps,
  allowThinking: boolean,
  record: boolean,
  cap: number,
): Promise<string[]> {
  const guard = `openai:${model}`;
  const thinking = allowThinking && !unsupportedThinking.has(guard) ? thinkingParams(model, effort, 'openai') : {};
  const hadThinking = Object.keys(thinking).length > 0;
  const res = await postJson(
    `${profile.baseUrl.replace(/\/+$/, '')}/chat/completions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${profile.apiKey}` },
      body: JSON.stringify({ ...buildRequestBody(texts, model, thinking), max_completion_tokens: cap }),
    },
    deps,
  );
  if (res.status === 401 || res.status === 403) throw new FatalError('auth', 'API Key 无效');
  if (res.status === 429) throw new RetryableError('rate-limit', '请求过于频繁，请稍后重试');
  if (!res.ok) throw new RetryableError('network', `服务暂时不可用（HTTP ${res.status}）`);

  const json = (await res.json()) as ChatResponse;
  const code = json.base_resp?.status_code ?? 0;
  if (code !== 0) {
    if (code === 2013 && hadThinking) {
      unsupportedThinking.add(guard);
      return callOpenAI(texts, profile, model, effort, deps, false, record, cap);
    }
    throw mapBaseResp(code, json.base_resp?.status_msg, hadThinking);
  }
  const parsed = parseTranslations(json.choices?.[0]?.message?.content);
  if (!parsed || parsed.length !== texts.length) {
    if (json.choices?.[0]?.finish_reason === 'length') throw new TruncatedError('思考占满输出上限，请调低思考强度');
    throw new SplitError('format', '模型返回格式不正确');
  }
  if (record) {
    const record_ = deps.recordUsage ?? defaultRecordUsage;
    await record_(json.usage?.prompt_tokens ?? 0, json.usage?.completion_tokens ?? 0, model);
  }
  return parsed;
}

interface AnthropicResponse {
  content?: Array<{ type?: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
  error?: { type?: string; message?: string };
  stop_reason?: string;
}

function mapAnthropicError(type: string | undefined, message: string | undefined): Error {
  switch (type) {
    case 'authentication_error':
    case 'permission_error':
      return new FatalError('auth', 'API Key 无效或无权限');
    case 'rate_limit_error':
      return new RetryableError('rate-limit', '请求过于频繁，请稍后重试');
    case 'overloaded_error':
      return new RetryableError('network', '服务繁忙，请稍后重试');
    case 'invalid_request_error':
      return new SplitError('format', message ?? '请求参数错误');
    default:
      return new RetryableError('network', message ?? '服务暂时不可用，请稍后重试');
  }
}

function anthropicUrl(baseUrl: string, path: string): string {
  const root = baseUrl.replace(/\/+$/, '');
  return root.endsWith('/v1') ? `${root}${path}` : `${root}/v1${path}`;
}

async function callAnthropic(
  texts: string[],
  profile: ApiProfile,
  model: string,
  effort: ReasoningEffort,
  deps: TranslatorDeps,
  record: boolean,
  cap: number,
): Promise<string[]> {
  const guard = `anthropic:${model}`;
  const thinking = unsupportedThinking.has(guard) ? {} : thinkingParams(model, effort, 'anthropic');
  const res = await postJson(
    anthropicUrl(profile.baseUrl, '/messages'),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': profile.apiKey,
        'anthropic-version': '2023-06-01',
        // 浏览器 / 扩展环境直连 Anthropic 协议端点必须带这个头
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model,
        max_tokens: cap,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: JSON.stringify(texts) }],
        ...thinking,
      }),
    },
    deps,
  );
  if (res.status === 401 || res.status === 403) throw new FatalError('auth', 'API Key 无效或无权限');
  if (res.status === 429) throw new RetryableError('rate-limit', '请求过于频繁，请稍后重试');
  if (res.status === 400 && Object.keys(thinking).length) {
    unsupportedThinking.add(guard);
    return callAnthropic(texts, profile, model, effort, deps, record, cap);
  }
  if (res.status === 400) throw new SplitError('format', '请求参数错误');
  if (res.status === 529) throw new RetryableError('network', '服务繁忙，请稍后重试');
  if (!res.ok) throw new RetryableError('network', `服务暂时不可用（HTTP ${res.status}）`);

  const json = (await res.json()) as AnthropicResponse;
  if (json.error) throw mapAnthropicError(json.error.type, json.error.message);
  const text = (json.content ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('');
  const parsed = parseTranslations(text);
  if (!parsed || parsed.length !== texts.length) {
    if (json.stop_reason === 'max_tokens') throw new TruncatedError('思考占满输出上限，请调低思考强度');
    throw new SplitError('format', '模型返回格式不正确');
  }
  if (record) {
    const record_ = deps.recordUsage ?? defaultRecordUsage;
    await record_(json.usage?.input_tokens ?? 0, json.usage?.output_tokens ?? 0, model);
  }
  return parsed;
}

async function callModel(texts: string[], settings: Settings, deps: TranslatorDeps, allowThinking = true, record = true): Promise<string[]> {
  const { profile, model, effort } = resolveTranslate(settings);
  if (!profile.apiKey.trim()) throw new FatalError('no-key', '未设置 API Key');
  let cap = TRANSLATE_MAX_TOKENS;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return profile.protocol === 'anthropic'
        ? await callAnthropic(texts, profile, model, effort, deps, record, cap)
        : await callOpenAI(texts, profile, model, effort, deps, allowThinking, record, cap);
    } catch (e) {
      if (e instanceof TruncatedError && attempt === 0 && cap < HARD_OUTPUT_CAP) {
        cap = Math.min(cap * 2, HARD_OUTPUT_CAP);
        continue;
      }
      throw e;
    }
  }
  throw new TruncatedError('思考占满输出上限，请调低思考强度');
}

async function attemptWithRetries(items: TranslateItem[], settings: Settings, deps: TranslatorDeps): Promise<TranslateResult[]> {
  let attempt = 0;
  for (;;) {
    try {
      const texts = await callModel(items.map((i) => i.text), settings, deps);
      return items.map((item, i) => ({ id: item.id, text: texts[i]! }));
    } catch (e) {
      if (e instanceof FatalError) throw e;
      if (e instanceof SplitError) {
        // 截断已经翻倍重试过，再原样重试没有意义，直接交给拆批
        if (e instanceof TruncatedError) throw e;
        if (e.code === 'format' && attempt < 1) {
          attempt++;
          continue;
        }
        throw e;
      }
      if (e instanceof RetryableError && attempt < LIMITS.maxRetries) {
        if (e.code === 'rate-limit') deps.queue.onRateLimit();
        await deps.sleep(LIMITS.backoffMs[attempt]!);
        attempt++;
        continue;
      }
      throw e;
    }
  }
}

interface BatchOutcome {
  results: TranslateResult[];
  failed: FailedItem[];
}

function describeError(e: unknown): { code: TranslateErrorCode; message: string } {
  const known = e instanceof RetryableError || e instanceof SplitError;
  const code: TranslateErrorCode = known ? e.code : 'unknown';
  const message = known ? e.message : '翻译失败';
  if (!known) console.warn('[bilingual-translate] 未预期错误', e);
  return { code, message };
}

async function translateBatch(items: TranslateItem[], settings: Settings, deps: TranslatorDeps): Promise<BatchOutcome> {
  try {
    return { results: await attemptWithRetries(items, settings, deps), failed: [] };
  } catch (e) {
    if (e instanceof FatalError) throw e;
    if (e instanceof SplitError && items.length > 1) {
      const mid = Math.ceil(items.length / 2);
      const [left, right] = await Promise.all([
        translateBatch(items.slice(0, mid), settings, deps),
        translateBatch(items.slice(mid), settings, deps),
      ]);
      return { results: [...left.results, ...right.results], failed: [...left.failed, ...right.failed] };
    }
    // 叶子失败只标这一条，不连坐同批其它条目
    const error = describeError(e);
    return { results: [], failed: items.map((item) => ({ id: item.id, error })) };
  }
}

interface Miss {
  item: TranslateItem;
  hash: string;
  text: string;
}

export async function translateItems(items: TranslateItem[], deps: TranslatorDeps): Promise<TranslateResponse> {
  const settings = await deps.getSettings();
  const { profile, model, effort } = resolveTranslate(settings);
  if (!profile.apiKey.trim()) return { ok: false, error: { code: 'no-key', message: '未设置 API Key' } };
  if (!items.length) return { ok: true, results: [], failed: [] };

  const hashes = await Promise.all(
    items.map((it) => sha256Hex(`${profile.protocol}\u0000${model}\u0000${effort}\u0000${TARGET_LANG}\u0000${it.text}`)),
  );
  const cached = await deps.cache.getMany(hashes);
  const results: TranslateResult[] = [];
  const misses: Miss[] = [];
  items.forEach((item, i) => {
    const hit = cached.get(hashes[i]!);
    if (hit !== undefined) results.push({ id: item.id, text: hit });
    else misses.push({ item, hash: hashes[i]!, text: item.text });
  });
  if (!misses.length) return { ok: true, results, failed: [] };

  const batches = planBatches(misses, false);
  const failed: FailedItem[] = [];
  const fresh = new Map<string, string>();
  const fatals: Array<{ code: TranslateErrorCode; message: string }> = [];

  const jobs = batches.map((batch) =>
    deps.queue.run(async () => {
      if (fatals.length) return;
      const hashById = new Map(batch.map((m) => [m.item.id, m.hash]));
      try {
        const out = await translateBatch(batch.map((m) => m.item), settings, deps);
        for (const r of out.results) {
          results.push(r);
          const hash = hashById.get(r.id);
          if (hash) fresh.set(hash, r.text);
        }
        for (const f of out.failed) failed.push(f);
      } catch (e) {
        if (e instanceof FatalError) {
          fatals.push({ code: e.code, message: e.message });
          return;
        }
        const error = describeError(e);
        for (const m of batch) failed.push({ id: m.item.id, error });
      }
    }),
  );
  await Promise.all(jobs);
  if (fatals.length) return { ok: false, error: fatals[0]! };
  if (fresh.size) {
    // 缓存写失败（配额满等）不应把已经拿到的译文变成整页失败
    try {
      await deps.cache.setMany(fresh);
    } catch (e) {
      console.warn('[bilingual-translate] 缓存写入失败', e);
    }
  }
  return { ok: true, results, failed };
}

export async function testConnection(deps: TranslatorDeps): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const settings = await deps.getSettings();
  const { profile, model } = resolveTranslate(settings);
  const now = deps.now ?? Date.now;
  const t0 = now();
  if (!profile.apiKey.trim()) return { ok: false, message: '未设置 API Key', latencyMs: 0 };
  try {
    await callModel(['Hello'], settings, deps, true, false);
    return { ok: true, message: `连接成功（${model}）`, latencyMs: now() - t0 };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : '连接失败', latencyMs: now() - t0 };
  }
}
