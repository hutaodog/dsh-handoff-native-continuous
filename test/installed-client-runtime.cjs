'use strict'

// Regression for Cordis namespace guards used by the composer status strip.
// This boots the installed Cordis runtime and real Cordis-owned services; it
// has no React/DOM emulation, network, package install, or profile mutation.
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { join } = require('node:path')
const { readFileSync } = require('node:fs')
const test = require('node:test')

const bundleRoot = join(__dirname, '..')
const bundleManifest = JSON.parse(readFileSync(join(bundleRoot, 'package.json'), 'utf8'))
assert.ok(
  bundleManifest.dsh?.client?.inject?.includes('@deepseek-ai/dsh-api-remotes'),
  'client module order must load the official API remotes before this bundle',
)
const shippedClient = readFileSync(join(bundleRoot, 'client.js'), 'utf8')
const clientPluginBlock = shippedClient.match(/return\s*\{\s*\/\/ Cordis guards remote namespaces[\s\S]*?inject:\s*(\[[^\]]*\]),\s*apply\(ctx\)/)
assert.ok(clientPluginBlock, 'shipped client plugin must retain its Cordis inject declaration')
const shippedClientInject = Array.from(clientPluginBlock[1].matchAll(/'([^']+)'/g), match => match[1])
assert.deepEqual(shippedClientInject, ['slots', 'remote', 'remote.commands', 'remote.session'])

const installDir = process.env.DSH_INSTALL_DIR
if (!installDir) {
  throw new Error('installed-client-runtime.cjs requires DSH_INSTALL_DIR pointing at the running DSH installation')
}
const installedRequire = createRequire(join(installDir, 'package.json'))
const { Context, Service } = installedRequire('@deepseek-ai/cordis')

class SlotsService extends Service {
  constructor(ctx) { super(ctx, 'slots') }
}

// The root plus dotted namespace services deliberately use Cordis's actual
// Service registration, tracking proxy and inject enforcement. The dotted
// keys mirror the services created by DSH's Remote gateway; local methods keep
// this regression offline while exercising the same property-resolution path.
class RemoteRootService extends Service {
  constructor(ctx) { super(ctx, 'remote') }
}
class CommandsNamespaceService extends Service {
  constructor(ctx) { super(ctx, 'remote.commands') }
  execute() { return 'commands-ready' }
}
class SessionNamespaceService extends Service {
  constructor(ctx) { super(ctx, 'remote.session') }
  prompt() { return 'session-ready' }
}

function remoteNamespaces(ctx) {
  new CommandsNamespaceService(ctx)
  new SessionNamespaceService(ctx)
}

async function nextTurn() {
  await new Promise(resolve => setImmediate(resolve))
}
async function waitFor(predicate, label) {
  for (let i = 0; i < 30; i += 1) {
    if (predicate()) return
    await nextTurn()
  }
  assert.fail(`timed out waiting for ${label}`)
}

test('real installed Cordis enforces remote namespace inject and recovers on late mount/unload', { timeout: 10000 }, async () => {
  const ctx = new Context()
  let namespaceFiber
  let returningNamespaceFiber
  let clientFiber
  let wrongDependencyDenials = 0
  let clientStarts = 0
  try {
    await ctx.plugin(SlotsService)
    await ctx.plugin(RemoteRootService)
    namespaceFiber = ctx.plugin(remoteNamespaces)
    await namespaceFiber

    // Reproduce the shipped pre-fix dependency list: the root lookup itself is
    // legal, but reading the registered dotted Cordis namespace is not.
    const slotsOnlyConsumer = ctx.plugin({
      name: 'session-handoff-slots-only-regression',
      inject: ['slots'],
      apply(clientCtx) {
        const remote = clientCtx.get('remote')
        assert.ok(remote, 'ctx.get(remote) should retrieve the installed root service')
        assert.throws(
          () => remote.commands.execute(),
          /cannot get property "remote\.commands" without inject/,
        )
        assert.throws(
          () => remote.session.prompt(),
          /cannot get property "remote\.session" without inject/,
        )
        wrongDependencyDenials += 1
      },
    })
    await slotsOnlyConsumer
    assert.equal(wrongDependencyDenials, 1, 'slots-only consumer must reproduce the exact commands namespace guard')
    await slotsOnlyConsumer.dispose()

    // Remove the dotted services, then prove an appropriately injected client
    // remains parked until both late services exist, activates, unloads with
    // their owner, and becomes ready again when that owner returns.
    await namespaceFiber.dispose()
    namespaceFiber = undefined
    function correctedConsumer(clientCtx) {
      const remote = clientCtx.get('remote')
      assert.equal(remote.commands.execute(), 'commands-ready')
      assert.equal(remote.session.prompt(), 'session-ready')
      clientStarts += 1
    }
    correctedConsumer.inject = shippedClientInject
    clientFiber = ctx.plugin(correctedConsumer)
    await nextTurn()
    assert.equal(clientStarts, 0, 'consumer must wait for both dotted services')

    namespaceFiber = ctx.plugin(remoteNamespaces)
    await namespaceFiber
    await waitFor(() => clientStarts === 1, 'client activation after namespace mount')

    await namespaceFiber.dispose()
    namespaceFiber = undefined
    assert.equal(clientFiber.state, 0, 'consumer must return to PENDING when its required namespaces unload')

    returningNamespaceFiber = ctx.plugin(remoteNamespaces)
    await returningNamespaceFiber
    await waitFor(() => clientStarts === 2 && clientFiber.state === 2, 'client readiness after namespace owner returns')

    assert.equal(clientStarts, 2)
    console.log(JSON.stringify({
      installedClientRuntime: 'PASS',
      cordisVersion: installedRequire('@deepseek-ai/cordis/package.json').version,
      cordis: 'real Context + plugin fibers + Service registrations + inject guard',
      oldSlotsOnlyGuard: 'PASS: cannot get property "remote.commands" without inject',
      correctedInject: ['slots', 'remote', 'remote.commands', 'remote.session'],
      correctedNamespaceReads: ['remote.commands.execute', 'remote.session.prompt'],
      lifecycle: { starts: clientStarts, pendingAfterUnload: true, reactivatedAfterRemount: true },
      network: 'none',
    }))
  } finally {
    await ctx.fiber.dispose()
  }
})
