import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalizeConfig } from '../index.js'
import { createNativeController, nativeInitialState, foldNativeEvent, nativeDisplayState, nativeDue, selectInTurnRange } from '../native-compaction.js'

const policy = Object.freeze({
  nativeCompactionEnabled: true,
  // Legacy handoff thresholds stay independent of the native scheduler.
  turnsSoft: 20, turnsUrgent: 30, stepsSoft: 500, stepsUrgent: 900, contextSoft: .6, contextUrgent: .85,
  nativeTurnsSoft: 85, nativeStepsSoft: 94, nativeContextSoft: .9,
})
const state = overrides => ({ sessionId: 'test-session', turn: 2, step: 94, contextWindow: 1000000,
  lastInputTokens: 100, ...nativeInitialState(), ...overrides })
const evt = (type, data, time = 1000) => ({ type, data, time })
function harness({ config = policy, current = state(), compact, region, edit, services = {}, balancedBefore = () => true } = {}) {
  let calls = 0
  let regionCalls = 0
  let edits = 0
  const handlers = new Map(), commands = new Map(), tools = new Map()
  const corePolicy = Object.freeze({ thresholdRatio: .8, retainRatio: .16, auto: true })
  const agent = { session: { id: 'test-session', header: { id: 'test-session' }, surface: { nodes: [1, 2, 3] }, eventAt: seq => ({ type: seq === 1 ? 'system/message' : 'user/message' }) }, runMaintenance: async task => task(new AbortController().signal) }
  const entry = { options: { config: { ...config, language: 'zh' } } }
  const provided = {
    compaction: { config: corePolicy, compactRegion: async (start, end, owner, signal) => {
      regionCalls += 1; assert.equal(owner, agent); assert.equal(signal.aborted, false)
      return region === undefined ? { shadowedSeqs: [start, end] } : region(start, end, owner, signal)
    }, compactNow: async (owner, signal) => {
      calls += 1; assert.equal(owner, agent); assert.equal(signal.aborted, false)
      return compact === undefined ? { shadowedSeqs: [1, 2] } : compact(owner, signal)
    } },
    configEditor: { edit: async (target, change) => {
      edits += 1; assert.equal(target, entry)
      const next = change(target.options.config)
      if (edit !== undefined) await edit(next)
      target.options.config = next
    } },
    commands: { register: command => { commands.set(command.name, command); return () => commands.delete(command.name) } },
    tools: { register: tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    ...services,
  }
  const ctx = { get: key => provided[key], fiber: { entry }, logger: { warn() {} },
    on(name, handler) { handlers.set(name, handler); return () => handlers.delete(name) } }
  const controller = createNativeController(ctx, config, { getState: () => current, now: () => 100000, balancedBefore })
  return { controller, agent, commands, tools, entry, corePolicy, provided, handlers,
    calls: () => calls, regionCalls: () => regionCalls, edits: () => edits, replaceState: next => { current = next } }
}

test('partial config separates native thresholds from legacy handoff thresholds', () => {
  const native = normalizeConfig({})
  assert.deepEqual(
    { turns: native.nativeTurnsSoft, steps: native.nativeStepsSoft, context: native.nativeContextSoft },
    { turns: 85, steps: 94, context: .9 },
  )
  assert.deepEqual(
    { turns: native.turnsSoft, steps: native.stepsSoft, context: native.contextSoft },
    { turns: 20, steps: 500, context: .6 },
  )
})

test('v1.1.0 threshold shape migrates to native fields and cannot leak into handoff defaults', () => {
  // A v1.1.0 config stored the native thresholds in the legacy handoff fields.
  const upgraded = normalizeConfig({
    nativeCompactionEnabled: true,
    turnsSoft: 85, turnsUrgent: 85, stepsSoft: 94, stepsUrgent: 900, contextSoft: .9, contextUrgent: .9,
  })
  assert.deepEqual(
    { turns: upgraded.nativeTurnsSoft, steps: upgraded.nativeStepsSoft, context: upgraded.nativeContextSoft },
    { turns: 85, steps: 94, context: .9 },
  )
  assert.deepEqual(
    { turns: upgraded.turnsSoft, steps: upgraded.stepsSoft, context: upgraded.contextSoft },
    { turns: 20, steps: 500, context: .6 },
    'legacy handoff pressure must not inherit stale native thresholds',
  )
  // The current patch keeps the legacy handoff fields at their own defaults and
  // stores the native thresholds separately, so switching off cannot leak them.
  const disabled = normalizeConfig({
    nativeCompactionEnabled: false,
    turnsWatch: 10, turnsSoft: 20, turnsUrgent: 30,
    stepsWatch: 250, stepsSoft: 500, stepsUrgent: 900,
    contextWatch: .4, contextSoft: .6, contextUrgent: .85,
    nativeTurnsSoft: 85, nativeStepsSoft: 94, nativeContextSoft: .9,
  })
  assert.equal(disabled.turnsSoft, 20)
  assert.equal(disabled.stepsSoft, 500)
  assert.equal(disabled.contextSoft, .6)
  assert.equal(disabled.nativeTurnsSoft, 85)
  assert.equal(disabled.nativeStepsSoft, 94)
  assert.equal(disabled.nativeContextSoft, .9)
})

test('each configured threshold qualifies independently and disabled mode never qualifies', () => {
  assert.equal(nativeDue(state({ step: 93, turn: 84, lastInputTokens: 899999 }), policy), false)
  assert.equal(nativeDue(state({ step: 93, turn: 85 }), policy), true)
  assert.equal(nativeDue(state({ step: 94 }), policy), true)
  assert.equal(nativeDue(state({ step: 1, lastInputTokens: 900000 }), policy), true)
  assert.equal(nativeDue(state(), { ...policy, nativeCompactionEnabled: false }), false)
})

test('only a successfully closed matching summary transaction resets interval counters', () => {
  let s = state({ turn: 90, step: 200 })
  s = foldNativeEvent(s, evt('compaction/start', { compactionId: 'c1' }))
  s = foldNativeEvent(s, evt('compaction/summary', { compactionId: 'c1' }))
  s = foldNativeEvent(s, evt('compaction/end', { compactionId: 'other' }))
  assert.equal(s.nativeCompactions, 0)
  s = foldNativeEvent(s, evt('compaction/end', { compactionId: 'c1' }, 2000))
  assert.equal(s.nativeCompactions, 1)
  assert.equal(s.nativeLastCompactionAt, 2000)
  assert.equal(nativeDisplayState(s, policy).step, 0)
  assert.equal(nativeDisplayState(s, policy).turn, 0)
  assert.equal(nativeDisplayState(s, { nativeCompactionEnabled: false }).step, 200)
  assert.equal(nativeDue(s, policy), false)
  s = { ...s, step: 294 }
  assert.equal(nativeDue(s, policy), true)
})

test('failed/no-summary compactions and pruning do not manufacture successful resets', () => {
  for (const ending of [{ compactionId: 'c1', error: 'failed' }, { compactionId: 'c1' }]) {
    let s = foldNativeEvent(state(), evt('compaction/start', { compactionId: 'c1' }))
    if (ending.error !== undefined) s = foldNativeEvent(s, evt('compaction/summary', { compactionId: 'c1' }))
    s = foldNativeEvent(s, evt('compaction/end', ending))
    assert.equal(s.nativeCompactions, 0)
    assert.equal(s.nativeBaseStep, 0)
  }
  const s = state()
  assert.equal(foldNativeEvent(s, evt('compaction/prune', { shadowedSeqs: [1] })), s)
})

test('session restoration clears stale pending locks but keeps later live locks', () => {
  let s = foldNativeEvent(state(), evt('compaction/start', { compactionId: 'orphan' }))
  assert.equal(nativeDue(s, policy), false)
  s = foldNativeEvent(s, evt('session/end-seed', {}))
  assert.equal(s.nativePending, null)
  assert.equal(s.nativeStatus, 'idle')
  assert.equal(nativeDue(s, policy), true)
  s = foldNativeEvent(s, evt('compaction/start', { compactionId: 'live' }))
  assert.equal(nativeDue(s, policy), false)
})

test('read-only diagnostic and projection report the effective configured thresholds', () => {
  let route
  const customPolicy = { ...policy, nativeTurnsSoft: 86, nativeStepsSoft: 95, nativeContextSoft: .91 }
  const h = harness({ config: customPolicy, services: { webServer: { register: value => { route = value; return () => {} } } } })
  const dispose = h.controller.install()
  assert.equal(route.path, '/handoff-native/status')
  let code, body
  route.handler({ method: 'GET' }, { writeHead: value => { code = value }, end: value => { body = value } })
  assert.equal(code, 200)
  assert.deepEqual(JSON.parse(body).thresholds, { turns: 86, steps: 95, context: .91 })
  assert.deepEqual(h.controller.view(state()).thresholds, { turns: 86, steps: 95, context: .91 })
  route.handler({ method: 'POST' }, { writeHead: value => { code = value }, end() {} })
  assert.equal(code, 405)
  dispose()
})

test('scheduler calls only the official compactNow entry and never changes native policy', async () => {
  const h = harness()
  const snapshot = JSON.stringify(h.corePolicy)
  await h.controller.compactAtIdle(h.agent)
  assert.equal(h.calls(), 1)
  assert.equal(JSON.stringify(h.corePolicy), snapshot)
  await h.controller.compactAtIdle(h.agent)
  assert.equal(h.calls(), 1, 'status noise without new model work must not recompact')
})

test('off, below threshold, and unavailable native engine make no compaction calls', async () => {
  for (const options of [
    { config: { ...policy, nativeCompactionEnabled: false } },
    { current: state({ step: 93 }) },
    { services: { compaction: undefined } },
  ]) {
    const h = harness(options)
    await h.controller.compactAtIdle(h.agent)
    assert.equal(h.calls(), 0)
  }
})

test('child Agents use the same official idle compaction entry as top-level Agents', async () => {
  const h = harness()
  h.agent.session.header.origin = 'subagent'
  h.agent.session.header.parentSession = 'parent-session'
  await h.controller.compactAtIdle(h.agent)
  assert.equal(h.calls(), 1)
})

test('idle admission skips subjects without the official runMaintenance capability', async () => {
  const h = harness()
  delete h.agent.runMaintenance
  await h.controller.compactAtIdle(h.agent)
  assert.equal(h.calls(), 0)
})

test('agent disposal releases child references without letting an old lifecycle evict a replacement', () => {
  let meterCalls = 0
  const h = harness({ services: { tokenMeter: { measure: session => { meterCalls += 1; return { totalTokens: session.id === 'test-session' ? 950000 : 0 } } } } })
  const dispose = h.controller.install()
  const old = h.agent
  const replacement = { ...old, session: { ...old.session } }
  h.controller.noteAgent(old)
  h.controller.noteAgent(replacement)
  h.handlers.get('agent/disposed')({ agent: old })
  h.controller.view(state())
  assert.equal(meterCalls, 1, 'old disposal must leave the replacement registered')
  h.handlers.get('agent/disposed')({ agent: replacement })
  h.controller.view(state())
  assert.equal(meterCalls, 1, 'disposed Agent must no longer be retained for token-meter reads')
  dispose()
})

test('agent disposal aborts its in-flight threshold compaction and clears session state', async () => {
  let signal
  const h = harness({ compact: (_agent, activeSignal) => new Promise((_resolve, reject) => {
    signal = activeSignal
    activeSignal.addEventListener('abort', () => reject(activeSignal.reason), { once: true })
  }) })
  const dispose = h.controller.install()
  h.controller.noteAgent(h.agent)
  const pending = h.controller.compactAtIdle(h.agent)
  assert.equal(signal.aborted, false)
  h.handlers.get('agent/disposed')({ agent: h.agent })
  assert.equal(signal.aborted, true)
  await pending
  dispose()
})

test('parallel idle notifications cannot start concurrent native compactions', async () => {
  let finish
  const h = harness({ compact: () => new Promise(resolve => { finish = resolve }) })
  const pending = h.controller.compactAtIdle(h.agent)
  await h.controller.compactAtIdle(h.agent)
  assert.equal(h.calls(), 1)
  finish({ shadowedSeqs: [1] }); await pending
})

test('no-op and failure are bounded rather than entering a maintenance-idle retry loop', async () => {
  for (const compact of [() => null, () => { throw new Error('summary failed') }]) {
    const h = harness({ compact })
    await h.controller.compactAtIdle(h.agent)
    for (let i = 0; i < 3; i++) await h.controller.compactAtIdle(h.agent)
    h.replaceState(state({ step: 95 }))
    await h.controller.compactAtIdle(h.agent)
    assert.equal(h.calls(), 1)
  }
})

test('busy native admission is deferred and does not disable future attempts', async () => {
  let busy = true
  const h = harness({ compact: () => { if (busy) throw new Error('manual compaction requires an idle agent with no waking queued work'); return { shadowedSeqs: [1] } } })
  await h.controller.compactAtIdle(h.agent)
  busy = false
  await h.controller.compactAtIdle(h.agent)
  assert.equal(h.calls(), 2)
})

test('tool and UI command persist the same field through the same ConfigEditor operation', async () => {
  const h = harness()
  const dispose = h.controller.install()
  const tool = h.tools.get('handoff_native_mode')
  const before = { ...h.entry.options.config }
  const toolResult = await tool.execute({ action: 'set', enabled: false })
  assert.equal(toolResult.enabled, false)
  assert.deepEqual(h.entry.options.config, { ...before, nativeCompactionEnabled: false })
  // ConfigEditor owns persistence; reconstructing normalized config from its
  // stored value models what the next plugin generation reads after reload.
  assert.equal(normalizeConfig(h.entry.options.config).nativeCompactionEnabled, false)
  const reply = await h.commands.get('handoff-native').handler({ rawInput: ' off' })
  assert.equal(reply.kind, 'success')
  assert.equal(h.edits(), 2)
  dispose()
  assert.equal(h.tools.size, 0)
  assert.equal(h.commands.size, 0)
})

test('failed persistence is visible to the UI and cannot report enabled state as saved', async () => {
  const h = harness({ edit: () => { throw new Error('write refused') } })
  const dispose = h.controller.install()
  const reply = await h.commands.get('handoff-native').handler({ rawInput: ' off' })
  assert.equal(reply.kind, 'error')
  assert.match(reply.text, /write refused/)
  assert.equal(h.entry.options.config.nativeCompactionEnabled, true)
  dispose()
})

test('cancellation on unload reaches in-flight native maintenance', async () => {
  let operationSignal, finish
  const h = harness({ compact: (_agent, signal) => { operationSignal = signal; return new Promise(resolve => { finish = resolve }) } })
  const dispose = h.controller.install()
  const pending = h.controller.compactAtIdle(h.agent)
  dispose()
  assert.equal(operationSignal.aborted, true)
  finish(null); await pending
})

test('idle notification synchronously requests native admission without awaiting the maintenance', async () => {
  let finish
  const h = harness({ compact: () => new Promise(resolve => { finish = resolve }) })
  const returned = h.controller.onStatus({ agent: h.agent, status: 'idle' })
  assert.equal(returned, undefined)
  assert.equal(h.calls(), 1, 'must claim before new waking work can take idle admission')
  h.controller.onStatus({ agent: h.agent, status: 'idle' })
  assert.equal(h.calls(), 1)
  finish(null)
  await new Promise(resolve => setImmediate(resolve))
})

test('context trigger uses the official token meter when available', async () => {
  const h = harness({ current: state({ step: 1, lastInputTokens: 1 }),
    services: { tokenMeter: { measure: () => ({ totalTokens: 950000 }) } } })
  await h.controller.compactAtIdle(h.agent)
  assert.equal(h.calls(), 1)
})


test('in-turn selection excludes system and preserves the latest complete tool unit', () => {
  const session = { surface: { nodes: [10, 20, 30, 40, 50] }, eventAt: seq => ({ type: seq === 10 ? 'system/message' : 'user/message' }) }
  const checked = []
  const range = selectInTurnRange(session, (_session, seq) => { checked.push(seq); return seq === 30 })
  assert.deepEqual(checked, [50, 40, 30])
  assert.deepEqual(range, { start: 20, end: 20 })
  assert.equal(selectInTurnRange({ ...session, surface: { nodes: [10, 20] } }, () => true), null)
  assert.equal(selectInTurnRange(session, () => false), null)
  assert.deepEqual(selectInTurnRange({ surface: { nodes: [1, 2] }, eventAt: () => ({ type: 'user/message' }) }, () => true), { start: 1, end: 1 })
})

test('declares DSH compaction as a host-provided peer, not a bundled dependency', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.peerDependencies?.['@deepseek-ai/dsh-compaction'], '>=0.2.2-rc.5 <0.3.0-0')
  assert.equal(manifest.dependencies?.['@deepseek-ai/dsh-compaction'], undefined)
})

