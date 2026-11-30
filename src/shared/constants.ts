import type { Settings } from './types.ts';

export const TARGET_LANG = 'zh-CN';

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  baseUrl: 'https://api.minimaxi.com/v1',
  model: 'MiniMax-M3.1-Flash',
  reasoningEffort: 'medium',
  displayMode: 'bilingual',
  alwaysTranslateHosts: [],
  disabledHosts: [],
  widgetPosition: 'bottom-right',
  concurrency: 8,
  hasApiKey: false,
};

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
