/**
 * The built host entry is a plain ESM cordis plugin: `apply(ctx)` registers the load-marker effect
 * and the app effect (storage → Facade → routes → recovery, design 5.3). A fake context stands in
 * for cordis; without a storage facility the app effect logs `storage.unavailable` and still
 * registers the liveness routes.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

interface HostPlugin {
  name: string
  inject: readonly string[]
  apply: (ctx: unknown) => void
}

// lib/ is build output without declarations; a computed specifier keeps the import untyped.
const plugin = (await import(new URL('../../lib/index.js', import.meta.url).href)) as HostPlugin

interface FakeEffect {
  label: string | undefined
  dispose: () => void
}

interface FakeEffectAsync extends FakeEffect {
  readonly dispose: () => void | Promise<void>
}

function fakeContext(): { ctx: Record<string, unknown>; logs: unknown[][]; errors: unknown[][]; effects: FakeEffectAsync[]; routes: string[] } {
  const logs: unknown[][] = []
  const errors: unknown[][] = []
  const effects: FakeEffectAsync[] = []
  const routes: string[] = []
  const ctx = {
    logger: () => ({
      info: (...args: unknown[]) => { logs.push(args) },
      error: (...args: unknown[]) => { errors.push(args) },
    }),
    effect: (execute: () => unknown, label?: string) => {
      const disposed = execute() as { dispose?: () => unknown } | (() => unknown) | undefined
      const dispose = typeof disposed === 'function' ? disposed : () => (disposed as { dispose?: () => unknown } | undefined)?.dispose?.()
      effects.push({ label, dispose: () => { void dispose() } })
      return dispose
    },
    on: () => () => undefined,
    // No `storageDomain`: the app effect reports the outage instead of throwing (F16).
    storageDomain: undefined,
    webServer: { register: (route: { path: string }) => { routes.push(route.path); return () => undefined } },
  }
  return { ctx, logs, errors, effects, routes }
}

test('exports the plugin shape dsh loads', () => {
  assert.equal(plugin.name, 'dsh-bot-rooms')
  assert.deepEqual(plugin.inject, ['storageDomain', 'webServer'])
  assert.equal(typeof plugin.apply, 'function')
})

test('apply registers the load marker, then the app effect (routes even without storage) and logs the outage', async () => {
  const { ctx, logs, errors, effects, routes } = fakeContext()
  plugin.apply(ctx)
  assert.equal(effects.length, 2)
  assert.equal(effects[0]?.label, 'bot-rooms: load marker')
  assert.equal(logs[0]?.[0], 'bot-rooms.plugin.loaded')
  assert.equal(effects[1]?.label, 'bot-rooms: app')
  await new Promise((resolve) => { setTimeout(resolve, 20) })
  assert.ok(routes.includes('/dsh-bot-rooms/api/ping') && routes.includes('/dsh-bot-rooms/api/events'))
  assert.equal(routes.includes('/dsh-bot-rooms/api/cmd'), false, 'no Facade routes without storage')
  assert.ok(errors.some((entry) => entry[0] === 'bot-rooms.storage.unavailable'))
  assert.ok(logs.some((entry) => entry[0] === 'bot-rooms.routes.registered'))
})

test('disposing the effect logs bot-rooms.plugin.unloaded', () => {
  const { ctx, logs, effects } = fakeContext()
  plugin.apply(ctx)
  void effects[0]?.dispose()
  assert.deepEqual(logs.map(entry => entry[0]).slice(0, 1), ['bot-rooms.plugin.loaded'])
  assert.ok(logs.some((entry) => entry[0] === 'bot-rooms.plugin.unloaded'))
})