test('pre-step awaits official region compaction before continuing the same turn', async () => {
  let finish, nextCalls = 0
  const h = harness({ region: () => new Promise(resolve => { finish = resolve }) })
  const dispose = h.controller.install()
  assert.equal(h.handlers.get('agent/pre-step'), h.controller.onPreStep)
  const decision = { kind: 'continue', messages: [{ role: 'user', content: [] }], startsRequestSeries: true }
  const pending = h.controller.onPreStep({ agent: h.agent, signal: new AbortController().signal }, () => { nextCalls++; return decision })
  assert.equal(h.regionCalls(), 1)
  assert.equal(h.calls(), 0)
  assert.equal(nextCalls, 0, 'next model request must wait for compaction')
  finish({ shadowedSeqs: [2] })
  assert.equal(await pending, decision, 'preserve the exact downstream decision')
  assert.equal(nextCalls, 1)
  dispose()
})

test('pre-step leaves off, below-threshold, and unavailable agents untouched', async () => {
  for (const options of [
    { config: { ...policy, nativeCompactionEnabled: false } },
    { current: state({ step: 93 }) },
    { services: { compaction: undefined } },
  ]) {
    const h = harness(options); let nextCalls = 0
    const result = await h.controller.onPreStep({ agent: h.agent, signal: new AbortController().signal }, () => { nextCalls++; return 'unchanged' })
    assert.equal(result, 'unchanged'); assert.equal(nextCalls, 1); assert.equal(h.regionCalls(), 0)
  }
})

