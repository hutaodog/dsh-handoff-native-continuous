# Handoff Native · DSH & Codex

在长会话里跟踪上下文用量，调用宿主的原生压缩继续当前任务。需要换会话时，先预览交接内容，确认后再发送。

| 使用环境 | 下载和安装 | 达到阈值后 |
| --- | --- | --- |
| **Codex 桌面版** | [下载 Codex v1.2.0 ZIP](https://github.com/hutaodog/dsh-handoff-native-continuous/releases/download/codex-v1.2.0/handoff-native-codex-1.2.0.zip) · [Windows 安装指南](./CODEX.md) | 开启[步骤压缩后自动续接](./CODEX.md#步骤压缩后自动续接)后，可在工具步骤结束时压缩，再继续原任务 |
| **Codex 终端版** | 安装后通过 [Start-Codex.cmd](./codex/Start-Codex.cmd) 启动 | 信任三个钩子后按阈值请求原生压缩 |
| **DeepSeek Harness (DSH)** | [下载 DSH v1.3.0 TGZ](https://github.com/hutaodog/dsh-handoff-native-continuous/releases/download/codex-v1.2.0/dsh-handoff-native-continuous-1.3.0.tgz) · [安装指南](#安装-v130) | 主会话和子代理各自计数，达到任一阈值后等待安全时机压缩 |

[联合发布说明](https://github.com/hutaodog/dsh-handoff-native-continuous/releases/tag/codex-v1.2.0) · [两个安装包的 SHA-256 校验值](https://github.com/hutaodog/dsh-handoff-native-continuous/releases/download/codex-v1.2.0/SHA256SUMS.txt)

## Handoff Native for Codex

使用本版源码或完整解压 [Codex v1.2.0 安装包](https://github.com/hutaodog/dsh-handoff-native-continuous/releases/download/codex-v1.2.0/handoff-native-codex-1.2.0.zip)。在含有 `CODEX.md` 的目录打开 PowerShell 7，依次运行下面的命令。第三条设置当前用户的 `CODEX_CLI_PATH`，供原图标启动时接入桌面调度。第四条安装可选状态条。完成后等任务结束，完全退出再打开 Codex。

```powershell
.\codex\Start-Codex.cmd install
.\codex\Start-Codex.cmd status
.\codex\desktop\Setup.ps1 Install
.\codex\statusbar\Setup.ps1 Install
```

首次安装会保留已有的回合末压缩设置。桌面调度无需信任钩子。要启用独立钩子提醒和终端调度，请先在 Codex「设置 → Hooks」或 `/hooks` 中审阅并信任插件的三个钩子。详情见 [Codex 版使用说明](./CODEX.md) 和 [测试范围](./CODEX-TESTS.md)。

**Windows 状态条** 随 Codex 启动，显示在聊天输入框下沿。单击可勾选「步骤压缩后自动续接」，此项默认关闭。主会话显示「实·续接」时，步数和中转保护线中先达到的一项会触发检查。若希望在没有重试时到第 94 步才触发，请将两项都设为 94。默认中转保护线为 80 次。[查看状态条设置](./codex/statusbar/README.md)

![状态条示例，显示上下文、轮数、步数、压缩次数和数据来源](./codex/statusbar/preview.png)

## Handoff Native for DSH

在同一 DSH 会话内，按额外阈值请求官方原生压缩，并在安全边界后继续任务。保留可预览、确认后发送的手动交接功能。

**默认已开启：85 轮 / 94 步 / 90% 上下文，任一达到即进入待触发状态。安装后无需再切换开关。** 升级时请保留自己已保存的设置。

v1.3.0 让子代理会话也使用同一套安全边界原生压缩调度；顶层会话、默认阈值、官方压缩策略和同会话继续行为保持不变。空闲入口仅交给带有官方 `runMaintenance` 能力的真实 Agent。

v1.2.2 修复输入框底部状态条因缺少 Cordis 远端命名空间依赖而渲染失败的问题，并保留现有界面与压缩设置。

验证记录说明：下文的全新临时配置安装与 Desktop HTTPS 网络记录来自 v1.2.1，不代表 v1.3.0 tarball 已全新安装。本机诊断曾报告运行版本 1.3.0；48 项源码测试、2 项官方压缩运行时集成测试（含真实子代理元数据的空闲与步骤内路径）和 1 项真实 Cordis 客户端依赖回归通过；未完成浏览器视觉验收。

Validation scope: the clean-profile installation and Desktop HTTPS result below were recorded for v1.2.1; they do not establish a clean install of the v1.3.0 tarball. The local diagnostic previously reported runtime version 1.3.0. Version 1.3.0 passes 48 portable tests, two installed-runtime integration tests (including child idle and in-turn compaction with the official engine), and one real-Cordis namespace/lifecycle regression. Browser visual checks remain unverified.

## 安装 v1.3.0

已实测的 DSH 版本是 **0.2.2-rc.5**。包声明的兼容范围不代表范围内所有版本都已验收；需要 Host 提供官方 `@deepseek-ai/dsh-compaction` peer、会话投影、ConfigEditor 及对应命令/会话接口。插件不携带另一份 DSH 压缩引擎，也不依赖作者机器的安装路径。

1. 打开 DSH 的 **Plugins / 插件（扩展）管理**，选择安装外部 bundle。
2. 将以下 HTTPS Release 压缩包 URL 作为安装目标提交给管理器：

   ```text
   https://github.com/hutaodog/dsh-handoff-native-continuous/releases/download/v1.3.0/dsh-handoff-native-continuous-1.3.0.tgz
   ```

3. 等待管理器完成安装与启用；若提示需要重启，先重启 DSH。更新已有 JavaScript 包后也应按管理器提示重启，再刷新页面加载新的客户端。
4. 打开输入框底部的 **原生压缩** 入口，确认开关“已开启”、阈值为 **85 / 94 / 90%**。也可用 `/handoff-native status` 读取 Host 实际设置。低于阈值时“等待达到压缩阈值”是正常状态。

这是 bundle 管理器支持的 tarball package spec。也可以先在 [Release 页面](https://github.com/hutaodog/dsh-handoff-native-continuous/releases/tag/v1.3.0) 下载 `.tgz`，再把该文件在 **DSH Host 所在机器上的绝对路径** 填入相同的安装目标栏；例如 Windows 下载目录中的 `C:\Downloads\dsh-handoff-native-continuous-1.3.0.tgz`。无需解压或修改设置。远程连接 Host 时，文件也必须先放到 Host 机器上。

此前已验证 v1.2.1 公开附件可匿名下载且 SHA-256 匹配，并通过官方安装流程在全新临时配置中从本地 `.tgz` 安装成功，默认值保持开启 / 85 / 94 / 90%；这不是 v1.3.0 最终包的安装记录。使用 Desktop 默认安装流程的 HTTPS 复测在本机遇到 `ECONNRESET`（连接重置），到达 90 秒测试边界后退出，因此 URL 直装未通过本机验收。v1.3.0 应使用其发布后核验过的最终附件；上述旧版网络记录不代表其他环境必然失败。

不要把插件手动 `npm install` 到 DSH 的安装目录，不要覆盖 DSH 安装文件。安装失败、未启用、被更高层设置覆盖或等待重启，都不等于已经运行；以管理器结果和 Host 状态为准。此包没有安装脚本。

## 自动压缩怎样工作

- 达到任一阈值后，等待当前输出或工具完成，在下一步之前通过官方 `compactRegion` 压缩，等待结果后继续当前回合。若已没有下一步，则在 Agent 空闲时尝试官方 `compactNow`。
- 不新建会话，不发送手动交接提示词，不写交接文档或转录文件。摘要本身仍由 DSH 和当前配置的模型服务处理，需要时间，也可能失败；不承诺零延迟或摘要无信息损失。
- 不修改 DSH 的摘要算法、提示词、模型、保留策略或 `compaction-basic`、`command-compact`、`tool-result-pruner` 配置。DSH 自带自动压缩及手动 `/compact` 保持原样。
- 轮数取自 `turn/start`；步数累计 `step/start`，不是单个工具调用次数。成功闭合、实际提交了摘要的官方压缩事务才重置插件轮数/步数，并增加成功次数，包括 DSH 自己触发或用户手动触发的成功压缩。取消、失败或跳过不算成功。
- 90% 按当前已记录的会话表层测量；尚未写入 Session 的新输入或临时注入未必计入。它是调度近似值，不是下一请求占用的上界。
- 顶层会话和子智能体会话都增加阈值触发；每个 Agent 以自己的 Session、准入和并发锁为边界，不把父会话对象交给压缩引擎。步骤内压缩使用官方工具配对检查，保留最近的完整工具单元；没有安全范围时会跳过。
- 不打断执行中的工具。服务忙、已有压缩、排队的新任务、提供商错误或没有可压缩范围，都可能使压缩延后、跳过或失败。因此 **94 步不是强制停止上限**。失败/无范围后的额外尝试需要至少再过 5 步且 30 秒，避免原地重试；仍须满足官方准入条件。

开关通过 DSH ConfigEditor 保存，重启后保留；连接同一 Host 的设备读取同一设置。关闭后停止本插件的额外压缩触发，并恢复旧交接模式：面板显示会话总计，模型可能按交接阈值在安全检查点请求新会话。关闭不会关闭 DSH 原生自动压缩。

命令：`/handoff-native on`、`/handoff-native off`、`/handoff-native status`。工具 `handoff_native_mode` 使用同一个 Host 设置操作。开关显示 Host 投影确认的实际值；超时只表示结果未确认，不能当作“未保存”。

## 手动交接：先预览，再发送

**“手动交接”不是“立即原生压缩”。** 第一次点击只预览已经解析好的提示词及来源；第二次点击 **“发送交接请求（新会话）”**，才通过官方会话接口提交一条队列消息。模型会检查是否适合交接，受理消息不等于已经完成交接。

- 预览固定实际提示词、来源和请求标识。优先使用此设备保存的自定义文案，其次 Host 配置，最后内置文案；自定义文案仅保存在当前浏览器设备。
- 发送不替换或提交输入框中已有的草稿、引用或附件。Host 明确返回 `accepted` 后才显示请求已受理。服务缺失或拒绝时显示错误；受理超时属于结果未知，请先检查会话或队列，避免重复发送。
- 模型真正调用 `session_handoff` 后，会在工作目录的 `.dsh/handoffs`（可配置）写交接文档；默认还写可搜索的转录，包含用户/助手消息和工具输出，默认不导出 reasoning。交接可创建新会话、排入继续任务，并按配置快照或请求中断仍在运行的子智能体。**这些本地文件可能包含项目或对话敏感内容，分享工作区前请检查。** 卸载插件不会代为删除它们。
- 交接成功后可用“打开新会话”进入目标；原生调度保持开启时也可使用。手动交接的浏览器完整流程尚未做端到端验收。

## 配置、升级与卸载

原生调度字段为 `nativeCompactionEnabled`、`nativeTurnsSoft`、`nativeStepsSoft`、`nativeContextSoft`，默认 `true / 85 / 94 / 0.9`。旧交接模式使用独立的 `turnsSoft`、`stepsSoft`、`contextSoft`（默认 `20 / 500 / 0.6`）及 watch/urgent 字段。两套阈值互不覆盖，也不是 DSH 官方原生参数。v1.1.0 的旧阈值形状会在读取时迁移到独立原生字段。

本 bundle 禁用旧的 `session-handoff`、`session-handoff-native` 行，插入 `session-handoff-native-continuous`，避免重复注册投影或工具；不会删除旧包。卸载请使用 DSH 插件管理器；卸载只移除本包，不负责自动重新启用旧交接行。如需回到旧插件，请检查并按需恢复，避免同时启用多套同名交接调度器。卸载会请求取消本插件发起的维护任务，不能撤销已提交的官方压缩历史。

## 验证范围

- 源码合同测试覆盖调度边界、成功事务计数、取消与失败、配置持久化、投影生命周期、客户端预览和独立发送。它们不等于真实浏览器验收。
- 本地另有安装版 DSH 的集成测试，调用真实 `BasicCompactionEngine` 的范围校验、提交和空闲入口；该测试仅用确定性摘要替代网络生成，不证明模型摘要质量。
- **2026-11-30，DSH 0.2.2-rc.5 的真实会话记录确认了一次模型摘要成功并在同一会话继续：** `compaction/start`（seq 1009）→ `compaction/summary`（1013）→ 历史替换（1014）→ 无错误的 `compaction/end`（1015）→ 后续 `request/header`（1019）；插件计数重置为 0。此前被终止的尝试不计成功。该记录证明一次真实摘要/继续路径，不代表所有模型、网络或历史形状均已验收。
- 未完成真实浏览器操作、键盘/读屏、浅深主题对比度和手动交接端到端验收；不以源码检查或 mock 测试声称视觉通过。可用时，`GET /handoff-native/status` 是只读诊断；路由是否可访问取决于 Host，不能用未经核实的 HTTP 状态代替运行验证。

### 从源码检查

需要 Node.js 22 或更高版本。以下命令在源码仓库运行，无需先安装依赖；Release 包不包含开发测试目录。

```sh
npm test
npm run check
npm pack --dry-run
```

CI 配置在 Windows / Ubuntu、Node.js 22 / 24 上运行以上检查；发布后的实际执行结果以 GitHub Actions 为准，不自动覆盖真实 DSH 集成验证。

`npm run test:runtime` 单独要求本机已安装 DSH，并提供指向该运行版本的 `DSH_INSTALL_DIR`。Desktop 的 `app.asar` 布局需要使用该安装的 Electron 运行时及 `ELECTRON_RUN_AS_NODE=1`，不能以普通 Node 代替。该测试不安装或复制 DSH 库，也不在通用 CI 中假装通过。

同样的安装版运行环境中，可用 `node --test test/installed-client-runtime.cjs` 单独运行客户端依赖回归。它使用真实 Cordis 服务与注入守卫，复现旧的两个命名空间权限错误，再用实际 `client.js` 的依赖声明验证就绪、卸载和重新加载；不模拟 React/DOM，也不代表浏览器视觉验收。

## English quick start

**Codex** users can [download the Codex ZIP](https://github.com/hutaodog/dsh-handoff-native-continuous/releases/download/codex-v1.0.0/handoff-native-codex-1.0.0.zip) and follow the [Codex guide](./CODEX.md). Desktop uses native post-turn compaction and can show an optional Windows status bar. The included terminal launcher can also request compaction when a thread becomes idle. Review the three plugin hooks before enabling reminders or idle scheduling.

### DSH

This bundle adds threshold scheduling around official DSH compaction. **Defaults remain ON, 85 turns / 94 steps / 90% recorded context; any threshold qualifies.** DSH **0.2.2-rc.5** is the tested runtime. Broader manifest ranges are not a claim that every version has been tested.

In DSH **Plugins**, install an external bundle using the HTTPS `.tgz` URL shown above, or download the release asset first and give the manager its absolute path on the Host machine. The clean local-tarball installation was demonstrated for v1.2.1 only; it is not evidence that the final v1.3.0 asset was installed. A retest using the default Desktop installation command encountered ECONNRESET and exited at the 90-second test boundary in this environment, so direct URL installation did not complete here. Verify the v1.3.0 release asset before installation; the older network result does not imply failure in every environment. Let the bundle manager install and enable it; follow any restart request and refresh the page after an update. Confirm the effective switch and thresholds in the **Native compaction** panel or with `/handoff-native status`. Do not install into or patch DSH's application directory. The Host supplies the official compaction peer.

Automatic mode applies to top-level and subagent sessions, waits for a safe boundary and continues the same session. It creates no handoff files or new session, leaves native DSH policies unchanged, and may wait, skip or fail; the context meter is approximate. Turning it off restores the legacy handoff mode as well as stopping extra compaction triggers.

**Manual handoff first opens a frozen instruction preview. Only explicit confirmation sends a separate queued message**, preserving composer drafts, references and attachments. Host acceptance is not handoff completion. A timeout has an unknown outcome. A completed handoff can write local documents/transcripts containing sensitive conversation and tool data, then create a new session. Uninstalling does not delete those files or automatically re-enable legacy scheduler rows; review them as needed.

One real model compaction and same-session continuation were observed on November 30, 2026. Browser visual/accessibility checks and the complete manual-handoff browser flow remain unverified. Source checks need Node.js 22+; installed-runtime integration is separate from portable CI.

## 来源与许可 / Credits and license

基于 [BlueOcean3214/dsh-handoff-session](https://github.com/BlueOcean3214/dsh-handoff-session) 0.9.3 的 MIT 许可扩展。原作者 Santuo 的许可与版权声明保留在 [LICENSE](./LICENSE)，原图标沿用上游许可素材。版本变化见 [CHANGELOG](./CHANGELOG.md)。
