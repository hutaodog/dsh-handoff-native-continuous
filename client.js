/**
 * Session Handoff / Native Thresholds — Client half.
 *
 * The host-owned `sessionHandoffPressure` projection supplies configuration,
 * counters and status. Native-mode changes use the direct Host command plane;
 * only a confirmed manual handoff sends a separate message to the model.
 */

window.__ModuleLoader__.load({
  id: 'dsh-handoff-native-continuous',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // DSH's Cordis context proxy throws on any service read that was not
    // declared in `inject`; optional chaining cannot catch that. `ctx.get`
    // is the supported side-channel for optional services.
    const serviceOf = (ctx, name) => {
      try {
        if (typeof ctx.get === 'function') return ctx.get(name)
      } catch {}
      try {
        return ctx[name]
      } catch {
        return undefined
      }
    }

    const PROJECTION_KEY = 'sessionHandoffPressure'
    const REQUEST_TIMEOUT_MS = 15000

    // BEGIN CLIENT ACTION HELPERS — no React, DOM, or composer dependencies.
    function resolveHandoffPrompt(template, { context, turn, step, level, modeInstruction = '' }) {
      const prompt = template
        .replaceAll('{pct}', context)
        .replaceAll('{turn}', String(turn))
        .replaceAll('{step}', String(step))
        .replaceAll('{level}', level)
      return modeInstruction === '' ? prompt : `${prompt}\n\n${modeInstruction}`
    }

    function withRequestTimeout(run, timeoutText, timeoutMs = REQUEST_TIMEOUT_MS) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(timeoutText)), timeoutMs)
        Promise.resolve().then(run).then(
          (value) => { clearTimeout(timer); resolve(value) },
          (error) => { clearTimeout(timer); reject(error) },
        )
      })
    }

    async function submitHandoffRequest(remote, preview, sessionId, messages, timeoutMs = REQUEST_TIMEOUT_MS) {
      if (typeof remote?.session?.prompt !== 'function') throw new Error(messages.unavailable)
      const reply = await withRequestTimeout(() => remote.session.prompt({
        requestId: preview.requestId,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: preview.prompt }],
      }), messages.timeout, timeoutMs)
      if (reply?.ok !== true) {
        throw new Error(typeof reply?.error?.message === 'string' ? reply.error.message : messages.invalid)
      }
      if (reply.value?.accepted !== true) throw new Error(messages.invalid)
      return reply.value
    }
    // END CLIENT ACTION HELPERS

    const DICT = {
      zh: {
        title: '会话交接',
        subtitle: '长会话的健康检查',
        health: '健康',
        watch: '留意',
        recommended: '建议交接',
        urgent: '尽快交接',
        healthDesc: '会话还年轻，继续干活就好。',
        watchDesc: '上下文开始变长，留一个干净的检查点。',
        recommendedDesc: '现在适合在下一个检查点交接，避免后半程开始漏细节。',
        urgentDesc: '上下文已经很重，建议尽快收尾当前动作并交接。',
        context: '上下文',
        turns: '轮数',
        steps: '步数',
        mode: '下个会话模式',
        modeInherit: '继承当前模式',
        modeHint: '新会话用这个模式启动',
        modeBroken: '（不可用）',
        modeDefault: '默认',
        modePrompt: '下个会话模式：{name}（agentPreset: "{id}"）。请在调用 session_handoff 时把 agentPreset 设为 "{id}"。',
        threshold: '建议阈值',
        step1: '写入交接文档',
        step2: '开启新会话',
        step3: '自动继续工作',
        later: '稍后',
        now: '现在交接',
        early: '提前交接',
        handoff: '交接中…',
        done: '已交接',
        doneDesc: '本会话已完成交接，新会话已就绪。',
        openNew: '打开新会话',
        autoOpened: '已自动切换到新会话',
        sent: '已发送交接指令',
        noData: '等待会话数据…',
        open: '查看',
        close: '关闭',
        aria: '会话交接状态',
        note: '先预览交接指令，确认后单独发送给模型；输入框中的草稿、引用和附件会保留。',
        unavailable: 'Host 会话消息服务不可用，当前无法发送交接请求。',
        previewTitle: '确认手动交接',
        previewNote: '以下指令会请求模型在安全检查点创建新会话。这不是原生压缩操作；输入框内容不会发送或覆盖。',
        previewSourceDefault: '提示词来源：内置默认文案',
        previewSourceCustom: '提示词来源：此设备保存的自定义文案',
        previewSourceConfig: '提示词来源：Host 插件配置',
        previewBack: '返回',
        handoffConfirm: '发送交接请求（新会话）',
        handoffSending: '正在提交交接请求…',
        handoffAccepted: '交接请求已受理；模型会先检查是否适合交接。',
        handoffSendFailed: '交接请求未确认：{reason}',
        handoffInvalidResult: 'Host 未确认交接请求已受理。',
        handoffTimeout: '等待 Host 受理超时，结果未知。请先检查会话消息或队列；不要重复发送。',
        handoffIdentityUnavailable: '浏览器无法生成请求标识，当前无法发送交接请求。',
        openNewFailed: '无法打开新会话：{reason}',
        handoffPrompt: '当前会话压力等级：{level}（上下文 {pct}，{turn} 轮，{step} 步）。请现在执行会话交接：先判断当前是否处于可安全停下的检查点；如果是，就写一份完整交接文档并调用 session_handoff 开启新会话；如果不是，请说明还差哪一步，完成后再交接。',
        promptTitle: '交接提示词',
        promptEdit: '编辑',
        promptCollapse: '收起',
        promptHint: '可用占位符：{level} 当前等级、{pct} 上下文占比、{turn} 轮数、{step} 步数。留空则用默认文案。',
        promptSourceDefault: '当前使用内置默认文案，点「编辑」可以改。',
        promptSourceCustom: '当前使用你自定义的文案（只保存在这台设备）。',
        promptSourceConfig: '当前使用插件配置里的文案，点「编辑」可在这台设备上覆盖。',
        promptSave: '保存',
        promptReset: '恢复默认',
        nativeTitle: '原生压缩',
        nativeSubtitle: '按阈值继续当前会话',
        nativeSwitch: '按阈值触发 DSH 原生压缩',
        nativeOn: '已开启',
        nativeOff: '已关闭',
        nativeSaving: '保存中…',
        nativeConfirming: '保存中，等待 Host 确认…',
        nativeSaved: '已保存',
        nativeSaveFailed: '保存失败：{reason}',
        nativeProjectionTimeout: 'Host 投影尚未确认设置，请稍后重试。当前开关仍显示 Host 实际状态。',
        nativeRequestTimeout: 'Host 保存请求超时，结果尚未确认。当前开关仍显示 Host 实际状态。',
        nativeRemoteUnavailable: '当前无法连接 Host 命令服务。',
        nativeSettingsUnavailable: 'Host 设置服务不可用，当前无法保存开关。',
        nativeCommandUnavailable: 'Host 未提供 /handoff-native 命令。',
        nativeInvalidResult: 'Host 未返回有效的保存结果。',
        nativeWaiting: '等待 Host 提供原生压缩设置…',
        nativeUnavailable: '原生压缩暂不可用',
        nativeIdle: '等待达到压缩阈值',
        nativeDue: '已达阈值，等待当前输出/工具结束，在下一步前压缩并继续',
        nativeRunning: '原生压缩中…',
        nativeCompleted: '原生压缩已完成',
        nativeError: '原生压缩失败',
        nativeSkipped: '本次压缩已跳过',
        nativeDesc: '达到任一阈值后，由插件请求DSH官方压缩；不新建会话。关闭仅停止额外触发，DSH原生自动压缩照常',
        nativeThresholds: '触发阈值：{turns} 轮 / {steps} 步 / {context} 上下文（任一达到后，等待当前输出/工具结束，在下一步前压缩并继续）',
        nativeThresholdsPending: '触发阈值：等待 Host 提供当前生效值…',
        nativeContextNote: '上下文占比按当前已记录的会话测量，尚在发送中的新输入不在其中，因此 90% 是调度近似值。',
        nativeThreshold: '触发阈值',
        nativeCounts: '轮数与步数：自上次成功原生压缩以来',
        nativeNoCompaction: '尚无成功原生压缩，当前从本会话开始计数。',
        nativeCompactions: '本会话已原生压缩 {count} 次',
        nativeLastCompaction: '上次成功：{time}',
        manualHandoff: '手动交接',
        manualHandoffPending: '手动交接中…',
        manualHandoffDone: '手动交接已完成',
        manualHandoffNote: '点击「手动交接」先预览，确认后才向模型发送新会话交接请求。',
      },
      en: {
        title: 'Session handoff',
        subtitle: 'A health check for long conversations',
        health: 'Healthy',
        watch: 'Watch',
        recommended: 'Handoff recommended',
        urgent: 'Handoff soon',
        healthDesc: 'This conversation is still young. Keep working.',
        watchDesc: 'Context is growing. Keep the next clean checkpoint in mind.',
        recommendedDesc: 'A good moment to hand off at the next checkpoint, before details start slipping.',
        urgentDesc: 'Context is heavy. Wrap up the current atomic step and hand off soon.',
        context: 'Context',
        turns: 'Turns',
        steps: 'Steps',
        mode: 'Next session mode',
        modeInherit: 'Inherit current mode',
        modeHint: 'The fresh session starts with this mode',
        modeBroken: ' (unavailable)',
        modeDefault: 'default',
        modePrompt: 'Next session mode: {name} (agentPreset: "{id}"). When calling session_handoff, set agentPreset to "{id}".',
        threshold: 'Suggested at',
        step1: 'Write the handoff',
        step2: 'Open a fresh session',
        step3: 'Continue automatically',
        later: 'Later',
        now: 'Hand off now',
        early: 'Hand off early',
        handoff: 'Handing off…',
        done: 'Handed off',
        doneDesc: 'This conversation handed off and the new session is ready.',
        openNew: 'Open new session',
        autoOpened: 'Switched to the new session',
        sent: 'Handoff request sent',
        noData: 'Waiting for session data…',
        open: 'Details',
        close: 'Close',
        aria: 'Session handoff status',
        note: 'Preview the handoff instruction, then confirm to send it separately. Composer drafts, references, and attachments are preserved.',
        unavailable: 'The Host session message service is unavailable; the handoff request cannot be sent.',
        previewTitle: 'Confirm manual handoff',
        previewNote: 'This instruction asks the model to create a new session at a safe checkpoint. It does not run native compaction; composer content is neither sent nor replaced.',
        previewSourceDefault: 'Instruction source: built-in wording',
        previewSourceCustom: 'Instruction source: custom wording saved on this device',
        previewSourceConfig: 'Instruction source: Host plugin config',
        previewBack: 'Back',
        handoffConfirm: 'Send handoff request (new session)',
        handoffSending: 'Submitting handoff request…',
        handoffAccepted: 'Handoff request accepted; the model will first check whether it is safe to hand off.',
        handoffSendFailed: 'Handoff request unconfirmed: {reason}',
        handoffInvalidResult: 'The Host has not confirmed acceptance of the handoff request.',
        handoffTimeout: 'Timed out waiting for Host acceptance; the outcome is unknown. Check the conversation or queue before sending again.',
        handoffIdentityUnavailable: 'The browser cannot create a request identity; the handoff request cannot be sent.',
        openNewFailed: 'Could not open the new session: {reason}',
        handoffPrompt: 'Current session pressure: {level} (context {pct}, {turn} turns, {step} steps). Please perform the session handoff now: first decide whether this is a safe checkpoint. If it is, write a complete handoff and call session_handoff to open a fresh session. If not, state exactly what remains, finish it, then hand off.',
        promptTitle: 'Handoff instruction',
        promptEdit: 'Edit',
        promptCollapse: 'Close',
        promptHint: 'Placeholders: {level}, {pct}, {turn}, {step}. Leave it empty to use the built-in wording.',
        promptSourceDefault: 'Using the built-in wording. Edit it to make the request your own.',
        promptSourceCustom: 'Using your custom wording (saved on this device only).',
        promptSourceConfig: 'Using the wording from the plugin config. Edit it to override on this device.',
        promptSave: 'Save',
        promptReset: 'Reset',
        nativeTitle: 'Native compaction',
        nativeSubtitle: 'Continue this session at the thresholds',
        nativeSwitch: 'Trigger DSH native compaction at thresholds',
        nativeOn: 'On',
        nativeOff: 'Off',
        nativeSaving: 'Saving…',
        nativeConfirming: 'Saving; waiting for Host confirmation…',
        nativeSaved: 'Saved',
        nativeSaveFailed: 'Save failed: {reason}',
        nativeProjectionTimeout: 'The Host projection has not confirmed the setting. Please retry later. The switch still shows the Host state.',
        nativeRequestTimeout: 'The Host save request timed out; the result is unconfirmed. The switch still shows the Host state.',
        nativeRemoteUnavailable: 'The Host command service is unavailable.',
        nativeSettingsUnavailable: 'Host settings are unavailable; this switch cannot be saved.',
        nativeCommandUnavailable: 'The Host does not provide /handoff-native.',
        nativeInvalidResult: 'The Host did not return a valid save result.',
        nativeWaiting: 'Waiting for native compaction settings from the Host…',
        nativeUnavailable: 'Native compaction is unavailable',
        nativeIdle: 'Waiting for a compaction threshold',
        nativeDue: 'Threshold reached; waiting for the current output/tool to finish, then compacting before the next step and continuing',
        nativeRunning: 'Native compaction running…',
        nativeCompleted: 'Native compaction completed',
        nativeError: 'Native compaction failed',
        nativeSkipped: 'This compaction attempt was skipped',
        nativeDesc: 'At any threshold, the plugin requests official DSH compaction in the same session. Turning this off only stops extra triggers; DSH automatic compaction continues as usual.',
        nativeThresholds: 'At any of {turns} turns / {steps} steps / {context} context, wait for the current output/tool to finish, then compact before the next step and continue.',
        nativeThresholdsPending: 'Trigger thresholds: waiting for the Host to publish the effective values…',
        nativeContextNote: 'Context share is measured on the recorded conversation; input still in flight is not counted, so the context threshold is an approximation.',
        nativeThreshold: 'Trigger threshold',
        nativeCounts: 'Turns and steps since the last successful native compaction',
        nativeNoCompaction: 'No successful native compaction yet; counting from the start of this session.',
        nativeCompactions: '{count} native compactions in this session',
        nativeLastCompaction: 'Last success: {time}',
        manualHandoff: 'Manual handoff',
        manualHandoffPending: 'Manual handoff in progress…',
        manualHandoffDone: 'Manual handoff completed',
        manualHandoffNote: 'Manual handoff opens a preview; only confirmation sends the request for a new session to the model.',
      },
    }

    // Level colors must stay readable on both themes. Do not use
    // --dsw-alias-brand-primary here: in the DSH palette it maps to
    // neutral-bluish-1000 (near black), so the "watch" dot rendered black.
    // --dsw-static-blue-500 is a raw palette color and is re-declared per theme.
    const LEVEL_COLOR = {
      low: 'var(--dsw-alias-state-success-primary, #16a34a)',
      watch: 'var(--dsw-static-blue-500, #3b82f6)',
      recommended: 'var(--dsw-alias-state-warn-primary, #d97706)',
      urgent: 'var(--dsw-alias-state-error-primary, #dc2626)',
    }

    const LEVEL_RANK = { low: 0, watch: 1, recommended: 2, urgent: 3 }

    // Module-level so returning to the old Session does not bounce the user
    // into the new one again (the component remounts when the view changes).
    const autoOpenedSessions = new Set()

    // The customised "hand off now" instruction is a Client-side preference, so
    // it lives in this browser rather than in the Host config. A Host config
    // value (`handoffPrompt`) still acts as the default every device starts
    // from; saving an empty editor clears the local override.
    const PROMPT_STORAGE_KEY = 'dsh-handoff-session.handoffPrompt'
    const PROMPT_MAX_CHARS = 4000

    function readStoredPrompt() {
      try {
        const api = globalThis.localStorage
        if (api === undefined || api === null) return ''
        const value = api.getItem(PROMPT_STORAGE_KEY)
        return typeof value === 'string' ? value : ''
      } catch {
        return ''
      }
    }

    function writeStoredPrompt(value) {
      try {
        const api = globalThis.localStorage
        if (api === undefined || api === null) return
        if (value === '') api.removeItem(PROMPT_STORAGE_KEY)
        else api.setItem(PROMPT_STORAGE_KEY, value)
      } catch {
        // A refused storage write must not break the button; the current
        // React state still carries the wording for this Session.
      }
    }

    function levelOf(value, watch, soft, urgent) {
      if (value >= urgent) return 'urgent'
      if (value >= soft) return 'recommended'
      if (value >= watch) return 'watch'
      return 'low'
    }

    function pct(value) {
      return `${Math.round(value * 100)}%`
    }

    function metricValue(id, metric, view) {
      if (id === 'context') {
        return {
          value: Number(view.ratio) || 0,
          display: pct(Number(view.ratio) || 0),
          soft: Number(metric.soft) || 0,
          urgent: Number(metric.urgent) || 1,
          softDisplay: pct(Number(metric.soft) || 0),
        }
      }
      return {
        value: Number(metric.value) || 0,
        display: String(Math.round(Number(metric.value) || 0)),
        soft: Number(metric.soft) || 0,
        urgent: Number(metric.urgent) || 1,
        softDisplay: String(Math.round(Number(metric.soft) || 0)),
      }
    }

    function levelLabel(t, level) {
      if (level === 'urgent') return t('urgent')
      if (level === 'recommended') return t('recommended')
      if (level === 'watch') return t('watch')
      return t('health')
    }

    function levelDesc(t, level) {
      if (level === 'urgent') return t('urgentDesc')
      if (level === 'recommended') return t('recommendedDesc')
      if (level === 'watch') return t('watchDesc')
      return t('healthDesc')
    }

    function MetricBar({ id, metric, view, t, nativeEnabled }) {
      const info = metricValue(id, metric, view)
      const ratio = Math.max(0, Math.min(1, info.value / (info.urgent || 1)))
      const softRatio = Math.max(0, Math.min(1, info.soft / (info.urgent || 1)))
      const color = LEVEL_COLOR[metric.level] ?? LEVEL_COLOR.low
      const label = id === 'turns' ? t('turns') : id === 'steps' ? t('steps') : t('context')
      return h(
        'div',
        { className: 'dsh-handoff-metric' },
        h(
          'div',
          { className: 'dsh-handoff-metric-head' },
          h('span', { className: 'dsh-handoff-metric-label' }, label),
          h(
            'span',
            { className: 'dsh-handoff-metric-value' },
            h('strong', null, info.display),
            h('span', { className: 'dsh-handoff-metric-soft' }, ` / ${info.softDisplay}`),
          ),
        ),
        h(
          'div',
          { className: 'dsh-handoff-track' },
          h('span', {
            className: 'dsh-handoff-fill',
            style: { width: `${Math.round(ratio * 100)}%`, background: color },
          }),
          h('span', {
            className: 'dsh-handoff-marker',
            style: { left: `${Math.round(softRatio * 100)}%` },
            title: `${t(nativeEnabled ? 'nativeThreshold' : 'threshold')} ${info.softDisplay}`,
          }),
        ),
      )
    }

    function HandoffStrip(props) {
      const { useProjection, sessionId, t, getUiWorkspace, getSessions, getRemote, executeNativeMode } = props
      const view = useProjection(PROJECTION_KEY)
      const native = view?.nativeCompaction
      // The Host projection is authoritative; never optimistically flip this.
      const nativeEnabled = native?.enabled === true
      const nativeEnabledRef = React.useRef(nativeEnabled)
      nativeEnabledRef.current = nativeEnabled
      const [nativeSave, setNativeSave] = React.useState({ status: 'idle', target: null, text: '' })
      const nativeRequestRef = React.useRef(null)
      const [open, setOpen] = React.useState(false)
      const [sent, setSent] = React.useState(false)
      const [preset, setPreset] = React.useState('')
      const [editing, setEditing] = React.useState(false)
      const [draftPrompt, setDraftPrompt] = React.useState('')
      const [customPrompt, setCustomPrompt] = React.useState(readStoredPrompt())
      const [preview, setPreview] = React.useState(null)
      const [handoffSend, setHandoffSend] = React.useState({ status: 'idle', text: '' })
      const handoffRequestRef = React.useRef(null)
      const rootRef = React.useRef(null)
      const triggerRef = React.useRef(null)
      const closeButtonRef = React.useRef(null)
      const primaryButtonRef = React.useRef(null)
      const previewRef = React.useRef(null)
      const panelId = `dsh-handoff-panel-${sessionId}`
      const previewId = `dsh-handoff-preview-${sessionId}`
      const closePanel = React.useCallback((restoreFocus = true) => {
        const active = document.activeElement
        const shouldRestore = restoreFocus && (rootRef.current?.contains(active) || active === document.body)
        setOpen(false)
        // A late RPC must not take focus from a control chosen outside the panel.
        if (shouldRestore) triggerRef.current?.focus()
      }, [])

      React.useEffect(() => () => {
        nativeRequestRef.current = null
        handoffRequestRef.current = null
      }, [sessionId])

      React.useEffect(() => {
        if (open) closeButtonRef.current?.focus()
      }, [open])

      React.useEffect(() => {
        if (open && preview !== null) previewRef.current?.focus()
      }, [open, preview])

      React.useEffect(() => {
        if (nativeSave.status === 'success' && nativeEnabled !== nativeSave.target) {
          setNativeSave({ status: 'idle', target: null, text: '' })
          return undefined
        }
        if (nativeSave.status !== 'confirming') return undefined
        if (nativeEnabled === nativeSave.target) {
          nativeRequestRef.current = null
          setNativeSave({ ...nativeSave, status: 'success' })
          return undefined
        }
        const request = nativeRequestRef.current
        const timer = setTimeout(() => {
          if (nativeRequestRef.current !== request) return
          nativeRequestRef.current = null
          setNativeSave({ status: 'error', target: null, text: t('nativeProjectionTimeout') })
        }, 10000)
        return () => clearTimeout(timer)
      }, [nativeEnabled, nativeSave, t])

      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          if (editing === true) {
            setEditing(false)
            primaryButtonRef.current?.focus()
            return
          }
          closePanel()
        }
        const onDown = (event) => {
          // Outside clicks keep focus on the user's newly chosen control.
          if (rootRef.current !== null && !rootRef.current.contains(event.target)) closePanel(false)
        }
        document.addEventListener('keydown', onKey)
        document.addEventListener('mousedown', onDown)
        return () => {
          document.removeEventListener('keydown', onKey)
          document.removeEventListener('mousedown', onDown)
        }
      }, [closePanel, editing, open])

      React.useEffect(() => {
        if (nativeEnabled) return undefined
        const id = view?.newSessionId
        if (typeof id !== 'string' || id === '') return undefined
        if (view?.autoOpenNewSession === false) return undefined
        const api = getUiWorkspace?.()
        if (typeof api?.openSession !== 'function') return undefined
        const key = `${String(sessionId)}:${id}`
        if (autoOpenedSessions.has(key)) return undefined
        let cancelled = false
        // A mode change cancels navigation, including a delayed refresh retry.
        const timer = setTimeout(() => {
          if (cancelled || nativeEnabledRef.current || autoOpenedSessions.has(key)) return
          try {
            api.openSession(id)
            autoOpenedSessions.add(key)
          } catch {
            Promise.resolve(getSessions?.()?.refresh?.())
              .then(() => {
                if (cancelled || nativeEnabledRef.current || autoOpenedSessions.has(key)) return
                api.openSession(id)
                autoOpenedSessions.add(key)
              })
              .catch(() => {})
          }
        }, 350)
        return () => {
          cancelled = true
          clearTimeout(timer)
        }
      }, [getSessions, getUiWorkspace, nativeEnabled, sessionId, view?.newSessionId, view?.autoOpenNewSession])

      React.useEffect(() => {
        if (!sent || view?.handoffPending === true || view?.handoffSucceeded === true) return undefined
        const timer = setTimeout(() => setSent(false), 8000)
        return () => clearTimeout(timer)
      }, [sent, view?.handoffPending, view?.handoffSucceeded])

      const level = view?.level ?? 'low'
      const ratio = Number(view?.ratio) || 0
      const turn = Number(view?.turn) || 0
      const step = Number(view?.step) || 0
      const presets = Array.isArray(view?.presets)
        ? view.presets.filter((row) => row !== null && typeof row === 'object' && typeof row.id === 'string' && row.id !== '')
        : []
      const succeeded = view?.handoffSucceeded === true
      const pending = view?.handoffPending === true || sent
      const nativeStatusKey = native?.available !== true ? 'nativeUnavailable'
        : native.status === 'running' ? 'nativeRunning'
          : native.status === 'error' ? 'nativeError'
            : native.status === 'skipped' ? 'nativeSkipped'
              : native.due === true ? 'nativeDue'
                : native.status === 'completed' ? 'nativeCompleted' : 'nativeIdle'
      const accent = nativeEnabled
        ? native?.available !== true || native.status === 'error' ? LEVEL_COLOR.urgent
          : native.status === 'running' ? LEVEL_COLOR.watch : LEVEL_COLOR[level] ?? LEVEL_COLOR.low
        : succeeded ? LEVEL_COLOR.low : LEVEL_COLOR[level] ?? LEVEL_COLOR.low
      const canOpen = succeeded && typeof view?.newSessionId === 'string' && view.newSessionId !== ''
      const panelTitle = nativeEnabled ? t('nativeTitle') : t('title')
      const handoffBusy = handoffSend.status === 'sending'
      const statusLabel = nativeEnabled ? t(nativeStatusKey) : succeeded ? t('done')
        : handoffBusy ? t('handoffSending') : pending ? t('handoff') : levelLabel(t, level)
      const pipLevel = nativeEnabled ? native?.status === 'running' ? 'pending' : level : succeeded ? 'done' : pending ? 'pending' : level
      const pipColor = nativeEnabled ? accent : succeeded ? LEVEL_COLOR.low : pending ? LEVEL_COLOR.recommended : LEVEL_COLOR[level] ?? LEVEL_COLOR.low
      const remote = getRemote?.()
      const commandAvailable = typeof remote?.commands?.execute === 'function'
      const handoffAvailable = typeof remote?.session?.prompt === 'function'
        && typeof globalThis.crypto?.randomUUID === 'function'
      const handoffUnavailable = typeof remote?.session?.prompt !== 'function' ? t('unavailable')
        : typeof globalThis.crypto?.randomUUID !== 'function' ? t('handoffIdentityUnavailable') : ''
      const nativeBusy = nativeSave.status === 'saving' || nativeSave.status === 'confirming'
      const nativeCanToggle = typeof native?.enabled === 'boolean' && native.settingsAvailable === true
        && commandAvailable && typeof executeNativeMode === 'function' && (nativeEnabled || native.available === true)
      const nativeUnavailable = typeof native?.enabled !== 'boolean' ? t('nativeWaiting')
        : native.settingsAvailable !== true ? t('nativeSettingsUnavailable')
          : !commandAvailable || typeof executeNativeMode !== 'function' ? t('nativeRemoteUnavailable')
            : native.available !== true ? native.unavailableReason || t('nativeUnavailable') : ''
      const nativeFeedback = nativeSave.status === 'saving' ? t('nativeSaving')
        : nativeSave.status === 'confirming' ? t('nativeConfirming')
          : nativeSave.status === 'error' ? t('nativeSaveFailed').replace('{reason}', nativeSave.text)
            : nativeSave.status === 'success' ? `${t('nativeSaved')}${nativeSave.text ? ` · ${nativeSave.text}` : ''}` : ''

      const toggleNativeMode = React.useCallback(async () => {
        if (!nativeCanToggle || nativeRequestRef.current !== null) return
        const request = { enabled: !nativeEnabled }
        nativeRequestRef.current = request
        setNativeSave({ status: 'saving', target: request.enabled, text: '' })
        try {
          const execution = await withRequestTimeout(
            () => executeNativeMode(request.enabled), t('nativeRequestTimeout'),
          )
          if (nativeRequestRef.current !== request) return
          const result = execution?.result
          if (result?.kind !== 'success') {
            throw new Error(typeof result?.text === 'string' && result.text !== '' ? result.text : t('nativeInvalidResult'))
          }
          // A success response alone does not confirm the stored setting.
          setNativeSave({ status: 'confirming', target: request.enabled, text: result.text ?? '' })
        } catch (error) {
          if (nativeRequestRef.current !== request) return
          nativeRequestRef.current = null
          setNativeSave({ status: 'error', target: null, text: error instanceof Error ? error.message : String(error) })
        }
      }, [executeNativeMode, nativeCanToggle, nativeEnabled, t])

      // Prompt resolution order: this device's saved edit, then the Host config
      // (`handoffPrompt` on the projection), then the built-in wording.
      const configuredPrompt = typeof view?.handoffPrompt === 'string' ? view.handoffPrompt.trim() : ''
      const builtinPrompt = t('handoffPrompt')
      const defaultPrompt = configuredPrompt !== '' ? configuredPrompt : builtinPrompt
      const activePrompt = customPrompt.trim() !== '' ? customPrompt : defaultPrompt
      const promptSource = customPrompt.trim() !== ''
        ? t('promptSourceCustom')
        : configuredPrompt !== ''
          ? t('promptSourceConfig')
          : t('promptSourceDefault')

      const beginEditPrompt = React.useCallback(() => {
        setDraftPrompt(activePrompt)
        setEditing(true)
      }, [activePrompt])

      const savePrompt = React.useCallback(() => {
        const next = draftPrompt.trim().slice(0, PROMPT_MAX_CHARS)
        setCustomPrompt(next)
        writeStoredPrompt(next)
        setEditing(false)
      }, [draftPrompt])

      const resetPrompt = React.useCallback(() => {
        setCustomPrompt('')
        writeStoredPrompt('')
        setDraftPrompt(defaultPrompt)
      }, [defaultPrompt])

      const beginHandoffPreview = React.useCallback(() => {
        if (!handoffAvailable || succeeded || pending || handoffRequestRef.current !== null) return
        try {
          const chosen = presets.find((row) => row.id === preset)
          const modeInstruction = !nativeEnabled && chosen !== undefined && chosen.broken !== true
            ? t('modePrompt').replace('{name}', chosen.name ?? chosen.id).replaceAll('{id}', chosen.id) : ''
          const prompt = resolveHandoffPrompt(activePrompt, {
            context: pct(ratio), turn, step, level: levelLabel(t, level), modeInstruction,
          })
          // Freeze the exact text and source being confirmed. Live counters,
          // mode changes and later config updates cannot rewrite this preview.
          setPreview(Object.freeze({
            prompt,
            source: t(customPrompt.trim() !== '' ? 'previewSourceCustom'
              : configuredPrompt !== '' ? 'previewSourceConfig' : 'previewSourceDefault'),
            requestId: globalThis.crypto.randomUUID(),
          }))
          setHandoffSend({ status: 'idle', text: '' })
        } catch (error) {
          setHandoffSend({ status: 'error', text: error instanceof Error ? error.message : String(error) })
        }
      }, [activePrompt, configuredPrompt, customPrompt, handoffAvailable, level, nativeEnabled, pending, preset, presets, ratio, step, succeeded, t, turn])

      const confirmHandoff = React.useCallback(async () => {
        if (preview === null || succeeded || pending || handoffRequestRef.current !== null) return
        const request = preview
        handoffRequestRef.current = request
        setHandoffSend({ status: 'sending', text: '' })
        try {
          await submitHandoffRequest(getRemote?.(), request, sessionId, {
            unavailable: t('unavailable'), timeout: t('handoffTimeout'), invalid: t('handoffInvalidResult'),
          })
          if (handoffRequestRef.current !== request) return
          handoffRequestRef.current = null
          setSent(true)
          setPreview(null)
          setHandoffSend({ status: 'accepted', text: t('handoffAccepted') })
          closePanel()
        } catch (error) {
          if (handoffRequestRef.current !== request) return
          handoffRequestRef.current = null
          setHandoffSend({ status: 'error', text: error instanceof Error ? error.message : String(error) })
        }
      }, [closePanel, getRemote, pending, preview, sessionId, succeeded, t])

      const openNewSession = React.useCallback(() => {
        const id = view?.newSessionId
        if (typeof id !== 'string' || id === '') return
        const api = getUiWorkspace?.()
        if (typeof api?.openSession !== 'function') {
          setHandoffSend({ status: 'error', text: t('openNewFailed').replace('{reason}', t('unavailable')) })
          return
        }
        try {
          api.openSession(id)
        } catch {
          Promise.resolve(getSessions?.()?.refresh?.())
            .then(() => api.openSession(id))
            .catch((error) => setHandoffSend({
              status: 'error', text: t('openNewFailed').replace('{reason}', String(error?.message ?? error)),
            }))
        }
      }, [getSessions, getUiWorkspace, t, view?.newSessionId])

      if (view === undefined || view === null) {
        return h(
          'div',
          { className: 'dsh-handoff-root', 'data-session-id': sessionId },
          h('style', { key: 'dsh-handoff-styles' }, styles),
          h(
            'div',
            { className: 'dsh-handoff-bar dsh-handoff-bar-muted', title: t('noData') },
            h('span', { className: 'dsh-handoff-pip dsh-handoff-pip-muted', 'aria-hidden': 'true' }),
            h('span', { className: 'dsh-handoff-title' }, t('title')),
          ),
        )
      }

      return h(
        'div',
        { className: 'dsh-handoff-root', 'data-session-id': sessionId, ref: rootRef },
        h('style', { key: 'dsh-handoff-styles' }, styles),
        h('span', { className: 'dsh-handoff-sr-only', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
          `${panelTitle} · ${statusLabel}${handoffSend.status === 'sending' ? ` · ${t('handoffSending')}`
            : !succeeded && handoffSend.text ? ` · ${handoffSend.text}` : ''}`),
        open &&
          h(
            'div',
            {
              id: panelId,
              className: 'dsh-handoff-pop',
              role: 'dialog',
              'aria-modal': 'false',
              'aria-label': nativeEnabled ? t('nativeTitle') : t('aria'),
              style: { '--handoff-accent': accent },
            },
            h(
              'div',
              { className: 'dsh-handoff-pop-head' },
              h(
                'div',
                { className: 'dsh-handoff-pop-title' },
                h('strong', null, panelTitle),
                h('span', null, t(nativeEnabled ? 'nativeSubtitle' : 'subtitle')),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-handoff-icon-button',
                  ref: closeButtonRef,
                  'aria-label': t('close'),
                  onClick: () => closePanel(),
                },
                '×',
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-handoff-native-switch',
                role: 'switch',
                'aria-label': t('nativeSwitch'),
                'aria-checked': nativeEnabled,
                'aria-busy': nativeBusy,
                'aria-describedby': nativeFeedback || nativeUnavailable ? `dsh-handoff-native-feedback-${sessionId}` : undefined,
                disabled: nativeBusy || !nativeCanToggle,
                onClick: toggleNativeMode,
              },
              h('span', null, t('nativeSwitch')),
              h('span', { className: 'dsh-handoff-native-switch-state' }, t(nativeEnabled ? 'nativeOn' : 'nativeOff')),
            ),
            (nativeFeedback || nativeUnavailable) && h(
              'p',
              {
                id: `dsh-handoff-native-feedback-${sessionId}`,
                className: 'dsh-handoff-native-feedback',
                'data-error': nativeSave.status === 'error' ? 'true' : 'false',
                role: nativeSave.status === 'error' ? 'alert' : 'status',
              },
              nativeFeedback || nativeUnavailable,
            ),
            h(
              'div',
              { className: 'dsh-handoff-status', style: { background: `color-mix(in srgb, ${accent} 9%, transparent)`, borderColor: `color-mix(in srgb, ${accent} 22%, transparent)` } },
              h('span', { className: 'dsh-handoff-dot', style: { background: accent } }),
              h(
                'div',
                { className: 'dsh-handoff-status-copy' },
                h('strong', { style: { color: accent } }, statusLabel),
                h('p', null, nativeEnabled ? t('nativeDesc') : succeeded ? t('doneDesc') : levelDesc(t, level)),
                nativeEnabled && h('p', null,
                  native.thresholds === undefined || native.thresholds === null
                    // Never invent thresholds: a missing projection value means the
                    // Host has not published them yet, not that 85/94/90 apply.
                    ? t('nativeThresholdsPending')
                    : t('nativeThresholds')
                      .replace('{turns}', String(native.thresholds.turns))
                      .replace('{steps}', String(native.thresholds.steps))
                      .replace('{context}', pct(Number(native.thresholds.context))),
                ),
                nativeEnabled && h('p', null, t('nativeContextNote')),
                nativeEnabled && (native.message || nativeUnavailable) && h('p', null, native.message || nativeUnavailable),
                nativeEnabled && h('p', null, t('nativeCounts')),
                nativeEnabled && h('p', null,
                  t('nativeCompactions').replace('{count}', String(native.compactions)),
                  ' · ',
                  Number.isFinite(native.lastCompactionAt)
                    ? t('nativeLastCompaction').replace('{time}', new Date(native.lastCompactionAt).toLocaleString())
                    : t('nativeNoCompaction'),
                ),
              ),
            ),
            h(
              'div',
              { className: 'dsh-handoff-metrics' },
              ...(Array.isArray(view.metrics) ? view.metrics : []).map((metric) =>
                h(MetricBar, { key: metric.id, id: metric.id, metric, view, t, nativeEnabled }),
              ),
            ),
            !nativeEnabled && presets.length > 0 &&
              h(
                'div',
                { className: 'dsh-handoff-mode' },
                h(
                  'label',
                  { className: 'dsh-handoff-mode-label' },
                  t('mode'),
                  h(
                    'select',
                    {
                      className: 'dsh-handoff-mode-select',
                      value: preset,
                      onChange: (event) => setPreset(event.target.value),
                    },
                    h('option', { value: '' }, t('modeInherit')),
                    ...presets.map((row) =>
                      h(
                        'option',
                        { key: row.id, value: row.id, disabled: row.broken === true },
                        `${row.name ?? row.id}${row.isDefault === true ? ` · ${t('modeDefault')}` : ''}${row.broken === true ? t('modeBroken') : ''}`,
                      ),
                    ),
                  ),
                ),
                h('span', { className: 'dsh-handoff-mode-hint' }, t('modeHint')),
              ),
            !nativeEnabled && h(
              'div',
              { className: 'dsh-handoff-prompt' },
              h(
                'div',
                { className: 'dsh-handoff-prompt-head' },
                h('strong', null, t('promptTitle')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-handoff-link',
                    onClick: editing ? () => setEditing(false) : beginEditPrompt,
                  },
                  editing ? t('promptCollapse') : t('promptEdit'),
                ),
              ),
              editing
                ? h(
                    'div',
                    { className: 'dsh-handoff-prompt-editor' },
                    h('textarea', {
                      className: 'dsh-handoff-prompt-input',
                      value: draftPrompt,
                      rows: 6,
                      maxLength: PROMPT_MAX_CHARS,
                      placeholder: defaultPrompt,
                      'aria-label': t('promptTitle'),
                      onChange: (event) => setDraftPrompt(event.target.value),
                    }),
                    h('p', { className: 'dsh-handoff-prompt-hint' }, t('promptHint')),
                    h(
                      'div',
                      { className: 'dsh-handoff-prompt-actions' },
                      h(
                        'button',
                        { type: 'button', className: 'dsh-handoff-link', onClick: resetPrompt },
                        t('promptReset'),
                      ),
                      h(
                        'button',
                        { type: 'button', className: 'dsh-handoff-button dsh-handoff-button-secondary', onClick: savePrompt },
                        t('promptSave'),
                      ),
                    ),
                  )
                : h('p', { className: 'dsh-handoff-prompt-current' }, promptSource),
            ),
            !nativeEnabled && h(
              'div',
              { className: 'dsh-handoff-flow' },
              h('span', null, t('step1')),
              h('span', { className: 'dsh-handoff-arrow' }, '→'),
              h('span', null, t('step2')),
              h('span', { className: 'dsh-handoff-arrow' }, '→'),
              h('span', null, t('step3')),
            ),
            preview !== null && !succeeded && h(
              'section',
              { className: 'dsh-handoff-preview', 'aria-labelledby': previewId },
              h('strong', { id: previewId }, t('previewTitle')),
              h('p', null, t('previewNote')),
              h('p', null, preview.source),
              h('textarea', {
                ref: previewRef,
                className: 'dsh-handoff-prompt-input',
                value: preview.prompt,
                rows: 6,
                readOnly: true,
                'aria-label': t('promptTitle'),
              }),
            ),
            (handoffSend.status !== 'idle' || handoffUnavailable) && h(
              'p',
              {
                id: `dsh-handoff-send-feedback-${sessionId}`,
                className: 'dsh-handoff-native-feedback',
                'data-error': handoffSend.status === 'error' ? 'true' : 'false',
                role: handoffSend.status === 'error' ? 'alert' : 'status',
              },
              handoffSend.status === 'sending' ? t('handoffSending')
                : handoffSend.status === 'error' ? succeeded ? handoffSend.text
                  : t('handoffSendFailed').replace('{reason}', handoffSend.text)
                    : handoffSend.text || handoffUnavailable,
            ),
            h(
              'div',
              { className: 'dsh-handoff-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-handoff-button dsh-handoff-button-secondary',
                  onClick: () => {
                    if (preview !== null && !handoffBusy) {
                      setPreview(null)
                      primaryButtonRef.current?.focus()
                    } else closePanel()
                  },
                },
                t(preview !== null && !handoffBusy ? 'previewBack' : 'later'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  ref: primaryButtonRef,
                  className: 'dsh-handoff-button dsh-handoff-button-primary',
                  style: { background: accent },
                  onClick: canOpen ? openNewSession : preview === null ? beginHandoffPreview : confirmHandoff,
                  disabled: canOpen ? false : !handoffAvailable || succeeded || pending || handoffBusy,
                  'aria-busy': handoffBusy,
                  'aria-describedby': handoffSend.status !== 'idle' || handoffUnavailable
                    ? `dsh-handoff-send-feedback-${sessionId}` : undefined,
                  title: !canOpen && handoffUnavailable ? handoffUnavailable : undefined,
                },
                canOpen ? t('openNew')
                  : succeeded ? t(nativeEnabled ? 'manualHandoffDone' : 'done')
                    : handoffBusy ? t('handoffSending')
                      : pending ? t(nativeEnabled ? 'manualHandoffPending' : 'handoff')
                        : preview !== null ? t('handoffConfirm')
                          : nativeEnabled ? t('manualHandoff') : level === 'low' ? t('early') : t('now'),
              ),
            ),
            h('p', { className: 'dsh-handoff-note' }, t(nativeEnabled ? 'manualHandoffNote' : 'note')),
          ),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-handoff-bar',
            ref: triggerRef,
            'data-level': pipLevel,
            'aria-expanded': open ? 'true' : 'false',
            'aria-haspopup': 'dialog',
            'aria-controls': open ? panelId : undefined,
            'aria-label': `${panelTitle} · ${statusLabel} · ${t('context')} ${pct(ratio)} · ${t('turns')} ${turn} · ${t('steps')} ${step}`,
            title: `${statusLabel} · ${t('context')} ${pct(ratio)} · ${t('turns')} ${turn} · ${t('steps')} ${step}`,
            style: { color: accent },
            // Always open the panel so the mode switch remains reachable.
            onClick: () => open ? closePanel() : setOpen(true),
          },
          h('span', {
            className: 'dsh-handoff-pip',
            'data-level': pipLevel,
            'aria-hidden': 'true',
            style: { background: pipColor },
          }),
          h('span', { className: 'dsh-handoff-title' }, panelTitle),
        ),
      )
    }

    const styles = `      .dsh-handoff-root {
        position: relative;
        display: inline-flex;
        align-items: center;
        margin-left: auto;
        width: auto;
        min-height: 0;
        font-family: inherit;
        color: var(--dsw-alias-label-primary, #1a1a1a);
      }
      .dsh-handoff-bar {
        display: inline-flex;
        align-items: center;
        width: auto;
        min-height: 18px;
        margin: 0;
        padding: 0 4px;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      .dsh-handoff-bar:hover {
        background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.05));
      }
      .dsh-handoff-bar:focus-visible {
        outline: 2px solid var(--dsw-static-blue-500, #2563eb);
        outline-offset: 1px;
      }
      .dsh-handoff-bar-muted { cursor: default; opacity: .55; }
      .dsh-handoff-title {
        font-size: 12px;
        font-weight: 500;
        line-height: 18px;
        white-space: nowrap;
      }
      .dsh-handoff-pip {
        display: inline-block;
        flex: 0 0 auto;
        width: 6px;
        height: 6px;
        margin-right: 6px;
        border-radius: 999px;
        background: var(--dsw-alias-state-success-primary, #16a34a);
      }
      .dsh-handoff-pip[data-level="recommended"],
      .dsh-handoff-pip[data-level="urgent"],
      .dsh-handoff-pip[data-level="pending"] {
        animation: dsh-handoff-pulse 1.8s ease-in-out infinite;
      }
      @keyframes dsh-handoff-pulse {
        0%, 100% { opacity: 1; }
        50% { opacity: .55; }
      }
      @media (prefers-reduced-motion: reduce) {
        .dsh-handoff-pip { animation: none !important; }
      }
      .dsh-handoff-pip-muted { background: var(--dsw-alias-label-tertiary, rgba(0,0,0,.28)); }
      .dsh-handoff-pop {
        position: absolute;
        right: 0;
        bottom: calc(100% + 6px);
        left: auto;
        width: min(360px, calc(100vw - 24px));
        z-index: 40;
        max-height: min(62vh, 560px);
        overflow: auto;
        padding: 14px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12));
        border-radius: 12px;
        background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-base, #fff));
        box-shadow: 0 12px 32px rgba(0, 0, 0, .18);
      }
      .dsh-handoff-pop-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 10px;
      }
      .dsh-handoff-pop-title { display: flex; flex-direction: column; gap: 2px; }
      .dsh-handoff-pop-title strong { font-size: 13px; }
      .dsh-handoff-pop-title span {
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.55));
        font-size: 11px;
      }
      .dsh-handoff-icon-button {
        width: 24px;
        height: 24px;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.55));
        font-size: 18px;
        line-height: 1;
        cursor: pointer;
      }
      .dsh-handoff-icon-button:hover { background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.05)); }
      .dsh-handoff-status {
        display: flex;
        align-items: flex-start;
        gap: 9px;
        padding: 9px 10px;
        border: 1px solid;
        border-radius: 9px;
        margin-bottom: 12px;
      }
      .dsh-handoff-dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        margin-top: 4px;
        flex: 0 0 auto;
      }
      .dsh-handoff-status-copy { display: flex; flex-direction: column; gap: 3px; }
      .dsh-handoff-status-copy strong { font-size: 12px; }
      .dsh-handoff-status-copy p {
        margin: 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        font-size: 11px;
        line-height: 1.5;
      }
      .dsh-handoff-metrics { display: flex; flex-direction: column; gap: 9px; margin-bottom: 12px; }
      .dsh-handoff-native-switch {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        margin: 0 0 8px;
        padding: 8px 10px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 11px;
        line-height: 1.5;
        text-align: left;
        cursor: pointer;
      }
      .dsh-handoff-native-switch-state { flex: 0 0 auto; color: var(--dsw-alias-label-secondary); }
      .dsh-handoff-native-switch[aria-checked="true"] { border-color: var(--dsw-alias-state-success-primary); }
      .dsh-handoff-native-switch[aria-checked="true"] .dsh-handoff-native-switch-state { color: var(--dsw-alias-state-success-primary); }
      .dsh-handoff-native-switch:focus-visible { outline: 2px solid var(--dsw-alias-label-primary); outline-offset: 1px; }
      .dsh-handoff-native-switch:disabled { opacity: .5; cursor: default; }
      .dsh-handoff-native-feedback {
        margin: 0 0 10px;
        color: var(--dsw-alias-label-secondary);
        font-size: 10px;
        line-height: 1.5;
        overflow-wrap: anywhere;
      }
      .dsh-handoff-native-feedback[data-error="true"] { color: var(--dsw-alias-state-error-primary); }
      .dsh-handoff-mode {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 12px;
        font-size: 11px;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
      }
      .dsh-handoff-mode-label { display: inline-flex; align-items: center; gap: 6px; }
      .dsh-handoff-mode-select {
        min-height: 26px;
        max-width: 190px;
        padding: 0 6px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.14));
        border-radius: 7px;
        background: var(--dsw-alias-bg-layer-1, #fff);
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font: inherit;
        font-size: 11px;
    }
      .dsh-handoff-mode-hint { font-size: 10px; opacity: .75; }
      .dsh-handoff-metric-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        margin-bottom: 4px;
        font-size: 11px;
      }
      .dsh-handoff-metric-label { color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65)); }
      .dsh-handoff-metric-value strong { font-size: 11px; }
      .dsh-handoff-metric-soft { color: var(--dsw-alias-label-secondary, rgba(0,0,0,.45)); }
      .dsh-handoff-track {
        position: relative;
        height: 5px;
        border-radius: 999px;
        background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.08));
        overflow: hidden;
      }
      .dsh-handoff-fill {
        position: absolute;
        left: 0;
        top: 0;
        bottom: 0;
        border-radius: 999px;
        transition: width .18s ease, background .18s ease;
      }
      .dsh-handoff-marker {
        position: absolute;
        top: -2px;
        bottom: -2px;
        width: 1px;
        background: var(--dsw-alias-label-secondary, rgba(0,0,0,.35));
        opacity: .6;
      }
      .dsh-handoff-prompt {
        margin-bottom: 10px;
        padding: 9px 10px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.1));
        border-radius: 9px;
      }
      .dsh-handoff-prompt-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .dsh-handoff-prompt-head strong { font-size: 11px; }
      .dsh-handoff-link {
        padding: 0 2px;
        border: 0;
        background: transparent;
        color: var(--dsw-static-blue-500, #2563eb);
        font: inherit;
        font-size: 11px;
        cursor: pointer;
      }
      .dsh-handoff-link:hover { text-decoration: underline; }
      .dsh-handoff-prompt-current {
        margin: 4px 0 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.6));
        font-size: 10px;
        line-height: 1.5;
      }
      .dsh-handoff-prompt-editor { display: flex; flex-direction: column; gap: 6px; margin-top: 7px; }
      .dsh-handoff-prompt-input {
        width: 100%;
        box-sizing: border-box;
        min-height: 84px;
        max-height: 200px;
        padding: 7px 8px;
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.16));
        border-radius: 7px;
        background: var(--dsw-alias-bg-layer-1, #fff);
        color: var(--dsw-alias-label-primary, #1a1a1a);
        font: inherit;
        font-size: 11px;
        line-height: 1.5;
        resize: vertical;
      }
      .dsh-handoff-prompt-input:focus-visible {
        outline: 2px solid var(--dsw-static-blue-500, #2563eb);
        outline-offset: 1px;
      }
      .dsh-handoff-prompt-hint {
        margin: 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.55));
        font-size: 10px;
        line-height: 1.5;
      }
      .dsh-handoff-prompt-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .dsh-handoff-flow {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 5px;
        margin-bottom: 12px;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.65));
        font-size: 11px;
      }      .dsh-handoff-arrow { opacity: .5; }
      .dsh-handoff-actions { display: flex; justify-content: flex-end; gap: 8px; }
      .dsh-handoff-button {
        min-height: 30px;
        padding: 0 12px;
        border-radius: 8px;
        font: inherit;
        font-size: 12px;
        cursor: pointer;
      }
      .dsh-handoff-button:disabled { opacity: .5; cursor: default; }
      .dsh-handoff-button-secondary {
        border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.12));
        background: transparent;
        color: var(--dsw-alias-label-primary, #1a1a1a);
      }
      .dsh-handoff-button-secondary:hover { background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,.04)); }
      .dsh-handoff-button-primary {
        border: 1px solid transparent;
        color: #fff;
      }
      .dsh-handoff-button-primary:hover { filter: brightness(1.05); }
      .dsh-handoff-note {
        margin: 9px 0 0;
        color: var(--dsw-alias-label-secondary, rgba(0,0,0,.5));
        font-size: 10px;
        line-height: 1.5;
      }
      .dsh-handoff-status-copy { min-width: 0; }
      .dsh-handoff-status-copy p,
      .dsh-handoff-preview p { overflow-wrap: anywhere; }
      .dsh-handoff-preview {
        margin-bottom: 10px;
        padding: 9px 10px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 9px;
        font-size: 11px;
        line-height: 1.5;
      }
      .dsh-handoff-preview p {
        margin: 5px 0;
        color: var(--dsw-alias-label-secondary);
      }
      .dsh-handoff-actions { flex-wrap: wrap; }
      .dsh-handoff-button:focus-visible,
      .dsh-handoff-icon-button:focus-visible,
      .dsh-handoff-link:focus-visible {
        outline: 2px solid var(--dsw-alias-label-primary);
        outline-offset: 2px;
      }
      .dsh-handoff-sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
        border: 0;
      }
    `

    return {
      // Cordis guards remote namespaces even when the root service is obtained
      // with ctx.get(). Declare both namespaces so render-time capability checks
      // are permitted and the strip follows their mount/unmount lifecycle.
      inject: ['slots', 'remote', 'remote.commands', 'remote.session'],
      apply(ctx) {
        const locale = serviceOf(ctx, 'locale')
        const translate = locale?.bind?.('session-handoff')
        const t = (key) => {
          if (typeof translate === 'function') {
            try {
              const value = translate(key)
              if (typeof value === 'string' && value !== '') return value
            } catch {}
          }
          return DICT.zh[key] ?? key
        }

        ctx.effect(() => {
          const disposers = []
          try {
            disposers.push(locale.register('session-handoff', 'zh', DICT.zh))
            disposers.push(locale.register('session-handoff', 'en', DICT.en))
          } catch (error) {
            ctx.logger?.warn?.(`session-handoff ui: locale registration skipped: ${String(error)}`)
          }
          return () => {
            for (const dispose of disposers.reverse()) {
              try {
                dispose?.()
              } catch {}
            }
          }
        }, 'session-handoff ui strings')

        try {
          ctx.slots.inject('conversation.composer.dock', () =>
            ctx.slots.register(
              {
                name: 'conversation.composer.dock',
                id: 'session-handoff',
                order: 2,
              },
              (props) =>
                h(HandoffStrip, {
                  ...props,
                  key: props.sessionId,
                  t,
                  getUiWorkspace: () => serviceOf(ctx, 'uiWorkspace'),
                  getSessions: () => serviceOf(ctx, 'sessions'),
                  getRemote: () => serviceOf(ctx, 'remote'),
                  executeNativeMode: async (enabled) => {
                    const remote = serviceOf(ctx, 'remote')
                    if (typeof remote?.commands?.execute !== 'function') throw new Error(t('nativeRemoteUnavailable'))
                    // Verified against DSH 0.2.2-rc.5 ui-commands/src/client/service.ts:
                    // Agent lookup is sessionId; attachments are required; signal is injected.
                    const reply = await remote.commands.execute(
                      props.sessionId,
                      enabled ? '/handoff-native on' : '/handoff-native off',
                      [],
                    )
                    if (!reply.ok) throw new Error(`${reply.error.code}: ${reply.error.message}`)
                    if (reply.value === undefined) throw new Error(t('nativeCommandUnavailable'))
                    return reply.value
                  },
                }),
            ),
          )
        } catch (error) {
          ctx.logger?.warn?.(`session-handoff ui: composer dock unavailable (${String(error)}); the strip stays hidden`)
        }
      },
    }
  },
})
