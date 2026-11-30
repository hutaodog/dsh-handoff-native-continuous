import test from 'node:test'
import assert from 'node:assert/strict'
import { createNativeController, nativeInitialState, foldNativeEvent } from '../native-compaction.js'

const event = (type, id, extra = {}) => ({ type, time: 1000, data: { compactionId: id, ...extra } })
const initial = () => ({ sessionId: 'readiness-test', turn: 90, step: 200, ...nativeInitialState() })

test('orphan and mismatched summaries cannot manufacture a successful counter reset', () => {
  const start = initial()
  assert.equal(foldNativeEvent(start, event('compaction/summary', 'orphan')), start)
  assert.equal(foldNativeEvent(start, event('compaction/end', 'orphan')), start)
  let state = foldNativeEvent(start, event('compaction/start', 'active'))
  state = foldNativeEvent(state, event('compaction/summary', 'other'))
  assert.equal(state.nativeSummaryId, null)
  state = foldNativeEvent(state, event('compaction/end', 'active'))
  assert.equal(state.nativeCompactions, 0)
  assert.equal(state.nativeBaseStep, 0)
})

test('a completed transaction counts once even if its end is replayed twice', () => {
  let state = foldNativeEvent(initial(), event('compaction/start', 'active'))
  state = foldNativeEvent(state, event('compaction/summary', 'active'))
  state = foldNativeEvent(state, event('compaction/end', 'active'))
  assert.equal(state.nativeCompactions, 1)
  assert.equal(foldNativeEvent(state, event('compaction/end', 'active')), state)
})

test('optional services register after readiness and release on service replacement and unload', () => {
  const watchers = new Map(), services = {}, handlers = new Set()
  const counts = { route: 0, command: 0 }
  const ctx = {
    on: (_name, handler) => { handlers.add(handler); return () => handlers.delete(handler) },
    get: name => services[name],
    inject: ([name], register) => {
      let cleanup
      const refresh = () => {
        cleanup?.(); cleanup = undefined
        if (services[name]) cleanup = register({ get: key => services[key] })
      }
      watchers.set(name, refresh); refresh()
      return { dispose() { cleanup?.(); cleanup = undefined; watchers.delete(name) } }
    },
  }
  const controller = createNativeController(ctx, { nativeCompactionEnabled: true }, { getState: initial })
  const dispose = controller.install()
  assert.equal(counts.route, 0)
  assert.equal(counts.command, 0)
  const service = key => ({ register: () => { counts[key]++; return () => counts[key]-- } })
  services.webServer = service('route'); watchers.get('webServer')()
  services.commands = service('command'); watchers.get('commands')()
  assert.deepEqual(counts, { route: 1, command: 1 })
  services.webServer = service('route'); watchers.get('webServer')()
  assert.equal(counts.route, 1)
  dispose()
  assert.deepEqual(counts, { route: 0, command: 0 })
  assert.equal(watchers.size, 0)
  assert.equal(handlers.size, 0)
})
