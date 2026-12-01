# 双语对照翻译

把外文网页翻译成中文，原文保留、译文带框换行排在原文下方。Chrome 扩展，翻译引擎是 MiniMax API，每人用自己的 Key。

## 安装（给同事）

1. 解压收到的 zip，得到 `dist/` 文件夹。
2. 打开 `chrome://extensions`，右上角开启「开发者模式」。
3. 点「加载已解压的扩展程序」，选中 `dist/`。
4. 点工具栏图标打开设置，粘贴你自己的 MiniMax API Key，点「保存并测试连接」。

## 使用

- 页面右下角有一个圆形「译」按钮：点一下翻译整页，再点一下恢复原文。
- 悬停展开：切换「双语 / 仅译文」、勾选「总是翻译此网站」、打开设置。
- 快捷键 `Alt+Shift+T`：翻译 / 恢复当前页。
- 设置页可配置多套接口（名称 / 协议 / 基址 / Key / 模型 / 思考强度），默认一套 MiniMax（OpenAI 兼容、M3.1-Flash、中等思考）；模型下拉在填好 Key 后自动拉取。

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
