import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskQueue } from '../src/background/queue.ts';

test('并发不超过上限', async () => {
  const queue = new TaskQueue(2);
  let active = 0;
  let max = 0;
  const task = () =>
    queue.run(async () => {
      active++;
      max = Math.max(max, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
    });
  await Promise.all([task(), task(), task(), task()]);
  assert.equal(max, 2);
});

test('setConcurrency 立即生效', async () => {
  const queue = new TaskQueue(1);
  let active = 0;
  let max = 0;
  const task = () =>
    queue.run(async () => {
      active++;
      max = Math.max(max, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
    });
  const first = task();
  queue.setConcurrency(3);
  await Promise.all([first, task(), task()]);
  assert.equal(max, 3);
});

test('onRateLimit 临时减半，冷却后恢复', async () => {
  const queue = new TaskQueue(4, 100);
  queue.onRateLimit();
  let active = 0;
  let max = 0;
  const task = () =>
    queue.run(async () => {
      active++;
      max = Math.max(max, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
    });
  await Promise.all([task(), task(), task(), task()]);
  assert.equal(max, 2);
  await new Promise((resolve) => setTimeout(resolve, 140));
  max = 0;
  await Promise.all([task(), task(), task(), task()]);
  assert.equal(max, 4);
});

test('任务抛错不阻塞队列', async () => {
  const queue = new TaskQueue(1);
  await assert.rejects(queue.run(async () => { throw new Error('boom'); }));
  assert.equal(await queue.run(async () => 42), 42);
});
