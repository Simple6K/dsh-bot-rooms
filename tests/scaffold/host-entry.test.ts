/**
 * The built host entry is a plain ESM cordis plugin: `apply(ctx)` registers the load-marker effect
 * and the app effect (storage → Facade → routes → recovery, design 5.3). A fake context stands in
 * for cordis; without a storage facility the app effect logs `storage.unavailable` and still
 * registers the liveness routes and the token-guarded CLI routes.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { waitFor } from '../helpers/app-harness.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { CLI_VERBS } from '../../shared/protocol/routes.ts'
import { MAX_TIMER_MS } from '../../host/turns/index.ts'

interface HostPlugin {
  name: string
  inject: readonly string[]
  apply: (ctx: unknown) => void
  /** The cordis plugin config schema (schemastery): calling it validates and fills the defaults. */
  Config?: (input: unknown) => ConfigShape
}

interface ConfigShape {
  items: { autoCreate: boolean }
  readonly sessions: { readonly maxOpen: number }
  readonly turns: { readonly maxWallMs: number; readonly maxForks: number }
  readonly workers: { readonly followUpRoundsMax: number }
  readonly handoffs: { readonly depthMax: number }
}

// lib/ is build output without declarations; a computed specifier keeps the import untyped.
const plugin = (await import(new URL('../../lib/index.js', import.meta.url).href)) as HostPlugin

interface FakeEffect {
  readonly label: string | undefined
  /** Waits for a still-starting effect, then runs its disposer (cordis settles a `Promise<Disposable>` first). */
  dispose: () => Promise<void>
}

interface FakeHost {
  readonly ctx: Record<string, unknown>
  readonly logs: unknown[][]
  readonly errors: unknown[][]
  readonly effects: FakeEffect[]
  readonly routes: string[]
  /** `$DSH_HOME/dsh-bot-rooms/cli.json` of this fake host. */
  readonly tokenFile: string
}

/**
 * `apply` mints the CLI token and writes `$DSH_HOME/dsh-bot-rooms/cli.json`; `$DSH_HOME` is the real
 * `~/.dsh` for every profile, so the test points it at a temp dir — otherwise it would overwrite the
 * token file of a dsh running on this machine — and removes the dir afterwards.
 */
async function withFakeHost(run: (host: FakeHost) => Promise<void> | void): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'dsh-bot-rooms-home-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    await run(fakeHost(home))
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
}

function fakeHost(home: string): FakeHost {
  const logs: unknown[][] = []
  const errors: unknown[][] = []
  const effects: FakeEffect[] = []
  const routes: string[] = []
  const ctx = {
    logger: () => ({
      info: (...args: unknown[]) => { logs.push(args) },
      error: (...args: unknown[]) => { errors.push(args) },
    }),
    effect: (execute: () => unknown, label?: string) => {
      let dispose: () => unknown = () => undefined
      const started = Promise.resolve(execute()).then((result) => {
        dispose = typeof result === 'function' ? (result as () => unknown) : () => (result as { dispose?: () => unknown } | undefined)?.dispose?.()
      })
      const runDispose = async (): Promise<void> => { await started; await dispose() }
      effects.push({ label, dispose: runDispose })
      return runDispose
    },
    on: () => () => undefined,
    // `ctx.get(name)` is cordis' optional service read (`reflect.ts:280`); no `subprocess` service here.
    get: () => undefined,
    // No `storageDomain`: the app effect reports the outage instead of throwing (F16).
    storageDomain: undefined,
    webServer: { register: (route: { path: string }) => { routes.push(route.path); return () => undefined } },
  }
  return { ctx, logs, errors, effects, routes, tokenFile: join(home, 'dsh-bot-rooms', 'cli.json') }
}

test('exports the plugin shape dsh loads', () => {
  assert.equal(plugin.name, 'dsh-bot-rooms')
  assert.deepEqual(plugin.inject, ['storageDomain', 'webServer'])
  assert.equal(typeof plugin.apply, 'function')
})

