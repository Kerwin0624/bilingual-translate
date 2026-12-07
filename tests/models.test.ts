import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capsFor, effortOptions, maxOutputTokens, thinkingParams } from '../src/shared/models.ts';

test('能力表：M4 / M3.1 / M3 / 未知模型', () => {
  assert.deepEqual(capsFor('MiniMax-M4'), {
    supportsThinking: true,
    efforts: [['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '很高'], ['max', '最高']],
    forcedThinking: true,
    maxOutputTokens: 32768,
    price: { input: 5, output: 20 },
  });
  assert.deepEqual(capsFor('MiniMax-M3.1-Flash').price, { input: 1, output: 4 });
  assert.equal(capsFor('MiniMax-M3.1-Flash').forcedThinking, true);
  assert.deepEqual(capsFor('MiniMax-M3').efforts, [['off', '关闭'], ['max', '自适应']]);
  assert.deepEqual(capsFor('MiniMax-M3').price, { input: 2.1, output: 8.4 });
  assert.equal(capsFor('deepseek-chat').supportsThinking, false);
  assert.equal(capsFor('deepseek-chat').price, undefined);
});

test('思考参数按协议分叉', () => {
  assert.deepEqual(thinkingParams('MiniMax-M4', 'high', 'openai'), { reasoning_effort: 'high' });
  assert.deepEqual(thinkingParams('MiniMax-M4', 'high', 'anthropic'), { output_config: { effort: 'high' } });
  assert.deepEqual(thinkingParams('MiniMax-M3.1-Flash', 'max', 'anthropic'), { output_config: { effort: 'max' } });
  assert.deepEqual(thinkingParams('MiniMax-M3.1-Flash', 'max', 'openai'), { reasoning_effort: 'max' });
  assert.deepEqual(thinkingParams('MiniMax-M3', 'off', 'anthropic'), { thinking: { type: 'disabled' } });
  assert.deepEqual(thinkingParams('MiniMax-M3', 'max', 'openai'), { thinking: { type: 'adaptive' } });
  assert.deepEqual(thinkingParams('deepseek-chat', 'max', 'openai'), {});
});

test('M4 / M3.1 任何档位都不产生 disabled', () => {
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max', 'off'] as const) {
    for (const protocol of ['openai', 'anthropic'] as const) {
      const params = thinkingParams('MiniMax-M4', effort, protocol);
      assert.equal(JSON.stringify(params).includes('disabled'), false);
      const params31 = thinkingParams('MiniMax-M3.1-Flash', effort, protocol);
      assert.equal(JSON.stringify(params31).includes('disabled'), false);
    }
  }
  // 「关闭」档映射为 low
  assert.deepEqual(thinkingParams('MiniMax-M4', 'off', 'openai'), { reasoning_effort: 'low' });
  assert.deepEqual(thinkingParams('MiniMax-M4', 'off', 'anthropic'), { output_config: { effort: 'low' } });
});

test('档位选项与输出上限', () => {
  assert.deepEqual(effortOptions('MiniMax-M4'), [['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '很高'], ['max', '最高']]);
  assert.deepEqual(effortOptions('MiniMax-M3'), [['off', '关闭'], ['max', '自适应']]);
  assert.deepEqual(effortOptions('gpt-5.5'), [['medium', '不适用（该模型不支持思考参数）']]);
  assert.equal(maxOutputTokens('MiniMax-M4'), 32768);
  assert.equal(maxOutputTokens('MiniMax-M3'), 8192);
  assert.equal(maxOutputTokens('gpt-5.5'), 8192);
});
