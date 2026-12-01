'use strict'

// Run with the installed Electron/Node runtime when DSH_INSTALL_DIR is in app.asar.
// No npm install and no replacement compaction implementation are used here.
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { randomUUID } = require('node:crypto')
const test = require('node:test')

const installDir = process.env.DSH_INSTALL_DIR
if (!installDir) throw new Error('installed-runtime.cjs requires DSH_INSTALL_DIR pointing at the running DSH installation; no libraries are installed by this test')
const installedRequire = createRequire(join(installDir, 'package.json'))
const { Context } = installedRequire('@deepseek-ai/cordis')
const { SessionStore } = installedRequire('@deepseek-ai/dsh-session')
const { agentEvents } = installedRequire('@deepseek-ai/dsh-agent')
const { default: SessionProjectionRegistry } = installedRequire('@deepseek-ai/dsh-session-projection')
const { default: TokenMeter } = installedRequire('@deepseek-ai/dsh-token-meter')
const { LlmRuntime, createUserMessage } = installedRequire('@deepseek-ai/dsh-llm')
const { BasicCompactionEngine } = installedRequire('@deepseek-ai/dsh-compaction-basic')

// The only official customization hook replaces network-dependent summarization.
// compactRegion/compactNow, pricing, framing, validation and commit stay official.
let summaryCalls = 0
class DeterministicSummaryEngine extends BasicCompactionEngine {
  async summarize(input, agent, signal) {
    signal?.throwIfAborted()
    assert.ok(input.messages.length > 1, 'official engine must prepare real history')
    assert.ok(agent.session.deriveMessages().length > 1)
    summaryCalls += 1
    return {
      summary: [{ type: 'text', text: 'Checkpoint: keep working on the original requested task.' }],
      provider: 'installed-integration', model: 'deterministic-summary',
    }
  }
}

