import type { ApiProtocol, ReasoningEffort } from './types.ts';

export type EffortOption = [ReasoningEffort, string];

export interface ModelCaps {
  /** 是否发思考参数；false 时 thinkingParams 返回空对象 */
  supportsThinking: boolean;
  /** 界面可选档位与文案 */
  efforts: EffortOption[];
  /** 思考是否强制开启（true 时绝不能传 disabled） */
  forcedThinking: boolean;
  /** 追问 / 深读的输出上限（含思考 token） */
  maxOutputTokens: number;
  /** 元 / 百万 token；缺省表示未计价 */
  price?: { input: number; output: number };
}

const TIERS: EffortOption[] = [
  ['low', '低'],
  ['medium', '中'],
  ['high', '高'],
  ['xhigh', '很高'],
  ['max', '最高'],
];
const TOGGLE: EffortOption[] = [
  ['off', '关闭'],
  ['max', '自适应'],
];
const NONE: EffortOption[] = [['medium', '不适用（该模型不支持思考参数）']];

const UNKNOWN: ModelCaps = { supportsThinking: false, efforts: NONE, forcedThinking: false, maxOutputTokens: 8192 };

export function capsFor(model: string): ModelCaps {
  if (/(^|[-_.])m4([-_.]|$)/i.test(model)) {
    return { supportsThinking: true, efforts: TIERS, forcedThinking: true, maxOutputTokens: 32768, price: { input: 5, output: 20 } };
  }
  if (/m3\.1/i.test(model)) {
    return { supportsThinking: true, efforts: TIERS, forcedThinking: true, maxOutputTokens: 32768, price: { input: 1, output: 4 } };
  }
  if (/(^|[-_])m3$/i.test(model)) {
    return { supportsThinking: true, efforts: TOGGLE, forcedThinking: false, maxOutputTokens: 8192, price: { input: 2.1, output: 8.4 } };
  }
  return UNKNOWN;
}

export function effortOptions(model: string): EffortOption[] {
  return capsFor(model).efforts;
}

export function maxOutputTokens(model: string): number {
  return capsFor(model).maxOutputTokens;
}

/** 按模型能力与协议构造思考参数；未知模型返回空对象。 */
export function thinkingParams(model: string, effort: ReasoningEffort, protocol: ApiProtocol): Record<string, unknown> {
  const caps = capsFor(model);
  if (!caps.supportsThinking) return {};
  if (caps.forcedThinking) {
    const tier = effort === 'off' ? 'low' : effort;
    return protocol === 'anthropic' ? { output_config: { effort: tier } } : { reasoning_effort: tier };
  }
  return { thinking: { type: effort === 'off' ? 'disabled' : 'adaptive' } };
}
