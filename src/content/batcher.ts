import { LIMITS } from '../shared/constants.ts';

export function planBatches<T extends { text: string }>(items: T[]): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let chars = 0;
  let maxItems: number = LIMITS.firstBatchItems;
  let maxChars: number = LIMITS.firstBatchChars;
  const flush = () => {
    if (!cur.length) return;
    out.push(cur);
    cur = [];
    chars = 0;
    maxItems = LIMITS.batchItems;
    maxChars = LIMITS.batchChars;
  };
  for (const item of items) {
    if (cur.length && (cur.length >= maxItems || chars + item.text.length > maxChars)) flush();
    cur.push(item);
    chars += item.text.length;
  }
  flush();
  return out;
}
