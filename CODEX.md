# Handoff Native for Codex

跟踪每个会话的上下文用量、轮数和步数，压缩后在同一会话继续工作。需要换会话时可以先预览交接摘要。插件沿用 DSH 版的默认阈值，摘要由 Codex 生成。

**[下载 Codex v1.2.0 ZIP](https://github.com/hutaodog/dsh-handoff-native-continuous/releases/download/codex-v1.2.0/handoff-native-codex-1.2.0.zip)** · [发布说明与校验文件](https://github.com/hutaodog/dsh-handoff-native-continuous/releases/tag/codex-v1.2.0) · [安装与检查](#安装与检查) · [步骤压缩后自动续接](#步骤压缩后自动续接) · [测试记录](./CODEX-TESTS.md)

下载后完整解压，保留 `.agents`、`plugins` 和 `codex` 目录。已经克隆仓库的用户可在仓库根目录直接安装。两种方式均无需安装 DSH。

## Windows 常驻状态条

![状态条示例，依次显示上下文占用、轮数、步数、压缩次数和读数来源](./codex/statusbar/preview.png)

状态条随 Codex 启动，关闭最后一个主窗口后自动退出。最小化再还原时会重新显示。它不创建托盘图标，升级时会清理旧版的 Windows 登录启动快捷方式。单击状态条可修改「随 Codex 启动」设置。

安装插件后，可用 PowerShell 7 执行 `.\codex\statusbar\Setup.ps1 Install`。状态条自动寻找 Codex 输入框下沿。优先使用 Windows 子窗口，文字被覆盖时可切换到与 Codex 绑定的兼容显示层。未识别输入框时先在主窗口底部居中。悬停查看 token 用量，单击打开设置，左右拖动微调。没有新鲜的钩子读数时，状态条可从本地用量事件估算并标注来源。详情见[安装、数据来源和移除方法](./codex/statusbar/README.md)。

## 自动压缩的条件

Windows 桌面启动器使用当前用户的 `CODEX_CLI_PATH`，在 Codex 的本地标准输入输出连接上转发 App Server 消息。它调用应用随附的 CLI，不打开网络监听端口。此路径覆盖依赖桌面应用版本，更新后请检查连接状态。已有的其他启动路径会保留，安装器遇到冲突会停止。普通插件安装和状态条安装均不修改这个变量。

| 运行方式 | 按本地阈值请求压缩 | 所需条件 |
| --- | --- | --- |
| Windows 桌面启动器 | 默认在回合结束后请求，主会话可选在工具步骤完成后压缩并续接 | 启动器与当前会话已连接，可独立于钩子工作 |
| 仅安装插件和状态条 | 提醒，可手动输入 `/compact` | 状态条可以从本机用量记录估算 |
| 配套终端启动器 | 空闲后自动请求 | 三个钩子受信任 |

默认中转保护线为 **80 次**，累计成功步骤和可观察的额外失败或重试。保留 85 轮、94 步、上下文 90% 三个独立阈值，达到任一条件开始等待安全时机。点击状态条可修改保护线，填 0 关闭这一项。确认收到 `session_turn_limit_exceeded` 并核对失败回合已结束、没有排队输入时，桌面启动器会尝试一次原生压缩。若服务端连摘要请求也拒绝，计数仍保留，需查看会话状态。

Codex 原生回合末阈值独立生效，已有设置包括 0 都会保留。子代理按线程分别计数。实测允许直接输入的 V1 子代理支持桌面调度，V2 子代理拒绝直接压缩请求，仅使用 Codex 原生上下文策略。没有线程事件时无法调度。

## 步骤压缩后自动续接

安装桌面启动器和状态条后，单击状态条，勾选「步骤压缩后自动续接」。此选项默认关闭。主会话显示「实·续接」表示新版服务已连接且该设置已开启。也可以在安装目录运行 `node plugins/handoff-native/control.mjs continuation on`。把 `on` 换成 `off` 可退回空闲调度。

例如，步数和中转保护线都设为 94。没有重试时，如果第 94 步仍在使用工具，启动器会在工具结果写入后请求压缩。存在可观察的失败或重试时，中转保护线会提前触发。若保留默认的 80 次保护线，会优先在 80 次触发。轮数和上下文阈值沿用空闲与宿主策略。

Codex 会把原工作回合标记为中断，另开原生压缩回合。启动器确认压缩项已提交、压缩回合成功结束、当前会话仍空闲且队列为空后，用 `turn/start` 的空输入在原线程续接一次。续接回合沿用会话设置，不重发用户消息和工具命令。只有本进程亲自发起并确认的这次压缩可以续接。手动压缩、已经给出最终回答、用户点停止、排队或追加输入、摘要失败和启动器重启都不会触发补发。

该功能仅覆盖 Windows 桌面本地主会话的工具步骤。启动器只读取用量和工具调用、结果的类型及计数。无法确认工具结果齐全、审批未结束或历史还在同步时会跳过该边界。Codex 没有提供原子暂停接口，极端负载下下一次请求可能已经发出。中转站的计数和压缩摘要是否完整取决于服务端，无法保证一定避开上限。如果显示「待核对」，先查看任务进度再决定是否继续。

## 安装与检查

此版本在 Windows 上使用 Codex CLI 0.180.0-alpha.5.1 和 Node.js 24.24.0 验证。终端启动器用到 Node 24 的 WebSocket 接口。无需 npm 依赖。Windows 的命令文件会优先寻找当前安装的 Codex 和随附 Node。其他环境需要把 `codex` 和 `node` 放入 PATH。

在含有 `CODEX.md` 的文件夹打开 PowerShell 7。升级时也要执行安装命令。

```powershell
.\codex\Start-Codex.cmd install
.\codex\Start-Codex.cmd status
```

如需从原图标启动并启用空闲自动压缩，请在插件安装成功后执行以下命令。第二条安装可选状态条。完成后请等工作结束，再完全退出 Codex 并重新打开。

```powershell
.\codex\desktop\Setup.ps1 Install
.\codex\statusbar\Setup.ps1 Install
.\codex\desktop\Setup.ps1 Status
.\codex\statusbar\Setup.ps1 Status
```

`Configured` 表示用户启动路径已设置，`Connected` 表示当前配置目录收到服务心跳。打开本地会话后，「实·自动」表示该线程已接入，「待空闲」表示等待本轮结束，「压缩中」仍待确认，「仅原生」表示宿主限制，「仅提醒」表示没有确认到正在负责这个会话的调度器。

使用独立安装的 Node.js 24 和 Codex CLI 时，也可以运行 `node codex/manage.mjs install` 和 `node codex/manage.mjs status`。状态条仅支持 Windows。

1. 安装器使用 Codex 官方的本地市场和插件管理命令，安装 `handoff-native@hutaodog-local`。安装器会复制运行所需文件，插件不依赖开发目录。配套启动器仍位于本仓库的 `codex` 目录。
2. 如需终端启动器或独立钩子计数，在桌面端打开「设置 → Hooks（钩子）」或在终端执行 `/hooks`。核对插件来源和下表中的三个事件，只信任你审阅过的定义。脚本内容更新后可能需要重新审阅。
3. 新建会话。若插件列表仍未刷新，先结束正在执行的任务再重启 Codex。再次检查 `status`。`enabled` 表示技能可用，`ready` 表示三个钩子都已启用且受信任，`postTurnPercent` 是当前实际生效的回合末百分比。

| 钩子 | 行为 |
| --- | --- |
| `PostModelRequest` | 按成功的模型请求计步，按不同的连续 turn_id 计轮，另记失败次数，忽略取消的尝试 |
| `PostCompact` | 压缩提交后清零该线程的计数并记录时间，覆盖原生自动压缩及手动压缩 |
| `Stop` | 标记当前回合已经结束，在普通桌面或 CLI 中按需提醒，不阻止结束或追加用户消息 |

## 日常使用

在 Codex 中可以说「查看当前会话的原生压缩状态」「将额外阈值改为 85 轮、94 步、90%」「关闭额外调度」或「先预览交接，等我确认再发到新会话」。技能名称为 `handoff-native:handoff-native`。桌面启动器按线程恢复本机用量与压缩记录，钩子从收到事件起计数。未观察到事件时显示未知。

要使用终端版时，在目标项目目录从 PowerShell 调用安装包里的 `codex\Start-Codex.cmd`。也可以从任意项目运行 `node "<本仓库完整路径>\codex\terminal.mjs"`。它启动标准 Codex 终端界面，对自己的 App Server 使用带一次性凭据的本机回环连接，退出时结束该服务。直接双击启动器将打开本仓库。已经打开的桌面会话不会被接管。

终端调度器只检查自己服务器上从忙碌转为空闲的线程。核对最后一个已完成回合、队列和空闲状态后，调用 `thread/compact/start`。这项 API 先返回受理结果，成功与否以后续 `PostCompact` 为准。失败或结果未知时至少等 5 个新步骤且间隔满 30 秒才可能重试。该接口没有原子的“仅在空闲时压缩”条件，检查之后仍可能遇到并发操作，最终由 Codex 决定是否受理。子线程按可识别的独立 ID 计数，仅在宿主提供独立事件并允许调度时处理。

每一步是一次成功的模型请求，工具调用次数不影响计数。插件估算上下文时使用最近一次请求的输入 token 数，配合本地模型目录的可用窗口或显式窗口。缺失窗口时显示未知。这个估算可能与 Codex 原生计算有差异。默认配置值用于首次安装，`on`、`off` 和 `set` 只影响额外调度和提醒，原生回合末阈值可在 Codex 的 `model_post_turn_compact_threshold_percent` 中独立调整。

## 交接与数据

手动交接先生成一份带编号的本地预览，其中包括工作目录和精简进度摘要。预览有效期 24 小时，后续预览操作会清理过期文件。确认绑定原会话和工作目录，重复确认会被拒绝。确认后生成 Markdown。桌面端有创建会话工具时，由技能在用户确认后将同一份内容发送一次。新会话创建或发送状态不明确时先检查侧边栏，避免重复提交。

插件的计数文件不包含提示词、消息正文、工具输出或推理。手动摘要可能含项目内容，请先检查预览。设置、计数和交接文件保存在 `$CODEX_HOME/plugins/data/handoff-native-hutaodog-local/`。Windows 默认根目录为 `%USERPROFILE%\.codex`。没有自动导出聊天记录，没有写入当前项目。卸载后保留数据供用户自行处理。

## 验证

```powershell
node --test 'test/*.test.js' 'codex/test/*.test.mjs'
node --test codex/test/runtime.mjs
.\codex\statusbar\Setup.ps1 Test
```

第一条使用 Node.js 24 运行 DSH、Codex 插件和状态条数据测试。第二条使用独立临时配置、真实 Codex 运行时和本地模型替身，不使用真实对话。第三条仅适用于 Windows，编译临时程序并检查状态条的绘图、定位和窗口行为。

可选联网测试 `node codex/test/live.mjs --use-configured-provider` 会调用当前配置的模型，消耗少量额度。它在没有工具和工作区环境的临时线程里校验一次压缩前后的随机短语。详见 [本机测试记录](./CODEX-TESTS.md)。

## 卸载

按安装情况依次执行。第一条移除当前用户启动路径覆盖，只恢复本安装器管理的值。若 Codex 正在运行，完全退出后再次执行第一条可清理仍在使用的文件。

```powershell
.\codex\desktop\Setup.ps1 Remove
.\codex\statusbar\Setup.ps1 Remove
.\codex\Start-Codex.cmd uninstall
```

卸载器移除本插件及其本地市场，只在本安装器添加的 90% 配置仍保持原值时撤回该项。手动将同一项改回 90% 后，安装器无法区分来源。

## 维护

主要文件为 `plugins/handoff-native/` 下的技能、钩子和状态逻辑，以及 `codex/` 下的安装器、终端启动器、调度器和测试。`lib/thresholds.mjs` 复用原项目的纯阈值函数，测试会对照原文件及默认值。更新源码后重新执行安装命令即可。DSH 的安装与打包仍按 [原项目说明](./README.md) 操作。

依据 Codex 的 [Hooks](https://developers.openai.com/codex/hooks/)、[插件结构](https://developers.openai.com/codex/plugins/build/)、[App Server](https://developers.openai.com/codex/app-server/) 和 [配置参考](https://developers.openai.com/codex/config-reference/) 实现。沿用原项目的 [MIT 许可证](./LICENSE)。
