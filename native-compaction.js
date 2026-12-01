/** Threshold scheduling only. All actual compaction belongs to ctx.compaction. */
import { createRequire } from 'node:module'
import { join } from 'node:path'

export const NATIVE_MODE_COMMAND = 'handoff-native'
export const NATIVE_MODE_TOOL = 'handoff_native_mode'

let installedBoundaryHelper
function officialBalancedBefore(session, seq) {
  if (installedBoundaryHelper === undefined) {
    // Resolve the public seam from this running installation, never copy core code.
    const anchor = process.env.DSH_INSTALL_DIR
    const require = createRequire(anchor ? join(anchor, 'package.json') : new URL('./package.json', import.meta.url))
    installedBoundaryHelper = require('@deepseek-ai/dsh-compaction').toolPairingBalancedBefore
    if (typeof installedBoundaryHelper !== 'function') throw new Error('DSH does not expose the official tool-pairing boundary helper')
  }
  return installedBoundaryHelper(session, seq)
}

/** Same zero-retention cut as official compactNow: keep the latest balanced unit.
 * compactRegion performs all authoritative range, lock, shrink and commit checks.
 */
export function selectInTurnRange(session, balancedBefore = officialBalancedBefore) {
  const nodes = session.surface?.nodes
  if (!Array.isArray(nodes) || nodes.length < 2) return null
  const first = session.eventAt(nodes[0])?.type === 'system/message' ? 1 : 0
  let keepFrom = nodes.length - 1
  while (keepFrom > first && !balancedBefore(session, nodes[keepFrom])) keepFrom -= 1
  if (keepFrom <= first) return null
  return { start: nodes[first], end: nodes[keepFrom - 1] }
}

export function serviceOf(ctx, name) {
  try { return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name] } catch { return undefined }
}

export function nativeInitialState() {
  return {
    nativeBaseTurn: 0, nativeBaseStep: 0, nativeCompactions: 0,
    nativeLastCompactionAt: null, nativeLastAttemptAt: null,
    nativePending: null, nativeSummaryId: null,
    nativeStatus: 'idle', nativeMessage: null,
  }
}

/** Successful, closed summary transactions are the only counter-reset source. */
export function foldNativeEvent(state, event) {
  const data = event.data ?? {}
  const id = typeof data.compactionId === 'string' ? data.compactionId : null
  if (event.type === 'session/end-seed') {
    if (state.nativePending === null && state.nativeSummaryId === null) return state
    return { ...state, nativePending: null, nativeSummaryId: null,
      nativeStatus: 'idle', nativeMessage: null }
  }
  if (event.type === 'compaction/start' && id !== null) {
    return { ...state, nativePending: id, nativeSummaryId: null,
      nativeLastAttemptAt: Number(event.time) || null, nativeStatus: 'running', nativeMessage: null }
  }
  if (event.type === 'compaction/summary' && id !== null) {
    return state.nativePending === id ? { ...state, nativeSummaryId: id } : state
  }
  if (event.type !== 'compaction/end' || id === null) return state
  // Do not reset for a failed transaction or an end with no committed summary.
  const committed = state.nativeSummaryId === id && data.error === undefined
  if (committed) {
    return { ...state, nativeBaseTurn: state.turn, nativeBaseStep: state.step,
      nativeCompactions: (state.nativeCompactions ?? 0) + 1,
      nativeLastCompactionAt: Number(event.time) || null,
      nativePending: null, nativeSummaryId: null, nativeStatus: 'completed', nativeMessage: null }
  }
  if (state.nativePending !== id && state.nativeSummaryId !== id) return state
  return { ...state, nativePending: null, nativeSummaryId: null,
    nativeStatus: data.error === undefined ? 'skipped' : 'error',
    nativeMessage: data.error === undefined ? null : String(data.error?.message ?? data.error) }
}

export function nativeDisplayState(state, config) {
  if (config.nativeCompactionEnabled !== true) return state
  return { ...state,
    turn: Math.max(0, (state.turn ?? 0) - (state.nativeBaseTurn ?? 0)),
    step: Math.max(0, (state.step ?? 0) - (state.nativeBaseStep ?? 0)),
  }
}

