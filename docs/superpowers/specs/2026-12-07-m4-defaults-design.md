# 默认模型改为 M4 并升级旧默认配置 · 设计文档（spec）

- 日期：2026-12-07
- 状态：Kerwin 已批准，照此实现
- 项目目录：`/Users/minimax/.mavis/workspace/bilingual-translate/`
- 分支：`feat/m4-support`

## 1. 背景与需求

Kerwin 要求默认模型改成：翻译 `MiniMax-M4` / 低、追问 `MiniMax-M4` / 高、深读 `MiniMax-M4` / 高。

现状：默认值在 `src/shared/constants.ts`（三项都是 `MiniMax-M3.1-Flash`，档位中 / 中 / 最高），而 `src/background/settings.ts` 的迁移逻辑是「已保存的设置优先」——只改代码默认值不会影响已安装的扩展。

## 2. 已确认的决策

| 决策 | 结论 |
| --- | --- |
| 代码默认值 | 三项功能与 `DEFAULT_MODEL` 都改成 `MiniMax-M4`；档位 翻译 low、追问 high、深读 high |
| 联网开关 | 保持原默认（翻译关、追问与深读开）；升级时保留用户保存的 `web` 值 |
| 现有安装 | 保存的模型与档位都等于旧默认时换成新默认；手动改过的原样保留 |
| 可重复执行 | 升级后的值不再等于旧默认，不会二次触发 |
| 落盘时机 | 升级在读取设置时生效；老用户下次保存设置时才把新值写进存储 |

## 3. 设计

### 3.1 `src/shared/constants.ts`

```ts
export const DEFAULT_MODEL = 'MiniMax-M4';

export const DEFAULT_FEATURES: Record<FeatureKey, FeatureModel> = {
  translate: { model: DEFAULT_MODEL, reasoningEffort: 'low', web: false },
  ask: { model: DEFAULT_MODEL, reasoningEffort: 'high', web: true },
  deep: { model: DEFAULT_MODEL, reasoningEffort: 'high', web: true },
};
```

`defaultProfile()` 的 `reasoningEffort: 'medium'` 是遗留字段（功能行才是真正生效的），保持不变。

### 3.2 `src/background/settings.ts`

新增旧默认表与升级函数，在 `migrate()` 里 `merged.features = { ...DEFAULT_FEATURES, ...merged.features };` 之后调用：

```ts
const OLD_DEFAULT_MODEL = 'MiniMax-M3.1-Flash';
const OLD_DEFAULTS: Record<FeatureKey, { model: string; reasoningEffort: ReasoningEffort }> = {
  translate: { model: OLD_DEFAULT_MODEL, reasoningEffort: 'medium' },
  ask: { model: OLD_DEFAULT_MODEL, reasoningEffort: 'medium' },
  deep: { model: OLD_DEFAULT_MODEL, reasoningEffort: 'max' },
};

/** 保存值仍等于旧默认的项换成新默认；手动改过的原样保留，联网开关沿用保存值。 */
function upgradeDefaults(features: Record<FeatureKey, FeatureModel>): Record<FeatureKey, FeatureModel> {
  const out = { ...features };
  for (const key of ['translate', 'ask', 'deep'] as const) {
    const f = features[key];
    const old = OLD_DEFAULTS[key];
    if (f.model === old.model && f.reasoningEffort === old.reasoningEffort) {
      out[key] = { ...DEFAULT_FEATURES[key], web: f.web };
    }
  }
  return out;
}
```

单 Key 时代的存量用户（没有 `features` 字段）：`migrate()` 会从 `profile.model` 与 `profile.reasoningEffort` 生成三项；生成结果若等于旧默认，同样走 `upgradeDefaults` 升级。

### 3.3 测试

- 更新 `tests/settings.test.ts` 里断言默认模型的用例。
- 更新 `tests/stream.test.ts` 里断言回答模型的用例。
- 新增三个迁移用例：等于旧默认 → 升级为新默认；手动改过 → 不动；升级时 `web` 保留。
- 全量：`npm run typecheck`、`npm test`、`npx playwright test`。

### 3.4 交付

重建 `dist/`、同步 Safari 产物，打包 `bilingual-translate-0.9.5-m4-default-demo.zip`。

## 4. 验收标准

1. 新装（或清空设置）时三项功能默认是 M4 / 低、M4 / 高、M4 / 高。
2. 保存值等于旧默认的现有配置，读取后变成新默认；联网开关不变。
3. 手动改过的配置不受影响。
4. 单测、类型检查、端到端全绿。

## 5. 风险

- 手动把某项选成「旧默认」的人与没改过的人无法区分，同样会被换掉（Kerwin 已确认接受这个口径）。
