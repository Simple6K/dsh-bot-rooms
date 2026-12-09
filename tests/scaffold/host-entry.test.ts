/**
 * The built host entry is a plain ESM cordis plugin: `apply(ctx)` registers one labelled effect
 * that logs the load marker and nothing else (S0). A fake context stands in for cordis.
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

function fakeContext(): { ctx: Record<string, unknown>; logs: unknown[][]; effects: FakeEffect[] } {
  const logs: unknown[][] = []
  const effects: FakeEffect[] = []
  const ctx = {
    logger: () => ({ info: (...args: unknown[]) => { logs.push(args) } }),
    effect: (execute: () => () => void, label?: string) => {
      const dispose = execute()
      effects.push({ label, dispose })
      return dispose
    },
  }
  return { ctx, logs, effects }
}

test('exports the plugin shape dsh loads', () => {
  assert.equal(plugin.name, 'dsh-bot-rooms')
  assert.deepEqual(plugin.inject, [])
  assert.equal(typeof plugin.apply, 'function')
})

test('apply registers a single effect that logs bot-rooms.plugin.loaded', () => {
  const { ctx, logs, effects } = fakeContext()
  plugin.apply(ctx)
  assert.equal(effects.length, 1)
  assert.equal(effects[0]?.label, 'bot-rooms: load marker')
  assert.equal(logs.length, 1)
  assert.equal(logs[0]?.[0], 'bot-rooms.plugin.loaded')
})

test('disposing the effect logs bot-rooms.plugin.unloaded', () => {
  const { ctx, logs, effects } = fakeContext()
  plugin.apply(ctx)
  effects[0]?.dispose()
  assert.deepEqual(logs.map(entry => entry[0]), ['bot-rooms.plugin.loaded', 'bot-rooms.plugin.unloaded'])
})
