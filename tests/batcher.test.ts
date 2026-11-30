import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBatches } from '../src/content/batcher.ts';

const item = (id: string, len: number) => ({ id, text: 'x'.repeat(len) });

test('短条目：首批 3 条，其余每批 20 条', () => {
  const items = Array.from({ length: 25 }, (_, i) => item(String(i), 10));
  const batches = planBatches(items);
  assert.deepEqual(batches.map((b) => b.length), [3, 20, 2]);
});

test('首批受 300 字符限制', () => {
  const items = Array.from({ length: 4 }, (_, i) => item(String(i), 200));
  const batches = planBatches(items);
  assert.deepEqual(batches.map((b) => b.length), [1, 3]);
});

test('后续批受 2000 字符限制', () => {
  const items = Array.from({ length: 6 }, (_, i) => item(String(i), 900));
  const batches = planBatches(items);
  assert.deepEqual(batches.map((b) => b.length), [1, 2, 2, 1]);
});

test('单条超长独占一批', () => {
  const batches = planBatches([item('a', 2500), item('b', 10)]);
  assert.deepEqual(batches.map((b) => b.map((i) => i.id)), [['a'], ['b']]);
});

test('顺序不变且不丢条目', () => {
  const items = Array.from({ length: 57 }, (_, i) => item(String(i), 30));
  const flat = planBatches(items).flat();
  assert.deepEqual(flat.map((i) => i.id), items.map((i) => i.id));
});

test('空输入返回空数组', () => {
  assert.deepEqual(planBatches([]), []);
});
