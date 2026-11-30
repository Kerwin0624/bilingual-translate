import { PRICES } from '../shared/constants.ts';

export interface UsageRecord {
  month: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
}

const KEY = 'usage';

function monthOf(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

let chain: Promise<void> = Promise.resolve();

function empty(month: string): UsageRecord {
  return { month, requests: 0, promptTokens: 0, completionTokens: 0 };
}

export function recordUsage(promptTokens: number, completionTokens: number, now: Date = new Date()): Promise<void> {
  // 并发批次同时返回时读-改-写会丢更新：串行化
  const run = chain.then(async () => {
    const month = monthOf(now);
    const cur = (await chrome.storage.local.get(KEY))[KEY] as UsageRecord | undefined;
    const base = cur && cur.month === month ? cur : empty(month);
    const next: UsageRecord = {
      month,
      requests: base.requests + 1,
      promptTokens: base.promptTokens + promptTokens,
      completionTokens: base.completionTokens + completionTokens,
    };
    await chrome.storage.local.set({ [KEY]: next });
  });
  chain = run.catch(() => {});
  return run;
}

export function estimateCost(model: string, promptTokens: number, completionTokens: number): number {
  const price = PRICES[model];
  if (!price) return 0;
  return (promptTokens / 1e6) * price.input + (completionTokens / 1e6) * price.output;
}

export async function getUsage(model: string, now: Date = new Date()): Promise<UsageRecord & { estimatedCost: number }> {
  const month = monthOf(now);
  const cur = (await chrome.storage.local.get(KEY))[KEY] as UsageRecord | undefined;
  const record = cur && cur.month === month ? cur : empty(month);
  return { ...record, estimatedCost: estimateCost(model, record.promptTokens, record.completionTokens) };
}
