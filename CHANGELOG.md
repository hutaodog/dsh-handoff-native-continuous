# Changelog

## [Handoff Native for Codex 1.2.0](https://github.com/hutaodog/dsh-handoff-native-continuous/releases/tag/codex-v1.2.0) — 2026-12-27

- Windows 桌面主会话可选[步骤压缩后自动续接](./CODEX.md#步骤压缩后自动续接)。达到步数或中转保护线时核对当前步骤的工具结果，原生压缩成功后在同一会话中以空输入继续任务。
- 续接前核对工作回合、压缩回合、排队输入和当前会话状态。手动停止、出现新输入、摘要失败或状态不明时不会自动补发。该选项默认关闭，终端和子代理沿用原策略。
- 状态条 1.4.0 新增独立开关和「实·续接」「续接中」状态。启动器分批同步长会话的历史用量，启动时无需等待首个回合结束。
- [验证](./CODEX-TESTS.md)包含单次用户输入下第 94 步压缩、第 95 步携带摘要自动继续，以及同一任务连续两次压缩。

## [Handoff Native for Codex 1.1.0](https://github.com/hutaodog/dsh-handoff-native-continuous/releases/tag/codex-v1.1.0) — 2026-12-27

- 新增可选的 [Windows 桌面启动器](./CODEX.md#安装与检查)。从原图标打开 Codex，达到阈值后，启动器会等回合结束、会话空闲且没有排队输入时请求原生压缩。
- 新增默认 80 次的中转保护线，计入本地可观察的失败和重试。保留 85 轮、94 步、90% 上下文阈值。单个长回合仍可能触及服务端限制。
- 主会话和子代理分别计数。V1 子代理可在空闲时自动压缩，V2 子代理仅支持 Codex 原生上下文策略。状态条 1.3.0 显示当前会话的调度状态。
- [测试记录](./CODEX-TESTS.md)包括重启后恢复计数、第 80 步和第 94 步的边界测试，以及摘要被拒绝时保留计数的检查。

## Handoff Native for Codex 1.0.0 — 2026-12-26

- 新增 [Codex 插件](./CODEX.md) 和终端启动器，沿用 85 轮、94 步、90% 的默认阈值。首次安装保留用户已有的回合末压缩设置。
- 桌面版支持轮数和步数提醒，配套终端启动器可在会话空闲时请求原生压缩。手动交接支持预览、取消和一次性确认。
- 新增可选的 [Windows 状态条 1.2.0](./codex/statusbar/README.md)，在输入框下方显示当前会话用量，随 Codex 启停，无托盘图标。
- Codex 版使用独立的 `codex-v1.0.0` 标签和 ZIP 安装包。DSH 的安装方式、包名及版本保持不变。

## 1.3.0 — 2026-12-02

- 子代理会话现在和顶层会话一样，按 85 轮 / 94 步 / 90% 上下文阈值在安全步骤边界调用官方 `compactRegion`，空闲时调用官方 `compactNow`；不复制或修改 DSH 压缩策略。
- 空闲路径校验真实 Agent 的 `runMaintenance` 能力，避免把非运行时对象交给官方空闲压缩入口；同一会话继续、并发准入、取消和失败退避行为保持不变。
- 新增子代理空闲压缩、步骤内继续和能力缺失回归测试；Agent 销毁时释放会话引用、清理状态并取消该 Agent 未完成的压缩，避免生命周期泄漏或旧 Agent 影响同 ID 替代对象。
- 验证：48 项可移植源码测试、2 项安装版 DSH 官方压缩集成测试、1 项安装版 Cordis 客户端生命周期回归测试通过；测试用确定性摘要，真实子代理全生命周期和浏览器视觉验收仍未覆盖。

## 1.2.2 — 2026-11-30

- 修复输入框底部状态条因缺少 Cordis `remote.commands` / `remote.session` 注入声明而渲染失败的问题；声明根 `remote` 与两个命名空间的就绪和卸载依赖。
- 在客户端模块依赖中声明官方 `@deepseek-ai/dsh-api-remotes`，保证加载顺序。
- 新增真实安装版 Cordis 客户端回归测试：复现旧依赖的命名空间权限错误，读取实际客户端依赖声明，并验证服务延迟就绪、卸载和重新加载。
- 验证：43 项源码测试、2 项官方压缩运行时集成和 1 项客户端 Cordis 回归通过；本机升级已应用。浏览器视觉与完整手动交接流程仍未验收。
- 保留中文插件介绍、原有状态条样式、手动交接流程，以及默认开启 / 85 轮 / 94 步 / 90% 上下文的压缩设置。

## 1.2.1 — 2026-11-30

- 保持默认开启，以及 85 轮 / 94 步 / 90% 上下文的额外触发阈值；DSH 官方压缩策略保持不变。
- 修复官方压缩 helper 的 Host peer 解析声明、私有投影注册句柄的等待和释放，以及可选 Host 服务稍后就绪时的注册生命周期。
- 手动交接改为先预览冻结的实际提示词和来源，再明确确认“发送交接请求（新会话）”。通过官方会话接口单独排队发送，保留输入框草稿、引用和附件；仅 Host 确认受理后更新发送状态。
- 增加请求有界等待、超时结果未知提示和迟到回执保护。原生调度开启时，手动交接成功后也能打开目标新会话。
- 改善状态播报、非模态面板焦点返回、键盘焦点可见性及长错误换行；常态收起布局和“手动交接”按钮名称保持不变。
- 补充源码合同测试、包资源检查、安装版官方运行时的独立集成测试，以及 Windows / Ubuntu、Node.js 22 / 24 的 CI 配置。
- 重写安装、升级、卸载和隐私说明；区分源码测试、确定性摘要集成和真实模型摘要记录，不再引用过时的诊断 HTTP 状态或“尚未真实摘要”结论。

验证边界：在 DSH 0.2.2-rc.5 的真实会话中记录到成功模型摘要、历史替换及同会话继续；浏览器视觉、浅深主题、读屏和手动交接完整端到端流程尚未验收。CI 执行结果以发布仓库的实际运行记录为准。

English: keeps ON / 85 / 94 / 90% defaults, fixes Host lifecycle integration, adds preview-and-confirm manual handoff without modifying composer content, handles unconfirmed requests, and documents installation and validation limits. One real model compaction continued the same DSH 0.2.2-rc.5 session; browser end-to-end and visual checks remain outstanding.

## Earlier work

1.2.0 introduced the extra safe-boundary `compactRegion` scheduler with an idle `compactNow` fallback. The extension derives from MIT-licensed `dsh-handoff-session` 0.9.3 by [BlueOcean3214](https://github.com/BlueOcean3214/dsh-handoff-session). This entry describes code history, not a claim that earlier versions were published to a package registry.