test('child Agents await official region compaction and continue the same turn', async () => {
  const h = harness()
  h.agent.session.header.origin = 'subagent'
  h.agent.session.header.parentSession = 'parent-session'
  let nextCalls = 0
  const result = await h.controller.onPreStep(
    { agent: h.agent, signal: new AbortController().signal },
    () => { nextCalls++; return 'child-continued' },
  )
  assert.equal(result, 'child-continued')
  assert.equal(h.regionCalls(), 1)
  assert.equal(nextCalls, 1)
})

test('already cancelled pre-step never compacts or dispatches the next request', async () => {
  const h = harness(), cancelled = new AbortController(); cancelled.abort(new Error('user stopped'))
  let nextCalls = 0
  await assert.rejects(h.controller.onPreStep({ agent: h.agent, signal: cancelled.signal }, () => { nextCalls++ }), /user stopped/)
  assert.equal(h.regionCalls(), 0); assert.equal(nextCalls, 0)
})

test('cancellation during region compaction stops automatic continuation', async () => {
  let receivedSignal, nextCalls = 0
  const h = harness({ region: (_start, _end, _agent, signal) => new Promise((_resolve, reject) => {
    receivedSignal = signal; signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }) })
  const cancellation = new AbortController()
  const pending = h.controller.onPreStep({ agent: h.agent, signal: cancellation.signal }, () => { nextCalls++ })
  cancellation.abort(new Error('user stopped during summary'))
  await assert.rejects(pending, /user stopped during summary/)
  assert.equal(receivedSignal.aborted, true); assert.equal(nextCalls, 0)
})

