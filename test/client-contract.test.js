import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const helpers = source.split('// BEGIN CLIENT ACTION HELPERS')[1]?.split('// END CLIENT ACTION HELPERS')[0]
assert.ok(helpers, 'the tested action helpers must come from the shipped client')
const helperCode = helpers.slice(helpers.indexOf('\n'))

// Run only the real pure helpers and action callbacks. There is no React or
// DOM implementation here, and these tests do not claim visual verification.
function actionRuntime(bindings = {}) {
  const context = vm.createContext({
    setTimeout, clearTimeout, REQUEST_TIMEOUT_MS: 15000,
    ...bindings,
  })
  vm.runInContext(helperCode, context)
  return {
    context,
    call(name, ...args) {
      return context[name](...args)
    },
    action(name) {
      const marker = `const ${name} = React.useCallback(`
      const start = source.indexOf(marker)
      assert.notEqual(start, -1, `${name} must exist in the client`)
      const end = source.indexOf('\n      }, [', start)
      assert.notEqual(end, -1, `${name} callback must have an explicit boundary`)
      return vm.runInContext(`(${source.slice(start + marker.length, end)}\n})`, context)
    },
  }
}

const nextMicrotasks = () => new Promise((resolve) => setImmediate(resolve))
function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}
function manualClock() {
  let id = 0
  const pending = new Map()
  return {
    pending,
    setTimeout(fn) { pending.set(++id, fn); return id },
    clearTimeout(key) { pending.delete(key) },
    fire() {
      const entries = [...pending]
      pending.clear()
      for (const [, fn] of entries) fn()
    },
  }
}
const messages = { unavailable: 'service unavailable', timeout: 'unknown acceptance', invalid: 'invalid receipt' }
const preview = Object.freeze({ prompt: 'The exact instruction the user reviewed.', requestId: 'request-1' })

test('handoff placeholder resolution preserves the reviewed wording and selected mode', () => {
  const runtime = actionRuntime()
  const template = '{level}: {pct}; {turn} turns, {step} steps; again {turn}'
  assert.equal(runtime.call('resolveHandoffPrompt', template, {
    context: '18%', turn: 4, step: 66, level: 'Healthy', modeInstruction: 'agentPreset: creator',
  }), 'Healthy: 18%; 4 turns, 66 steps; again 4\n\nagentPreset: creator')
  assert.equal(template, '{level}: {pct}; {turn} turns, {step} steps; again {turn}')
})

test('first click freezes resolved prompt and source without sending or touching the composer', () => {
  let snapshot
  const runtime = actionRuntime({
    handoffAvailable: true, succeeded: false, pending: false,
    handoffRequestRef: { current: null }, presets: [], preset: '', nativeEnabled: true,
    activePrompt: 'Saved custom {pct}, {turn}, {step}, {level}', customPrompt: 'Saved custom', configuredPrompt: '',
    ratio: 0.18, turn: 4, step: 66, level: 'low',
    pct: (ratio) => `${Math.round(ratio * 100)}%`, levelLabel: () => 'Healthy',
    t: (key) => key, crypto: { randomUUID: () => 'frozen-request' },
    setPreview: (value) => { snapshot = value }, setHandoffSend() {},
    getRemote: () => { throw new Error('first click must not submit') },
  })
  runtime.action('beginHandoffPreview')()
  assert.ok(Object.isFrozen(snapshot))
  assert.equal(snapshot.prompt, 'Saved custom 18%, 4, 66, Healthy')
  assert.equal(snapshot.source, 'previewSourceCustom')
  assert.equal(snapshot.requestId, 'frozen-request')
  runtime.context.activePrompt = 'different prompt'
  runtime.context.turn = 99
  assert.equal(snapshot.prompt, 'Saved custom 18%, 4, 66, Healthy')
  assert.doesNotMatch(source, /inputActions\.(?:setDraft|submit)\s*\(/)
})

test('confirmed handoff uses only an explicit queued text message and waits for accepted=true', async () => {
  const receipt = deferred()
  const calls = []
  const runtime = actionRuntime()
  let settled = false
  const sent = runtime.call('submitHandoffRequest', {
    session: { prompt: (request) => { calls.push(request); return receipt.promise } },
  }, preview, 'session-1', messages).then(() => { settled = true })
  await nextMicrotasks()
  assert.equal(settled, false)
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), {
    requestId: 'request-1', sessionId: 'session-1', mode: 'queue',
    content: [{ type: 'text', text: preview.prompt }],
  })
  receipt.resolve({ ok: true, value: { accepted: true } })
  await sent
  assert.equal(settled, true)
})

test('missing service, Host rejection and malformed acceptance never report a successful send', async () => {
  const runtime = actionRuntime()
  await assert.rejects(runtime.call('submitHandoffRequest', {}, preview, 'session-1', messages), /service unavailable/)
  for (const [reply, reason] of [
    [{ ok: false, error: { message: 'access denied' } }, /access denied/],
    [{ ok: true, value: { accepted: false } }, /invalid receipt/],
    [{ ok: true }, /invalid receipt/],
    [undefined, /invalid receipt/],
  ]) {
    await assert.rejects(runtime.call('submitHandoffRequest', {
      session: { prompt: async () => reply },
    }, preview, 'session-1', messages), reason)
  }
})