test('the config schema defaults turns.maxWallMs to the LIMITS ceiling, keeps a user value, and refuses one under a minute (design 008 K2)', () => {
  assert.equal(typeof plugin.Config, 'function')
  const defaults = plugin.Config!({})
  assert.equal(defaults.items.autoCreate, true)
  assert.equal(plugin.Config!({ items: { autoCreate: false } }).items.autoCreate, false)
  assert.equal(defaults.turns.maxWallMs, LIMITS.turnWallMaxMs)
  assert.equal(defaults.sessions.maxOpen, LIMITS.sessionsOpenMax, 'the sessions.maxOpen default is unchanged')
  assert.equal(plugin.Config!({ turns: { maxWallMs: 3_600_000 } }).turns.maxWallMs, 3_600_000)
  assert.throws(() => plugin.Config!({ turns: { maxWallMs: 30_000 } }), /60/u, 'the ceiling cannot be switched off through a tiny value')
  // Above Node's longest timer the deadline timer would fire at once and spin, so the bound is part of the schema.
  assert.equal(plugin.Config!({ turns: { maxWallMs: MAX_TIMER_MS } }).turns.maxWallMs, MAX_TIMER_MS, 'the bound itself is kept')
  assert.throws(() => plugin.Config!({ turns: { maxWallMs: MAX_TIMER_MS + 1 } }), /2147483647/u, 'one ms over the longest timer is refused')
  assert.throws(() => plugin.Config!({ turns: { maxWallMs: Number.POSITIVE_INFINITY } }), /2147483647/u, 'Infinity is refused like any other over-bound value')
})

test('the config schema defaults turns.maxForks to LIMITS (design 011 F2), keeps a user value (0 = never fork) and refuses more than the hard max', () => {
  const defaults = plugin.Config!({})
  assert.equal(defaults.turns.maxForks, LIMITS.turnForksMax)
  assert.equal(defaults.turns.maxForks, 2, 'trunk + 2 fork lines = the user\'s 3 lines')
  assert.equal(defaults.turns.maxWallMs, LIMITS.turnWallMaxMs, 'the other key of the section is unchanged')
  assert.equal(plugin.Config!({ turns: {} }).turns.maxForks, LIMITS.turnForksMax, 'an empty section gets the default')
  assert.equal(plugin.Config!({ turns: { maxForks: 0 } }).turns.maxForks, 0, '0 is the rollback switch: never fork, queue as before')
  assert.equal(plugin.Config!({ turns: { maxForks: LIMITS.turnForksHardMax } }).turns.maxForks, LIMITS.turnForksHardMax, 'the hard max itself is kept')
  assert.throws(() => plugin.Config!({ turns: { maxForks: LIMITS.turnForksHardMax + 1 } }), /8/u, 'one over the hard max is refused')
  assert.throws(() => plugin.Config!({ turns: { maxForks: -1 } }), 'a negative count is refused')
  assert.throws(() => plugin.Config!({ turns: { maxForks: Number.POSITIVE_INFINITY } }))
})

test('the config schema defaults workers.followUpRoundsMax to LIMITS (design 010 D5), keeps a user value and refuses anything under one round', () => {
  const defaults = plugin.Config!({})
  assert.equal(defaults.workers.followUpRoundsMax, LIMITS.workerFollowUpRoundsMax)
  assert.equal(defaults.workers.followUpRoundsMax, 5)
  assert.equal(defaults.sessions.maxOpen, LIMITS.sessionsOpenMax, 'the other sections are unchanged')
  assert.equal(plugin.Config!({ workers: { followUpRoundsMax: 2 } }).workers.followUpRoundsMax, 2)
  assert.equal(plugin.Config!({ workers: {} }).workers.followUpRoundsMax, LIMITS.workerFollowUpRoundsMax, 'an empty section gets the default')
  // The limit cannot be switched off through 0 (a lineage with no rounds at all would refuse every follow-up).
  assert.throws(() => plugin.Config!({ workers: { followUpRoundsMax: 0 } }))
  assert.throws(() => plugin.Config!({ workers: { followUpRoundsMax: -1 } }))
})