test('cancellation observed as compaction returns still prevents dispatching the next request', async () => {
  const cancellation = new AbortController(); let nextCalls = 0
  const h = harness({ region: async (_start, _end, _agent, signal) => {
    cancellation.abort(new Error('user stopped at summary completion'))
    return { shadowedSeqs: [2] }
  } })
  await assert.rejects(
    h.controller.onPreStep({ agent: h.agent, signal: cancellation.signal }, () => { nextCalls++ }),
    /user stopped at summary completion/,
  )
  assert.equal(nextCalls, 0)
})

test('pre-step and idle share admission and do not compact the same step twice', async () => {
  let finish
  const h = harness({ region: () => new Promise(resolve => { finish = resolve }) })
  const pending = h.controller.compactBeforeStep(h.agent, new AbortController().signal)
  await h.controller.compactAtIdle(h.agent)
  await h.controller.compactBeforeStep(h.agent, new AbortController().signal)
  assert.equal(h.regionCalls(), 1); assert.equal(h.calls(), 0)
  finish({ shadowedSeqs: [2] }); await pending
  await h.controller.compactBeforeStep(h.agent, new AbortController().signal)
  assert.equal(h.regionCalls(), 1)
})

test('no safe in-turn range neither resets counters nor blocks task continuation', async () => {
  const h = harness({ balancedBefore: () => false }); let nextCalls = 0
  await h.controller.onPreStep({ agent: h.agent, signal: new AbortController().signal }, () => { nextCalls++ })
  assert.equal(h.regionCalls(), 0); assert.equal(nextCalls, 1)
  assert.equal(h.controller.view(state()).status, 'skipped')
  assert.equal(h.controller.view(state()).compactions, 0)
})

