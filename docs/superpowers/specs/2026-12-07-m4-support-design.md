# M4 / M3 支持与模型配置修正 · 设计文档（spec）

- 日期：2026-12-07
- 状态：Kerwin 已在对话中批准方案 A，直接进入实施计划
- 项目目录：`/Users/minimax/.mavis/workspace/bilingual-translate/`
- 分支：`feat/m4-support`

## 1. 背景与问题

Kerwin 在设置页找不到 M4 / M3。排查结论：

1. 模型输入框是 `<input list>` + `<datalist>`，Chrome 按输入框当前值过滤候选项；三个框都填着 `MiniMax-M3.1-Flash`，弹层只剩这一条。
2. `PROVIDER_PRESETS` 里 MiniMax 三个预设的模型建议硬编码为 `['MiniMax-M3.1-Flash', 'MiniMax-M3']`，没有 M4。
3. 同步链路本身是通的（国内 / 海外 × OpenAI / Anthropic 四条 `/models` 都返回鉴权错误而非 404），但同步到的 10 个模型具体内容未知——拉列表必须带 API Key。

即使选到 M4 也跑不对：

- `effortOptions()`（`src/options/options.ts`）只认 M3.1 / M3，M4 会显示「不适用（该模型不支持思考参数）」。
- `thinkingParams()`（`src/background/translator.ts`）与 `thinkingFor()`（`src/background/chat.ts`）对 M4 返回空对象，不发任何思考参数；M4 省略时默认按 max 档跑，界面选的档位无效。
- M4 / M3.1-Flash 强制思考，传 `thinking.type="disabled"` 返回 400（错误码 2013）。
- 两种协议的参数名不同：OpenAI 兼容用 `reasoning_effort`，Anthropic 用 `output_config.effort`。`chat.ts` 两种协议都发 `reasoning_effort`；`translator.ts` 的 Anthropic 分支一个思考参数都不发。默认配置就是 Anthropic 协议，等于三处思考强度设置当前都没生效。
- `chat.ts` 把 `max_tokens` / `max_completion_tokens` 设为 8192，思考 token 计入上限，可能出现无文本输出。
- `PRICES` 没有 M4，选 M4 时估算费用为 0；用量按 `profile.model` 单一价目估算，跨模型混用会算错。

另有一个已确认的 bug：设置页「翻译」行的模型与强度不生效——翻译链路读 `profile.model` / `profile.reasoningEffort`，而设置页只写 `features.translate`，`profile.model` 从未被更新。

## 2. 官方事实（已核实）

| 模型 | 上下文 | 思考 | 思考档位 | 价目（输入 / 输出，元每百万 token） |
| --- | --- | --- | --- | --- |
| MiniMax-M4 | 1M | 强制开启，`disabled` → 400 | low / medium / high / xhigh / max，省略默认 max | 5.00 / 20.00 |
| MiniMax-M3.1-Flash | 1M | 强制开启，`disabled` → 400 | 同上，省略默认 max | 1.00 / 4.00 |
| MiniMax-M3 | 1M | 默认关闭，可 `adaptive` 开启 | 不支持调档，effort 被忽略 | 2.10 / 8.40（≤512k 输入） |

- OpenAI 兼容：思考深度用 `reasoning_effort`；M4 的 `max_completion_tokens` 推荐 131072、上限 262144。
- Anthropic 兼容：思考深度用 `output_config.effort`；`max_tokens` 计入思考 token，设太小会 `stop_reason=max_tokens` 且无文本输出。
- API Key 是账号级的，一个 Key 可调三个模型，不是每个模型一个 Key。

来源：`platform.minimaxi.com/docs/faq/models`、`/docs/pricing/overview`、`/docs/api-reference/text-chat-openai`、`/docs/api-reference/text-anthropic-api`。

## 3. 已确认的决策

| 决策 | 结论 |
| --- | --- |
| 范围 | 全套：能选 + 参数正确 + 修翻译不生效 + 截断保护 + 用量按模型计价 |
| 方案 | A：模型能力表 + 原生 `<select>` 选择器 |
| 默认模型 | 不改，仍为 `MiniMax-M3.1-Flash` |
| 现有基址 | 不自动改；新增 `api.minimax.cn` 预设，保留 `api.minimaxi.com` 预设 |
| 未知厂商模型 | 行为不变：不发思考参数 |
| 参数被拒 | 保留现有 400 / 2013 回退（去掉思考参数重试一次） |

## 4. 设计

### 4.1 模型能力表（新增 `src/shared/models.ts`）

按模型 ID 匹配出能力，规则集中在一处：

| 匹配 | 思考档位 | 强制思考 | 输出上限（追问 / 深读） | 价目 |
| --- | --- | --- | --- | --- |
| `/(^|[-_.])m4([-_.]|$)/i` | 低 / 中 / 高 / 很高 / 最高 | 是 | 32768 | 5 / 20 |
| `/m3\.1/i` | 低 / 中 / 高 / 很高 / 最高 | 是 | 32768 | 1 / 4 |
| `/(^|[-_])m3$/i` | 关闭 / 自适应 | 否 | 8192 | 2.1 / 8.4 |
| 其它 | 不适用（不发参数） | 否 | 8192 | 无，标「未计价」 |