function appendHistory(session) {
  for (let i = 0; i < 10; i += 1) {
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `History ${i}: ${'Preserve the task and exact implementation details. '.repeat(160)}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
  }
}

function markerEvents(session) {
  return session.snapshotEvents().filter(event => event.type.startsWith('compaction/'))
}

function assertCommit(session, before, expectedCount) {
  const markers = markerEvents(session)
  assert.deepEqual(markers.map(event => event.type), ['compaction/start', 'compaction/summary', 'compaction/end'])
  assert.equal(new Set(markers.map(event => event.data.compactionId)).size, 1)
  assert.equal(markers[2].data.error, undefined)
  const summary = markers[1]
  const replacement = session.snapshotEvents().find(event => event.type === 'user/message' && event.surfaceOp?.op === 'replace')
  assert.ok(replacement, 'official engine must commit an actual surface replacement')
  assert.ok(replacement.sourceEventSeqs.includes(summary.seq))
  assert.ok(summary.data.shadowedSeqs.length > 1)
  assert.ok(session.deriveMessages().length < before.messages)
  assert.ok(session.surface.nodes.length < before.nodes)
  assert.equal(summaryCalls, expectedCount)
  assert.match(JSON.stringify(session.deriveMessages()), /<compacted-summary>/)
}

test('installed BasicCompactionEngine commits the default step-94 transaction, resumes once, resets, and supports idle fallback', async () => {
  const { normalizeConfig } = await import(pathToFileURL(join(__dirname, '..', 'index.js')).href)
  const { createNativeController, nativeInitialState, foldNativeEvent, nativeDisplayState } = await import(pathToFileURL(join(__dirname, '..', 'native-compaction.js')).href)
  const ctx = new Context()
  const states = new Map()
  let dispose
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(TokenMeter)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(DeterministicSummaryEngine)
    const engine = ctx.get('compaction')
    assert.ok(engine instanceof BasicCompactionEngine)
    assert.equal(DeterministicSummaryEngine.prototype.compactRegion, BasicCompactionEngine.prototype.compactRegion)
    assert.equal(DeterministicSummaryEngine.prototype.compactNow, BasicCompactionEngine.prototype.compactNow)
    const policyBefore = JSON.stringify(engine.config)
    const config = normalizeConfig({})
    assert.deepEqual([config.nativeCompactionEnabled, config.nativeTurnsSoft, config.nativeStepsSoft, config.nativeContextSoft], [true, 85, 94, .9])
    ctx.on('session/event', (session, event) => {
      const state = states.get(session.id)
      if (state) states.set(session.id, foldNativeEvent(state, event))
    })
    const session = ctx.sessions.create(randomUUID(), { meta: { cwd: process.cwd() } })
    appendHistory(session)
    session.append('turn/start', { turn: 1 })
    states.set(session.id, { sessionId: session.id, turn: 2, step: 93, contextWindow: 1000000, lastInputTokens: 0, ...nativeInitialState() })
    const agent = { session, options: {} }
    const controller = createNativeController(ctx, config, { getState: session => states.get(session.id) })
    dispose = controller.install()
    const before = { messages: session.deriveMessages().length, nodes: session.surface.nodes.length, tokens: ctx.tokenMeter.measure(session).totalTokens }
    const signal = new AbortController().signal
    let nextCalls = 0
    const next = async () => { nextCalls += 1; return 'continue-current-turn' }
    assert.equal(await controller.onPreStep({ agent, signal }, next), 'continue-current-turn')
    assert.equal(nextCalls, 1)
    assert.equal(summaryCalls, 0)
    assert.deepEqual(markerEvents(session), [], 'fresh step 93 must not compact')
    states.set(session.id, { ...states.get(session.id), step: 94 })
    assert.equal(await controller.onPreStep({ agent, signal }, async () => {
      assert.equal(markerEvents(session).at(-1)?.type, 'compaction/end', 'commit must finish before the next step')
      return next()
    }), 'continue-current-turn')
    assert.equal(nextCalls, 2, 'exactly one downstream continuation for each boundary')
    assertCommit(session, before, 1)
    assert.ok(ctx.tokenMeter.measure(session).totalTokens < before.tokens)
    assert.equal(states.get(session.id).nativeCompactions, 1)
    assert.equal(nativeDisplayState(states.get(session.id), config).step, 0)
    assert.equal(nativeDisplayState(states.get(session.id), config).turn, 0)
    await controller.onPreStep({ agent, signal }, next)
    assert.equal(nextCalls, 3)
    assert.equal(summaryCalls, 1, 'repeated boundary after reset must not compact again')
    const disabled = createNativeController(ctx, { ...config, nativeCompactionEnabled: false }, { getState: () => ({ ...states.get(session.id), step: 1000 }) })
    await disabled.onPreStep({ agent, signal }, next)
    assert.equal(nextCalls, 4)
    assert.equal(summaryCalls, 1, 'OFF must not add a compaction')
    const idleSession = ctx.sessions.create(randomUUID(), { meta: { cwd: process.cwd() } })
    appendHistory(idleSession)
    states.set(idleSession.id, { sessionId: idleSession.id, turn: 2, step: 94, contextWindow: 1000000, lastInputTokens: 0, ...nativeInitialState() })
    const idleBefore = { messages: idleSession.deriveMessages().length, nodes: idleSession.surface.nodes.length }
    let maintenanceCalls = 0
    const idleAgent = { session: idleSession, options: {}, async runMaintenance(work) { maintenanceCalls += 1; return work(new AbortController().signal) } }
    const idleResult = await controller.compactAtIdle(idleAgent)
    assert.ok(idleResult, 'idle fallback must return the official committed result')
    assert.equal(maintenanceCalls, 1)
    assertCommit(idleSession, idleBefore, 2)
    assert.equal(markerEvents(idleSession)[0].data.turn, null)
    assert.equal(states.get(idleSession.id).nativeCompactions, 1)
    const childIdleSession = ctx.sessions.create(randomUUID(), { meta: { cwd: process.cwd(), origin: 'subagent', parentSession: session.id } })
    appendHistory(childIdleSession)
    const childIdleState = { sessionId: childIdleSession.id, turn: 2, step: 94, contextWindow: 1000000, lastInputTokens: 0, ...nativeInitialState() }
    states.set(childIdleSession.id, childIdleState)
    const childIdleBefore = { messages: childIdleSession.deriveMessages().length, nodes: childIdleSession.surface.nodes.length }
    let childMaintenanceCalls = 0
    const childIdleAgent = { session: childIdleSession, options: {}, async runMaintenance(work) { childMaintenanceCalls += 1; return work(new AbortController().signal) } }
    assert.equal(childIdleSession.header.origin, 'subagent')
    assert.ok(await controller.compactAtIdle(childIdleAgent), 'child idle fallback must use the official entry')
    assert.equal(childMaintenanceCalls, 1)
    assertCommit(childIdleSession, childIdleBefore, 3)

    const childStepSession = ctx.sessions.create(randomUUID(), { meta: { cwd: process.cwd(), origin: 'subagent', parentSession: session.id } })
    appendHistory(childStepSession)
    childStepSession.append('turn/start', { turn: 1 })
    states.set(childStepSession.id, { sessionId: childStepSession.id, turn: 2, step: 94, contextWindow: 1000000, lastInputTokens: 0, ...nativeInitialState() })
    const childStepBefore = { messages: childStepSession.deriveMessages().length, nodes: childStepSession.surface.nodes.length }
    let childNextCalls = 0
    const childStepAgent = { session: childStepSession, options: {} }
    const childDispatch = agentEvents(ctx, childStepAgent)
    assert.equal(await childDispatch.waterfall('agent/pre-step', { signal }, async () => { childNextCalls += 1; return 'child-continued' }), 'child-continued')
    assert.equal(childNextCalls, 1, 'root scheduler listener must receive the child Agent pre-step event once')
    assertCommit(childStepSession, childStepBefore, 4)
    assert.equal(JSON.stringify(engine.config), policyBefore, 'extra scheduling must preserve every official compaction policy')
    console.log(JSON.stringify({ installedRuntime: 'PASS', engine: 'BasicCompactionEngine', summaryCalls, nextCalls, preStep: { before, after: { messages: session.deriveMessages().length, nodes: session.surface.nodes.length, tokens: ctx.tokenMeter.measure(session).totalTokens } }, idleMaintenanceCalls: maintenanceCalls, child: { idleMaintenanceCalls: childMaintenanceCalls, preStepNextCalls: childNextCalls }, defaults: 'ON / 85 / 94 / 0.9' }))
  } finally {
    dispose?.()
    await ctx.fiber.dispose()
  }
})

// Exercise the production async apply and dependency lifecycle, not a mock ctx.
test('whole production plugin awaits its private projection and owns late Cordis service contributions through unload', async () => {
  const plugin = await import(pathToFileURL(join(__dirname, '..', 'index.js')).href)
  const ctx = new Context()
  const tools = new Map(), sections = new Map(), blocks = new Map()
  const routes = new Map(), commands = new Map()
  const handles = new Map(), definitions = new Map()
  let deprecatedReads = 0, routeAdds = 0, routeRemoves = 0, commandAdds = 0, commandRemoves = 0
  const register = (map, key, value) => {
    assert.equal(map.has(key), false, `duplicate contribution: ${key}`)
    map.set(key, value)
    return () => map.delete(key)
  }
  class ObservedProjectionRegistry extends SessionProjectionRegistry {
    async register(definition) {
      const handle = await super.register(definition)
      handles.set(definition.key, handle)
      definitions.set(definition.key, definition)
      return handle
    }
    stateOf() {
      deprecatedReads += 1
      throw new Error('production apply must read its awaited private handle')
    }
  }
  let pluginFiber, lateFiber
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(ObservedProjectionRegistry)
    await ctx.plugin(TokenMeter)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(DeterministicSummaryEngine)
    pluginFiber = ctx.plugin(plugin, {})
    assert.equal(tools.size, 0, 'hard-injected plugin must wait for tools and systemPrompt')
    assert.equal(handles.has('sessionHandoffPressure'), false)
    await ctx.plugin(function testContributionServices(child) {
      child.provide('tools', { register: value => register(tools, value.name, value) })
      child.provide('systemPrompt', {
        section: value => register(sections, value.name, value),
        context: value => register(blocks, value.name, value),
      })
    })
    await pluginFiber
    assert.equal(pluginFiber.state, 2, 'the entire production async apply must reach ready')
    const handle = handles.get('sessionHandoffPressure')
    assert.ok(handle, 'ready must include the actual awaited projection handle')
    assert.equal(definitions.get('sessionHandoffPressure').stateVersion, 5)
    assert.deepEqual([...tools.keys()].sort(), ['handoff_native_mode', 'session_handoff'])
    assert.equal(sections.size, 1)
    assert.equal(blocks.size, 1)
    assert.equal(routes.size, 0, 'late optional webServer was not available at activation')
    assert.equal(commands.size, 0, 'late optional commands was not available at activation')
    const session = ctx.sessions.create(randomUUID(), { meta: { cwd: process.cwd() } })
    appendHistory(session)
    session.append('turn/start', { turn: 7 })
    session.append('step/start', { turn: 7, step: 1 })
    const projected = handle.stateOf(session)
    assert.equal(projected.sessionId, session.id)
    assert.equal(projected.turn, 7)
    assert.equal(projected.step, 1)
    const agent = { session, options: {} }
    const pressure = blocks.get('session-handoff-pressure').text({ agent })
    assert.ok(pressure.length > 0, 'registered context block must read the private projection')
    assert.equal(deprecatedReads, 0)
    let nextCalls = 0
    assert.equal(await ctx.waterfall('agent/pre-step', { agent, signal: new AbortController().signal }, async () => {
      nextCalls += 1
      return 'official-next-step'
    }), 'official-next-step')
    assert.equal(nextCalls, 1)
    assert.deepEqual(markerEvents(session), [], 'below-threshold production listener must not compact')
    const lateServices = function testLateOptionalServices(child) {
      child.provide('webServer', { register(value) {
        routeAdds += 1
        const release = register(routes, value.path, value)
        return () => { routeRemoves += 1; release() }
      } })
      child.provide('commands', { register(value) {
        commandAdds += 1
        const release = register(commands, value.name, value)
        return () => { commandRemoves += 1; release() }
      } })
    }
    lateFiber = ctx.plugin(lateServices)
    await lateFiber
    await Promise.all([...ctx.registry.values()].flatMap(runtime => [...runtime.fibers]).map(fiber => fiber.await()))
    assert.equal(routeAdds, 1, 'real ctx.inject must notice the late webServer')
    assert.equal(commandAdds, 1, 'real ctx.inject must notice the late commands service')
    assert.equal(routes.size, 1)
    assert.equal(commands.size, 1)
    let statusCode, statusBody
    routes.get('/handoff-native/status').handler({ method: 'GET' }, {
      writeHead(code) { statusCode = code }, end(value) { statusBody = JSON.parse(value) },
    })
    assert.equal(statusCode, 200)
    assert.deepEqual(statusBody.thresholds, { turns: 85, steps: 94, context: .9 })
    assert.equal(statusBody.available, true)
    assert.equal(statusBody.enabled, true)
    assert.equal((await commands.get('handoff-native').handler({ rawInput: 'status' })).kind, 'success')
    await lateFiber.dispose()
    assert.equal(routes.size, 0, 'service unload must release its injected route')
    assert.equal(commands.size, 0, 'service unload must release its injected command')
    assert.equal(routeRemoves, 1)
    assert.equal(commandRemoves, 1)
    lateFiber = ctx.plugin(lateServices)
    await lateFiber
    await Promise.all([...ctx.registry.values()].flatMap(runtime => [...runtime.fibers]).map(fiber => fiber.await()))
    assert.equal(routes.size, 1, 'service return must reinstall exactly one route')
    assert.equal(commands.size, 1)
    await pluginFiber.dispose()
    assert.equal(tools.size, 0)
    assert.equal(sections.size, 0)
    assert.equal(blocks.size, 0)
    assert.equal(routes.size, 0, 'whole-plugin unload must release its injected route')
    assert.equal(commands.size, 0, 'whole-plugin unload must release its injected command')
    assert.deepEqual([routeAdds, routeRemoves, commandAdds, commandRemoves], [2, 2, 2, 2])
    assert.equal(deprecatedReads, 0, 'no deprecated registry-level stateOf reads')
    console.log(JSON.stringify({ productionApply: 'PASS', cordis: 'real Context + plugin + provide + inject', projectionVersion: 5, privateHandle: true, lateServiceAdds: [routeAdds, commandAdds], lateServiceRemoves: [routeRemoves, commandRemoves], contributionsAfterUnload: [tools.size, sections.size, blocks.size, routes.size, commands.size] }))
  } finally {
    await ctx.fiber.dispose()
  }
})