test('region failure stays visible, preserves core policy, and continues without a retry loop', async () => {
  const h = harness({ region: () => { throw new Error('native summary failed') } }); let nextCalls = 0
  const before = JSON.stringify(h.corePolicy)
  for (let i = 0; i < 3; i++) await h.controller.onPreStep({ agent: h.agent, signal: new AbortController().signal }, () => { nextCalls++ })
  assert.equal(h.regionCalls(), 1); assert.equal(nextCalls, 3)
  assert.equal(h.controller.view(state()).status, 'error')
  assert.match(h.controller.view(state()).message, /native summary failed/)
  assert.equal(JSON.stringify(h.corePolicy), before)
})

test('switching the switch off persists and the reloaded generation makes no extra trigger', async () => {
  const h = harness()
  const dispose = h.controller.install()
  const before = JSON.stringify(h.corePolicy)
  await h.controller.compactAtIdle(h.agent)
  assert.equal(h.calls(), 1, 'enabled mode reaches the official entry')
  const tool = h.tools.get('handoff_native_mode')
  await tool.execute({ action: 'set', enabled: false })
  // The saved config is what the next plugin generation reads after reload.
  const reloaded = normalizeConfig(h.entry.options.config)
  assert.equal(reloaded.nativeCompactionEnabled, false)
  assert.equal(reloaded.nativeTurnsSoft, 85, 'thresholds survive the switch')
  assert.equal(reloaded.nativeStepsSoft, 94)
  assert.equal(reloaded.nativeContextSoft, .9)
  assert.equal(JSON.stringify(h.corePolicy), before, 'native policy is never rewritten')

  const off = harness({ config: reloaded })
  await off.controller.compactAtIdle(off.agent)
  let nextCalls = 0
  await off.controller.onPreStep({ agent: off.agent, signal: new AbortController().signal }, () => { nextCalls++ })
  assert.equal(off.calls(), 0)
  assert.equal(off.regionCalls(), 0)
  assert.equal(nextCalls, 1, 'the turn keeps running without the extra trigger')
  dispose()
})