导出：`capsFor(model)`、`effortOptions(model)`、`thinkingParams(model, effort, protocol)`、`maxOutputTokens(model)`。M3.1 与 M3 的匹配规则沿用现状，避免改变已有行为。

### 4.2 请求参数按协议构造

- OpenAI 兼容：M4 / M3.1 → `{ reasoning_effort: 档位 }`；M3 → `{ thinking: { type } }`。
- Anthropic：M4 / M3.1 → `{ output_config: { effort: 档位 } }`；M3 → `{ thinking: { type } }`。
- 「关闭」档对 M4 / M3.1 映射为 `low`，绝不传 `disabled`。
- 未知模型返回空对象。
- `translator.ts` 与 `chat.ts` 各自保留 `unsupportedThinking` 集合：参数被拒（HTTP 400 或 `base_resp` 2013）时去掉参数重试一次。

### 4.3 翻译链路改用「翻译」行的选择

- `callModel()` 改为取 `settings.features.translate.model` / `.reasoningEffort`，为空时回退 `profile.model` / `profile.reasoningEffort`。
- `callOpenAI` / `callAnthropic` 显式接收 model、effort，不再从 profile 读。
- 缓存 key 改用翻译行的模型与档位：`protocol\0model\0effort\0lang\0text`。换模型后旧缓存自然失效。
- `testConnection` 按翻译行的模型测试，提示里写出实际模型名。
- 翻译的 Anthropic 分支补上思考参数。

### 4.4 思考 token 截断保护

- 追问 / 深读的上限由能力表给出：M4 / M3.1 为 32768，M3 与未知模型保持 8192。翻译链路的起始上限保持现状 32768，不随模型变化。
- 命中 `finish_reason: "length"`（OpenAI）或 `stop_reason: "max_tokens"`（Anthropic）且没有可用文本时，上限翻倍重试一次（不超过 262144）。
- 仍失败：翻译链路抛 `SplitError('format', '思考占满输出上限，请调低思考强度')`，走既有拆批逻辑；追问 / 深读抛 `ChatError('format', '思考占满输出上限，请调低思考强度')`。

### 4.5 用量按模型分别计价

- `usage.ts` 记录增加 `byModel` 分桶，保留月度总量。
- `recordUsage(promptTokens, completionTokens, model, now?)`；调用方（translator、assistant、background）全部传实际模型。
- 估算费用 = 各模型用量 × 各自价目求和；没有价目的模型单列「未计价」。
- 设置页「本月用量」增加按模型明细。
- 旧记录没有 `byModel`：保留总量，费用显示「—」并提示「清零后按模型计价」。
- `PRICES` 从 `constants.ts` 移除，价目统一由能力表提供。

### 4.6 模型选择器（设置页）

- 三个功能行的模型输入改为 `<select>`：列出全部已同步模型；当前值不在列表里时补进去；末尾加「自定义…」选项，选中后显示文本框供手填。
- 思考强度下拉由 `effortOptions(model)` 驱动。
- 同步状态行增加「查看已同步的 N 个模型」折叠区，列出全部模型 ID。

### 4.7 预设与基址

- 三个 MiniMax 预设的模型建议补上 `MiniMax-M4`。
- 新增两个预设：`MiniMax（国内 · Anthropic 协议）` → `https://api.minimax.cn/anthropic`、`MiniMax（国内 · OpenAI 兼容）` → `https://api.minimax.cn/v1`。
- 现有 `api.minimaxi.com` 预设与用户已保存的基址一律不动。

### 4.8 测试与构建

- 新增 `tests/models.test.ts`：能力表、按协议构造参数（M4 / M3.1 / M3 × OpenAI / Anthropic）、档位选项。
- 更新 `tests/translator.test.ts`：翻译走 `features.translate`、截断翻倍重试、参数来源改为 `models.ts`。
- 更新 `tests/usage.test.ts`：按模型分桶与计价。
- 跑 `npm run typecheck`、`npm test`、`npm run build`；Safari 产物重跑 `npm run build:safari`。

## 5. demo 交付

- 分支 `feat/m4-support`，构建 `dist/`，用 Playwright 截新设置页图。
- 另打 zip，可加载到 Chrome 用自己的 Key 实测。

## 6. 待实测确认（需要 Kerwin 的 Key）

- 同步到的 10 个模型具体是哪些。
- Anthropic 端点对 `output_config.effort` 的实际接受情况（官方文档支持，代码保留回退）。
- M4 在 32768 输出上限下的实际表现。

## 7. 风险

- 翻译改用 `features.translate` 后行为与现在不同（现在恒为 M3.1-Flash）；首次切换会重新翻译一遍。
- 用量记录结构变更，旧记录费用显示「—」。
- Anthropic 端点若不接受 `output_config.effort`，会走回退去掉参数，模型按默认 max 档跑——功能不中断，但档位不生效。