export function nativeThresholds(state, config) {
  const display = nativeDisplayState(state, config)
  const ratio = display.contextWindow > 0 ? display.lastInputTokens / display.contextWindow : 0
  return {
    turn: display.turn >= config.nativeTurnsSoft,
    step: display.step >= config.nativeStepsSoft,
    context: ratio >= config.nativeContextSoft,
  }
}

export function nativeDue(state, config) {
  if (config.nativeCompactionEnabled !== true || state.nativePending !== null && state.nativePending !== undefined) return false
  return Object.values(nativeThresholds(state, config)).some(Boolean)
}

/** Every live DSH Agent owns one Session; the official engine handles both
 * top-level and `origin: subagent` sessions. Keep the scheduler scope-neutral so
 * child Agents receive the same safe-boundary treatment as their parents. */
function liveAgent(agent) {
  return agent?.session !== undefined
}

/** One operation shared by the agent tool and the panel's slash command. */
export function createNativeController(ctx, config, { getState, now = Date.now, balancedBefore = officialBalancedBefore } = {}) {
  const liveAgents = new Map()
  const inFlight = new Map()
  const attempts = new Map()
  const runtime = new Map()
  const lifetime = new AbortController()
  let disposed = false
  const engine = () => serviceOf(ctx, 'compaction')
  const capability = () => typeof engine()?.compactNow === 'function' && typeof engine()?.compactRegion === 'function'
  const settingsAvailable = () => serviceOf(ctx, 'configEditor') !== undefined && ctx.fiber?.entry !== undefined

  const stateFor = (agent) => {
    const state = getState?.(agent.session)
    if (state === undefined) return undefined
    const meter = serviceOf(ctx, 'tokenMeter')
    if (meter !== undefined && typeof meter.measure === 'function') {
      try {
        const measured = meter.measure(agent.session)
        if (Number.isFinite(measured.totalTokens)) return { ...state, lastInputTokens: measured.totalTokens }
      } catch { /* The logged prompt usage remains the fallback, never mutate core state. */ }
    }
    return state
  }

  const meteredState = (state) => {
    if (!config.nativeCompactionEnabled) return state
    const agent = liveAgents.get(state.sessionId)
    const meter = serviceOf(ctx, 'tokenMeter')
    if (agent !== undefined && typeof meter?.measure === 'function') {
      try {
        const measured = meter.measure(agent.session)
        if (Number.isFinite(measured.totalTokens)) return { ...state, lastInputTokens: measured.totalTokens }
      } catch {}
    }
    return state
  }
  const displayState = state => nativeDisplayState(meteredState(state), config)
  const view = (state) => {
    state = meteredState(state)
    const candidate = runtime.get(state.sessionId)
    const last = candidate !== undefined && (state.nativeLastCompactionAt ?? 0) > candidate.time ? undefined : candidate
    const running = state.nativePending !== null && state.nativePending !== undefined
    return {
      enabled: config.nativeCompactionEnabled === true,
      available: capability(),
      settingsAvailable: settingsAvailable(),
      unavailableReason: capability() ? null : '当前配置没有提供 DSH 官方 compactRegion/compactNow 压缩服务。',
      thresholds: { turns: config.nativeTurnsSoft, steps: config.nativeStepsSoft, context: config.nativeContextSoft },
      status: running ? 'running' : last?.status ?? state.nativeStatus ?? 'idle',
      message: last?.message ?? state.nativeMessage ?? null,
      lastCompactionAt: state.nativeLastCompactionAt ?? null,
      lastAttemptAt: last?.time ?? state.nativeLastAttemptAt ?? null,
      compactions: state.nativeCompactions ?? 0,
      due: nativeDue(state, config),
    }
  }

  const status = () => ({
    enabled: config.nativeCompactionEnabled === true,
    available: capability(),
    settingsAvailable: settingsAvailable(),
    thresholds: { turns: config.nativeTurnsSoft, steps: config.nativeStepsSoft, context: config.nativeContextSoft },
    scheduling: 'official-pre-step-with-idle-fallback',
    running: inFlight.size,
  })

  async function setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('enabled must be a boolean')
    const editor = serviceOf(ctx, 'configEditor')
    const entry = ctx.fiber?.entry
    if (editor === undefined || typeof editor.edit !== 'function' || entry === undefined) {
      throw new Error('当前配置不提供 configEditor，无法保存开关。')
    }
    if (enabled && !capability()) throw new Error('DSH 官方压缩服务不可用，开关未开启。')
    if (enabled !== config.nativeCompactionEnabled) {
      await editor.edit(entry, current => ({ ...current, nativeCompactionEnabled: enabled }))
    }
    // ConfigEditor persists and reconciles the entry before resolving; it may
    // dispose this instance. Never optimistically mutate a config object here.
    return { ...status(), enabled,
      message: enabled ? '已开启：达到阈值后在安全步骤边界调用 DSH 官方压缩，并自动继续当前任务。' : '已关闭额外阈值触发，DSH 自带自动压缩保持原样。' }
  }

  async function compactAtBoundary(agent, turnSignal, duringTurn) {
    turnSignal?.throwIfAborted()
    if (disposed || config.nativeCompactionEnabled !== true || !liveAgent(agent) || !capability()) return null
    // The official idle entry requires the live Agent's runMaintenance
    // capability. Do not hand malformed/non-runtime subjects to compactNow;
    // in-turn compactRegion has no such requirement because the Agent is active.
    if (!duringTurn && typeof agent.runMaintenance !== 'function') return null
    if (duringTurn && typeof engine()?.compactRegion !== 'function') return null
    const id = agent.session.id
    if (inFlight.has(id)) return null
    const state = stateFor(agent)
    if (state === undefined || !nativeDue(state, config)) return null
    const previous = attempts.get(id)
    // Neither step notifications nor maintenance-idle notifications may spin.
    if (previous !== undefined && (state.step <= previous.step ||
      previous.failed && (state.step < previous.step + 5 || now() - previous.time < 30000))) return null
    const controller = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, controller.signal, ...(turnSignal ? [turnSignal] : [])])
    const marker = { controller, agent }
    inFlight.set(id, marker)
    let failed = false
    try {
      signal.throwIfAborted()
      let result
      if (duringTurn) {
        const range = selectInTurnRange(agent.session, balancedBefore)
        // Public open-turn entry; it owns summary generation and the transaction.
        result = range === null ? null : await engine().compactRegion(range.start, range.end, agent, signal)
      } else {
        result = await engine().compactNow(agent, signal)
      }
      signal.throwIfAborted()
      if (result === null) {
        runtime.set(id, { status: 'skipped', message: '当前没有可安全压缩的历史范围，稍后有新内容再检查。', time: now() })
        failed = true
      } else {
        runtime.delete(id)
      }
      attempts.set(id, { step: state.step, time: now(), failed })
      return result
    } catch (error) {
      // User cancellation must stop the turn, never dispatch the next request.
      turnSignal?.throwIfAborted()
      const reason = error?.reason ?? error?.code
      if (reason === 'busy' || /requires an idle agent|busy|waking queued/i.test(String(error?.message ?? error))) return null
      if (!disposed && !signal.aborted) {
        attempts.set(id, { step: state.step, time: now(), failed: true })
        runtime.set(id, { status: 'error', message: String(error?.message ?? error), time: now() })
        ctx.logger?.warn?.(`threshold-native-compaction: ${String(error)}; DSH's own policies remain unchanged`)
      }
      return null
    } finally {
      if (inFlight.get(id) === marker) inFlight.delete(id)
    }
  }

  const compactAtIdle = agent => compactAtBoundary(agent, undefined, false)
  const compactBeforeStep = (agent, signal) => compactAtBoundary(agent, signal, true)

  async function onPreStep({ agent, signal }, next) {
    noteAgent(agent)
    await compactBeforeStep(agent, signal)
    signal?.throwIfAborted()
    // Preserve the exact downstream decision; the original loop resumes itself.
    return next()
  }

  function noteAgent(agent) {
    if (!liveAgent(agent)) return
    liveAgents.set(agent.session.id, agent)
  }

  function forgetAgent(agent) {
    if (!liveAgent(agent)) return
    const id = agent.session.id
    // An older same-id lifecycle must not evict a replacement Agent.
    if (liveAgents.get(id) !== agent) return
    liveAgents.delete(id)
    attempts.delete(id)
    runtime.delete(id)
    const marker = inFlight.get(id)
    if (marker?.agent === agent) marker.controller.abort(new Error('Agent disposed during threshold compaction'))
  }

  function onStatus({ agent, status: activity }) {
    noteAgent(agent)
    if (activity !== 'idle' || disposed) return
    // compactNow synchronously claims native idle admission before its first
    // await. Do not await its completion from the status notification itself.
    void compactAtIdle(agent)
  }

  function install() {
    const disposers = []
    const add = fn => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) }
    add(() => ctx.on('agent/created', ({ agent }) => noteAgent(agent)))
    add(() => ctx.on('agent/disposed', ({ agent }) => forgetAgent(agent)))
    add(() => ctx.on('agent/pre-step', onPreStep))
    add(() => ctx.on('agent/status', onStatus))
    // Optional Host services can appear after this plugin activates. Cordis owns
    // their readiness, replacement and teardown; a one-shot lookup misses them.
    const withService = (name, register) => {
      if (typeof ctx.inject === 'function') {
        const scope = ctx.inject([name], child => register(serviceOf(child, name)))
        return () => scope.dispose()
      }
      const service = serviceOf(ctx, name)
      return service === undefined ? undefined : register(service)
    }
    add(() => withService('webServer', webServer => webServer.register({
        kind: 'exact', path: '/handoff-native/status',
        handler: (request, response) => {
          if (request.method !== 'GET') { response.writeHead(405, { Allow: 'GET' }); response.end(); return }
          const native = engine()
          response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          response.end(JSON.stringify({ plugin: 'dsh-handoff-native-continuous', version: '1.3.0', ...status(),
            nativeBackend: native?.constructor?.name ?? null,
            nativePolicy: native?.config === undefined ? null : {
              thresholdRatio: native.config.thresholdRatio, headroomTokens: native.config.headroomTokens,
              retainRatio: native.config.retainRatio, retainTokens: native.config.retainTokens,
              maxTokens: native.config.maxTokens, compactionRetries: native.config.compactionRetries,
              maxOverflowRetries: native.config.maxOverflowRetries, auto: native.config.auto,
            },
          }))
        },
      })))
    add(() => withService('commands', commands => commands.register({
        name: NATIVE_MODE_COMMAND,
        description: '开启或关闭插件额外触发的 DSH 原生压缩',
        input: { hint: 'on | off | status' },
        handler: async ({ rawInput }) => {
          const action = String(rawInput ?? '').trim().toLowerCase()
          if (action === '' || action === 'status') return { kind: 'success', text: JSON.stringify(status()) }
          if (action !== 'on' && action !== 'off') return { kind: 'error', text: '用法：/handoff-native on | off | status' }
          try { const result = await setEnabled(action === 'on'); return { kind: 'success', text: result.message } }
          catch (error) { return { kind: 'error', text: String(error?.message ?? error) } }
        },
      })))
    const tools = serviceOf(ctx, 'tools')
    if (typeof tools?.register === 'function') {
      add(() => tools.register({
        name: NATIVE_MODE_TOOL,
        description: 'Read or change the persistent switch for extra threshold-triggered official DSH compaction. Never changes native DSH compaction policies.',
        parameters: { type: 'object', properties: { action: { type: 'string', enum: ['status', 'set'] }, enabled: { type: 'boolean' } }, required: ['action'], additionalProperties: false },
        async execute(args) {
          if (args.action === 'status') return status()
          if (args.action !== 'set' || typeof args.enabled !== 'boolean') throw new Error('set requires boolean enabled')
          return setEnabled(args.enabled)
        },
        output: { render: (_args, value) => [{ type: 'text', text: value.message ?? JSON.stringify(value) }] },
      }))
    }
    return () => {
      disposed = true
      lifetime.abort(new Error('Threshold compaction plugin unloaded'))
      for (const dispose of disposers.reverse()) dispose()
      liveAgents.clear(); runtime.clear(); attempts.clear()
    }
  }

  return { install, view, displayState, status, setEnabled, compactAtIdle, compactBeforeStep, noteAgent, onStatus, onPreStep, stateFor }
}