test('the config schema defaults handoffs.depthMax to LIMITS (DECISIONS O), keeps a user value (32 for the issue-fix room) and refuses 0 and more than the hard max', () => {
  const defaults = plugin.Config!({})
  assert.equal(defaults.handoffs.depthMax, LIMITS.handoffDepthMax)
  assert.equal(defaults.handoffs.depthMax, 3)
  assert.equal(LIMITS.handoffDepthHardMax, 64)
  assert.equal(defaults.workers.followUpRoundsMax, LIMITS.workerFollowUpRoundsMax, 'the other sections are unchanged')
  assert.equal(plugin.Config!({ handoffs: { depthMax: 32 } }).handoffs.depthMax, 32)
  assert.equal(plugin.Config!({ handoffs: {} }).handoffs.depthMax, LIMITS.handoffDepthMax, 'an empty section gets the default')
  assert.equal(plugin.Config!({ handoffs: { depthMax: LIMITS.handoffDepthHardMax } }).handoffs.depthMax, LIMITS.handoffDepthHardMax, 'the hard max itself is kept')
  // The cap cannot be switched off through 0 (a chain that hands nothing on at depth 0 is not a hand-off feature).
  assert.throws(() => plugin.Config!({ handoffs: { depthMax: 0 } }))
  assert.throws(() => plugin.Config!({ handoffs: { depthMax: LIMITS.handoffDepthHardMax + 1 } }), /64/u, 'one over the hard max is refused')
  assert.throws(() => plugin.Config!({ handoffs: { depthMax: -1 } }))
})

test('apply registers the load marker, then the app effect (liveness + CLI routes even without storage) and logs the outage', async () => {
  await withFakeHost(async (host) => {
    const { ctx, logs, errors, effects, routes, tokenFile } = host
    plugin.apply(ctx)
    assert.equal(effects.length, 2)
    assert.equal(effects[0]?.label, 'bot-rooms: load marker')
    assert.equal(logs[0]?.[0], 'bot-rooms.plugin.loaded')
    assert.equal(effects[1]?.label, 'bot-rooms: app')
    await waitFor(() => logs.map((entry) => entry[0]), (events) => events.includes('bot-rooms.routes.registered'), 'routes registered', 5_000)
    assert.deepEqual(logs.find(entry => entry[0] === 'bot-rooms.effect.summary')?.[1], { available: false })
    assert.ok(routes.includes('/dsh-bot-rooms/api/ping') && routes.includes('/dsh-bot-rooms/api/events'))
    assert.equal(routes.includes('/dsh-bot-rooms/api/cmd'), false, 'no Facade routes without storage')
    assert.equal(routes.filter((path) => path.startsWith('/dsh-bot-rooms/cli/')).length, CLI_VERBS.length, `the ${String(CLI_VERBS.length)} CLI verbs (prompt, dispatch, design 010's two and #32's item-add included) are registered without the Facade`)
    assert.ok(errors.some((entry) => entry[0] === 'bot-rooms.storage.unavailable'))
    // The token file exists for the whole run, owner-only, and its token never reaches a log line.
    assert.ok(existsSync(tokenFile), 'cli.json is written under $DSH_HOME')
    assert.equal(statSync(tokenFile).mode & 0o777, 0o600)
    const token = (JSON.parse(readFileSync(tokenFile, 'utf8')) as { token: string }).token
    assert.ok(token.length >= 40)
    assert.equal(JSON.stringify([logs, errors]).includes(token), false, 'the token is never logged')
    await effects[1]?.dispose()
    assert.equal(existsSync(tokenFile), false, 'the token file is removed on unload')
    assert.equal(errors.some((entry) => entry[0] === 'bot-rooms.cli.tokenFileRemoveFailed'), false)
  })
})

test('disposing the load marker logs bot-rooms.plugin.unloaded', async () => {
  await withFakeHost(async ({ ctx, logs, effects }) => {
    plugin.apply(ctx)
    await effects[0]?.dispose()
    const events = logs.map((entry) => entry[0])
    assert.equal(events[0], 'bot-rooms.plugin.loaded')
    assert.ok(events.includes('bot-rooms.plugin.unloaded'), 'the app effect keeps logging its own startup lines meanwhile')
    await effects[1]?.dispose()
  })
})
