import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasLetter, looksChinese } from '../src/shared/lang.ts';

test('looksChinese：中文句子为 true', () => {
  assert.equal(looksChinese('今天天气很好'), true);
});

test('looksChinese：英文为 false', () => {
  assert.equal(looksChinese('Hello world'), false);
});

test('looksChinese：含假名不算中文', () => {
  assert.equal(looksChinese('今日はいい天気ですね'), false);
});

test('looksChinese：中英混排以中文为主时为 true', () => {
  assert.equal(looksChinese('NVIDIA 宣布扩大国家安全与出口管制合规项目'), true);
});

test('hasLetter：纯数字、符号为 false，文字为 true', () => {
  assert.equal(hasLetter('2026'), false);
  assert.equal(hasLetter('→ · —'), false);
  assert.equal(hasLetter('abc'), true);
  assert.equal(hasLetter('中文'), true);
});