test('an unacknowledged handoff times out and a late acceptance cannot turn it into success', async () => {
  const clock = manualClock()
  const receipt = deferred()
  const runtime = actionRuntime(clock)
  let accepted = false
  const request = runtime.call('submitHandoffRequest', {
    session: { prompt: () => receipt.promise },
  }, preview, 'session-1', messages).then(() => { accepted = true })
  await nextMicrotasks()
  clock.fire()
  await assert.rejects(request, /unknown acceptance/)
  receipt.resolve({ ok: true, value: { accepted: true } })
  await nextMicrotasks()
  assert.equal(accepted, false)
  assert.equal(clock.pending.size, 0)
})

test('confirmed action sets sent only after acknowledgement and ignores completion after disposal', async () => {
  const receipt = deferred()
  const statuses = []
  const ref = { current: null }
  let sent = false
  const runtime = actionRuntime({
    preview, succeeded: false, pending: false, handoffRequestRef: ref,
    getRemote: () => ({ session: { prompt: () => receipt.promise } }), sessionId: 'session-1',
    setHandoffSend: (value) => statuses.push(value.status), setSent: () => { sent = true },
    setPreview() {}, closePanel() {}, t: (key) => key,
  })
  const operation = runtime.action('confirmHandoff')()
  await nextMicrotasks()
  assert.deepEqual(statuses, ['sending'])
  assert.equal(sent, false)
  ref.current = null // the actual component cleanup invalidates pending requests
  receipt.resolve({ ok: true, value: { accepted: true } })
  await operation
  assert.equal(sent, false)
  assert.deepEqual(statuses, ['sending'])
  // A still-mounted confirmation with a valid receipt may now commit sent.
  await runtime.action('confirmHandoff')()
  assert.equal(sent, true)
  assert.deepEqual(statuses, ['sending', 'sending', 'accepted'])
})

test('native toggle releases a timed-out request and ignores its late result while a new request is active', async () => {
  const clock = manualClock()
  const first = deferred()
  const second = deferred()
  const ref = { current: null }
  const statuses = []
  let calls = 0
  const runtime = actionRuntime({
    ...clock, nativeCanToggle: true, nativeEnabled: true, nativeRequestRef: ref,
    executeNativeMode: () => (++calls === 1 ? first.promise : second.promise),
    setNativeSave: (value) => statuses.push(value.status), t: (key) => key,
  })
  const toggle = runtime.action('toggleNativeMode')
  const initial = toggle()
  await nextMicrotasks()
  clock.fire()
  await initial
  assert.deepEqual(statuses, ['saving', 'error'])
  assert.equal(ref.current, null)
  const retry = toggle()
  await nextMicrotasks()
  const newIdentity = ref.current
  first.resolve({ result: { kind: 'success', text: 'old response' } })
  await nextMicrotasks()
  assert.equal(ref.current, newIdentity)
  assert.deepEqual(statuses, ['saving', 'error', 'saving'])
  second.resolve({ result: { kind: 'success', text: 'new response' } })
  await retry
  assert.deepEqual(statuses, ['saving', 'error', 'saving', 'confirming'])
  assert.equal(clock.pending.size, 0)
  // Projection confirmation remains separate; an RPC receipt alone is not Saved.
  assert.equal(statuses.includes('success'), false)
})

test('manual opening of a completed handoff is available while native scheduling stays on', () => {
  const opened = []
  const runtime = actionRuntime({
    view: { newSessionId: 'new-session' }, nativeEnabledRef: { current: true },
    getUiWorkspace: () => ({ openSession: (id) => opened.push(id) }),
    getSessions: () => ({}), setHandoffSend() {}, t: (key) => key,
  })
  runtime.action('openNewSession')()
  assert.deepEqual(opened, ['new-session'])
  const condition = source.match(/const canOpen = ([^\n]+)/)?.[1]
  assert.ok(condition)
  assert.doesNotMatch(condition, /nativeEnabled/)
  assert.match(source, /canOpen \? t\('openNew'\)/)
})

test('source contract retains the closed strip and adds nonmodal focus, status and error wrapping', () => {
  assert.match(source, /\[open, setOpen\] = React\.useState\(false\)/)
  assert.match(source, /nativeEnabled \? t\('manualHandoff'\)/)
  assert.match(source, /'aria-controls': open \? panelId/)
  assert.match(source, /'aria-modal': 'false'/)
  assert.match(source, /'aria-live': 'polite'/)
  assert.match(source, /triggerRef\.current\?\.focus\(\)/)
  assert.match(source, /closePanel\(false\)/)
  assert.match(source, /\.dsh-handoff-status-copy \{ min-width: 0; \}/)
  assert.match(source, /\.dsh-handoff-status-copy p,[\s\S]*?overflow-wrap: anywhere/)
})
