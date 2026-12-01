# 双语对照翻译

把外文网页翻译成中文，原文保留、译文带框换行排在原文下方。Chrome 扩展，翻译引擎是 MiniMax API，每人用自己的 Key。

## 安装（给同事）

1. 解压收到的 zip，得到 `dist/` 文件夹。
2. 打开 `chrome://extensions`，右上角开启「开发者模式」。
3. 点「加载已解压的扩展程序」，选中 `dist/`。
4. 点工具栏图标打开设置，粘贴你自己的 MiniMax API Key，点「保存并测试连接」。

## 使用

- 页面右侧中间有一个圆形按钮：点一下翻译整页，再点一下恢复原文；按住可以拖到任意位置，松手后贴到最近的左 / 右边缘，位置记在本机。
- 悬停展开：切换「双语 / 仅译文」、勾选「总是翻译此网站」、打开设置。
- 翻译顺序：先翻当前屏幕里的内容，其余部分在后台按页面顺序继续翻完，不用等滚动。
- 正文与标题：译文带框换行排在原文下方，块上有「深读」按钮；导航、侧栏、表头等辅助区域只在原文旁边贴一行小字中文，不加框、不显示「深读」。
- 深读：点「深读」在段落下方给出结构化解读，再点一次或点卡片上的「收起」可收回；结果留在内存里，再点开直接显示，不重新请求。
- 划词（原文或译文都可以）会弹出「追问 / 深读」：追问在右侧抽屉里对话（可开联网核对），划译文时自动带上对应原文。
- 追问输入框：预填问题由模型按这次选中的内容现场生成，`Tab` 接受、「换一条」轮换；`Enter` 发送、`Shift+Enter` 换行。
- 追问记录：抽屉左侧是本次浏览的追问记录，同一段内容接着聊、换了选区自动新开一条，可随时点回看；关闭页面即消失。
- 快捷键 `Alt+Shift+T`：翻译 / 恢复当前页。
- 设置页可配置多套接口（名称 / 协议 / 基址 / Key / 模型 / 思考强度），默认一套 MiniMax（Anthropic 协议、M3.1-Flash）；填好 Key 后可一键同步官方模型列表。

## 注意

- API Key 只存在本机浏览器里，只发往设置里填写的基址；Chrome 不加密扩展存储，同机其他扩展理论上可读。
- 页面正文会发送到 MiniMax 接口。合同、报价等敏感页面请加入「不显示悬浮窗」名单。
- 思考 token 按输出计费；思考强度越高越慢、越贵。

## iOS（Safari 扩展）

工程在 `safari/BilingualTranslate/BilingualTranslate.xcodeproj`，由 Apple 官方转换器从 Chrome 扩展生成。

```bash
npm run build:safari   # 构建 dist-safari 并同步到 Xcode 工程的扩展资源目录
```

在 Xcode 里打开工程 → Signing & Capabilities 选你的 Apple ID 作为 Team → 选 iPhone → Run；手机上到「设置 → 通用 → VPN 与设备管理」信任一次，再到「设置 → Safari → 扩展」启用。免费 Apple ID 签名的 App 7 天后过期，需重新签名。

## 开发

```bash
npm install
npm run build        # 产出 dist/
npm run build:e2e    # 产出 dist-e2e/（多两条本地 mock 主机权限）
npm test             # 单元测试
npm run typecheck
npm run test:e2e     # 端到端（需先 npx playwright install chromium）
npm run zip          # 打包分发
```

设计文档：`docs/superpowers/specs/2026-11-30-bilingual-translate-design.md`
实施计划：`docs/superpowers/plans/2026-11-30-bilingual-translate.md`
