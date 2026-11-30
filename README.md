# 会话交接与原生压缩

基于 MIT 许可的 dsh-handoff-session 0.9.3 扩展。保留原有交接功能，增加“按阈值触发 DSH 原生压缩”开关。

## 使用

打开输入框旁的会话维护面板，切换“按阈值触发 DSH 原生压缩”。开关通过 DSH ConfigEditor 保存到本插件配置，重启后保留，多个设备读取同一 Host 配置。

- 开启：轮数达到 85、步数达到 94，或上下文达到 90% 后，在当前输出/工具完成时，于安全的下一步前边界调用 DSH 官方 `compactRegion` 请求压缩，并等待后续步骤继续当前会话；不必等整回合结束或要求用户点击继续，也不会新建会话。若达到阈值后已经没有下一步，则在 Agent 空闲时通过官方 `compactNow` 入口触发。
- 关闭：停止本插件额外发起的压缩，恢复原有交接提醒和手动交接功能。DSH 自己的自动压缩与手动 `/compact` 保持原样。
- 轮数是 `turn/start` 的会话轮数；步数按 `step/start` 累计，不是单个工具调用次数。任一阈值满足即可进入待触发状态。90% 上下文使用当前已记录会话表层的 token meter 测量；尚未写入 Session 的新输入或临时注入可能使实际下一请求更大，因此它是调度近似值，不是下一请求占用的精确上界。
- 每次官方摘要压缩成功完成后，插件轮数和步数从零重新累计，包括 DSH 自己触发或用户手动触发的成功压缩。关闭时面板恢复显示会话总计。
- 达到阈值不会打断正在执行的工具或强行终止当前回合；先等当前输出/工具完成，再在下一步前的安全边界发起压缩。压缩摘要请求仍需时间，不能承诺零延迟；若没有下一步，则等 Agent 空闲后用 `compactNow` 回退。压缩错误按实际结果显示，不应隐藏，因此 94 步不是当前回合内的硬上限。

也可以使用 `/handoff-native on`、`/handoff-native off`、`/handoff-native status`。Agent 工具 `handoff_native_mode` 使用同一 Host 操作。

## 与 DSH 原生逻辑的边界

本扩展不修改 DSH 安装文件，不改 `compaction-basic`、`command-compact`、`tool-result-pruner` 的配置，不覆盖原生压缩服务，也不改变官方摘要算法、摘要提示词、模型、上下文保留策略、原生参数或失败处理。

额外触发使用 DSH 官方 `compactRegion` 步骤前边界入口；若已无后续步骤，则回退到官方 `compactNow` 空闲入口。插件不重新实现或修改 DSH 的任何压缩策略。原生压力压缩如果先执行成功，插件会相应重置计数。

原生压缩没有可安全压缩的范围、发生错误、或当前有新任务排队时，依照官方结果处理并继续显示错误，不伪造成功，不清空对话，也不进入维护状态的重复触发循环。摘要请求本身仍需时间，不能承诺零延迟。插件卸载会向自己启动的维护请求发送取消信号。

## 配置

本包禁用旧社区交接 Host 行 `session-handoff` 和旧空闲调度行 `session-handoff-native`，插入扩展行 `session-handoff-native-continuous`，避免相同投影/工具重复注册。旧包保留，DSH 原生行保持不变。

本插件配置字段：`nativeCompactionEnabled`，以及两套彼此独立的阈值。`nativeTurnsSoft`、`nativeStepsSoft`、`nativeContextSoft` 是原生压缩的额外触发条件（默认 85 / 94 / 0.9）；`turnsSoft`、`stepsSoft`、`contextSoft` 及其 watch/urgent 仍只供原交接面板使用（默认 20 / 500 / 0.6）。两套值互不覆盖，因此关闭原生开关后交接面板仍保留自己的阈值。v1.1.0 曾把原生阈值写进交接字段，升级时会自动迁移到 `nativeTurnsSoft` 等字段；这些字段都与 DSH 原生压缩参数无关。

## 验证

运行 `node --test test/*.test.js` 和 `node --check index.js`、`node --check native-compaction.js`、`node --check client.js`。当前 28 项测试全部通过，覆盖：阈值独立性、原生压缩 helper 的 Host peer 声明、计数只由成功闭合的摘要事务重置、安全步骤边界等待 `compactRegion` 后才调用 `next()`、已取消/压缩中取消/压缩返回时取消都不派发下一步、pre-step 与 idle 共享准入不重复压缩、无安全范围与摘要失败不进入重试循环、开关持久化后新一代实例不再额外触发、两套阈值互不污染与 v1.1.0 配置迁移。

`GET /handoff-native/status` 只读返回本插件开关、阈值、官方后端名称和非敏感原生策略值，方便确认运行状态；该路由不执行压缩或修改配置。

安装后在 0.2.2-rc.5 上实测：bundle 行 `session-handoff-native-continuous` 为 `enabled/active`，`/handoff-native/status` 返回 `version 1.2.0`、`thresholds 85/94/0.9`、`nativeBackend BasicCompactionEngine`、`nativePolicy.auto=true`、`thresholdRatio=0.8`，说明原生策略未被改写。

验证范围与限制：

- 真实页面（面板开关、阈值文案、浅/深色对比度）需要浏览器会话；当前 Host 页面在未认证时返回 401，`/plugins` 组合路由同样不可匿名取到，因此没有完成真实页面检查，不能据此宣称视觉验收通过。
- 真实模型压缩（`compactRegion` 实际生成摘要并替换历史）未在本会话强制触发：本会话上下文仅约 26%，强制压缩会不可逆地改写历史。该路径的能力由运行中的官方压缩服务（`nativeBackend: BasicCompactionEngine`）与测试中注入的官方入口共同确认，mock 测试证明的是调度合同，不等于摘要质量。

## 许可与来源

运行时从 DSH Host 解析 `@deepseek-ai/dsh-compaction` 的官方 helper；它必须声明为 `peerDependency`，不能作为插件依赖复制一份。这样 profile 的运行时解析才能把链接插件的导入映射到同一份 DSH 官方实现。

原插件作者的 MIT 许可保留于 LICENSE，原图标沿用其许可素材。上游项目为 BlueOcean3214/dsh-handoff-session。本地扩展包不包含安装脚本或第三方运行依赖。
