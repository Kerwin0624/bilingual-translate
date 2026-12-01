import type { ApiProfile, ApiProtocol, Settings } from './types.ts';

export const TARGET_LANG = 'zh-CN';
export const DEFAULT_BASE_URL = 'https://api.minimaxi.com/v1';
export const DEFAULT_MODEL = 'MiniMax-M3.1-Flash';

export function defaultProfile(): ApiProfile {
  return {
    id: 'p1',
    label: 'MiniMax',
    protocol: 'openai',
    baseUrl: DEFAULT_BASE_URL,
    apiKey: '',
    model: DEFAULT_MODEL,
    reasoningEffort: 'medium',
  };
}

export const DEFAULT_SETTINGS: Settings = {
  profiles: [defaultProfile()],
  activeProfileId: 'p1',
  displayMode: 'bilingual',
  alwaysTranslateHosts: [],
  disabledHosts: [],
  widgetPosition: 'bottom-right',
  concurrency: 8,
  hasApiKey: false,
  activeProfile: null,
};

export interface ProviderPreset {
  label: string;
  protocol: ApiProtocol;
  baseUrl: string;
  models: string[];
}

// 预设只填协议与基址；模型建议以「拉取列表」拿到的为准
export const PROVIDER_PRESETS: ProviderPreset[] = [
  { label: 'MiniMax（国内）', protocol: 'openai', baseUrl: 'https://api.minimaxi.com/v1', models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'] },
  { label: 'MiniMax（国际）', protocol: 'openai', baseUrl: 'https://api.minimax.io/v1', models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'] },
  { label: 'MiniMax（Anthropic 协议）', protocol: 'anthropic', baseUrl: 'https://api.minimaxi.com/anthropic', models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'] },
  { label: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { label: 'Moonshot（Kimi）', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', models: [] },
  { label: '智谱 GLM', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: [] },
  { label: '通义千问（DashScope）', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: [] },
  { label: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', models: [] },
  { label: 'Anthropic（Claude）', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', models: [] },
  { label: '自定义', protocol: 'openai', baseUrl: '', models: [] },
];

export const LIMITS = {
  firstBatchItems: 3,
  firstBatchChars: 300,
  batchItems: 20,
  batchChars: 2000,
  maxUnitsPerPage: 2000,
  maxSegmentChars: 1000,
  cacheMaxEntries: 5000,
  requestTimeoutMs: 180_000,
  concurrency: 8,
  concurrencyMax: 16,
  rateLimitCooldownMs: 20_000,
  maxRetries: 3,
  backoffMs: [1000, 2000, 4000],
} as const;

export const SYSTEM_PROMPT = `你是专业的中文译者。用户会给你一个 JSON 数组，数组每个元素是一段待翻译的文本。
请把每个元素翻译成简体中文（zh-CN）。
规则：
1. 只输出一个 JSON 数组，不要输出任何解释、前后缀或 Markdown 代码块。
2. 输出数组的元素数量和顺序必须与输入完全一致。
3. 保留公司名、产品名、型号、缩写的原文（如 NVIDIA、GPU、SLA）；首次出现时可写成「原文（中文）」，其后用原文。
4. 数字、日期、金额按中文习惯书写（如 2026 年 11 月 30 日）。
5. 原文已是中文的元素原样返回。`;

export const PRICES: Record<string, { input: number; output: number }> = {
  'MiniMax-M3.1-Flash': { input: 1.0, output: 4.0 },
  'MiniMax-M3': { input: 2.1, output: 8.4 },
};
