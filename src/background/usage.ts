import { capsFor } from '../shared/models.ts';

export interface ModelUsage {
  requests: number;
  promptTokens: number;
  completionTokens: number;
}

export interface UsageRecord {
  month: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  byModel: Record<string, ModelUsage>;
}

export interface UsageSummary extends UsageRecord {
  estimatedCost: number;
  unpricedModels: string[];
  /** false = 旧记录没有分桶，无法按模型计价 */
  priced: boolean;
}

const KEY = 'usage';

function monthOf(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

let chain: Promise<void> = Promise.resolve();

function empty(month: string): UsageRecord {
  return { month, requests: 0, promptTokens: 0, completionTokens: 0, byModel: {} };
}

function normalize(raw: Partial<UsageRecord> | undefined, month: string): UsageRecord {
  if (!raw || raw.month !== month) return empty(month);
  const byModel: Record<string, ModelUsage> = {};
  for (const [model, u] of Object.entries(raw.byModel ?? {})) {
    byModel[model] = { requests: u?.requests ?? 0, promptTokens: u?.promptTokens ?? 0, completionTokens: u?.completionTokens ?? 0 };
  }
  return {
    month,
    requests: raw.requests ?? 0,
    promptTokens: raw.promptTokens ?? 0,
    completionTokens: raw.completionTokens ?? 0,
    byModel,
  };
}

export function recordUsage(promptTokens: number, completionTokens: number, model = '', now: Date = new Date()): Promise<void> {
  // 并发批次同时返回时读-改-写会丢更新：串行化
  const run = chain.then(async () => {
    const month = monthOf(now);
    const raw = (await chrome.storage.local.get(KEY))[KEY] as Partial<UsageRecord> | undefined;
    const base = normalize(raw, month);
    const prev = base.byModel[model] ?? { requests: 0, promptTokens: 0, completionTokens: 0 };
    const next: UsageRecord = {
      month,
      requests: base.requests + 1,
      promptTokens: base.promptTokens + promptTokens,
      completionTokens: base.completionTokens + completionTokens,
      byModel: {
        ...base.byModel,
        [model]: {
          requests: prev.requests + 1,
          promptTokens: prev.promptTokens + promptTokens,
          completionTokens: prev.completionTokens + completionTokens,
        },
      },
    };
    await chrome.storage.local.set({ [KEY]: next });
  });
  chain = run.catch(() => {});
  return run;
}

export function estimateCost(model: string, promptTokens: number, completionTokens: number): number {
  const price = capsFor(model).price;
  if (!price) return 0;
  return (promptTokens / 1e6) * price.input + (completionTokens / 1e6) * price.output;
}

export async function getUsage(now: Date = new Date()): Promise<UsageSummary> {
  const month = monthOf(now);
  const raw = (await chrome.storage.local.get(KEY))[KEY] as Partial<UsageRecord> | undefined;
  const record = normalize(raw, month);
  // 只有「本月已有记录但没有分桶」才算旧记录；没有记录或已跨月时按零用量计价
  const legacy = raw !== undefined && raw.month === month && raw.byModel === undefined;
  const priced = !legacy;
  let estimatedCost = 0;
  const unpricedModels: string[] = [];
  for (const [model, u] of Object.entries(record.byModel)) {
    if (u.requests <= 0) continue;
    if (capsFor(model).price) estimatedCost += estimateCost(model, u.promptTokens, u.completionTokens);
    else unpricedModels.push(model);
  }
  return { ...record, estimatedCost, unpricedModels, priced };
}
