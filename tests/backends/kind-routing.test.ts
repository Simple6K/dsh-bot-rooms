/**
 * I1: the backend registry routes every agent kind on purpose. `claude-code` and `ccb-dev` are two
 * independent kinds that share the stream-json backend (one instance, the kind read off the bot);
 * `cli-acp` keeps its own adapter; nothing falls through to another kind's backend. With the
 * external switch off the stream-json bots have no backend (`BackendUnavailable` in turns), and
 * every adapter built here is torn down by `dispose`. The last case runs the five kinds through the
 * real composition root (`createApp` over the storage double) and checks the session-row rule
 * `host/index.ts` wires: a stored session is reused only by its own kind.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createApp } from '../../host/app/index.ts'
import type { BackendRegistry } from '../../host/app/index.ts'
import { createBackends, type BackendsOptions } from '../../host/backends/index.ts'
import { BackendOpenError } from '../../host/ports.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { createHarness } from '../storage/helpers/harness.ts'

const botOf = (kind: Bot['agent']['kind']): Bot => ({
  id: 'bot_routing', name: 'Ada', avatarColor: '#000000', homeDir: '/tmp/dsh-bot-rooms/bots/bot_routing/', workingDirs: ['/repo'],
  agent: kind === 'dsh-agent' ? { kind } : { kind, command: kind === 'cli-acp' ? 'ws' : kind, args: [] },
  paused: false,
})

function build(overrides: { readonly enabled?: boolean; readonly factory?: boolean } = {}): { readonly backends: ReturnType<typeof createBackends>; readonly logs: string[] } {
  const logs: string[] = []
  // Without a factory every external open fails before a process exists; nothing is spawned by this file.
  const spawn = overrides.factory === true ? () => { throw new Error('no process is spawned by this test') } : undefined
  const options: BackendsOptions = {
    ctx: { on: () => () => undefined, get: () => undefined } as never,
    log: (event, data) => { logs.push(`${event} ${String(data.kind)}`) },
    readSoul: async () => '',
    readMemory: async () => '',
    cliAcp: { enabled: overrides.enabled, spawn },
    claudeStreamJson: { enabled: overrides.enabled, spawn },
  }
  return { backends: createBackends(options), logs }
}

const sink = { onStatus: () => undefined, onApproval: () => new Promise<never>(() => undefined), onProgress: async () => undefined }

describe('backend registry · agent kind routing (I1)', () => {
  it('claude-code and ccb-dev each get a backend: the same stream-json adapter, distinct from the cli-acp adapter', async () => {
    const { backends, logs } = build()
    try {
      const claudeCode = backends.backendFor(botOf('claude-code'))
      const ccbDev = backends.backendFor(botOf('ccb-dev'))
      const acp = backends.backendFor(botOf('cli-acp'))
      assert.ok(claudeCode !== undefined, 'claude-code is routed')
      assert.ok(ccbDev !== undefined, 'ccb-dev is routed')
      assert.ok(acp !== undefined, 'cli-acp is routed')
      assert.equal(claudeCode, ccbDev, 'two kinds, one protocol backend (the kind is a parameter read off the bot)')
      assert.notEqual(claudeCode, acp, 'the stream-json kinds never land on the ACP adapter')
      assert.deepEqual(logs, [], 'nothing is logged as disabled')
    } finally {
      await backends.dispose?.()
    }
  })

  it('a ccb-dev open reaches the adapter that owns the kind: it accepts the bot and fails on the missing factory (the ACP adapter would refuse the kind)', async () => {
    const { backends } = build()
    try {
      const backend = backends.backendFor(botOf('ccb-dev'))
      assert.ok(backend !== undefined)
      await assert.rejects(backend.open({ bot: botOf('ccb-dev'), cwd: '/repo' }, sink), (error: unknown) => {
        assert.ok(error instanceof BackendOpenError)
        assert.equal(error.kind, 'no-factory')
        return true
      })
    } finally {
      await backends.dispose?.()
    }
  })

  it('with the external switch off the stream-json bots have no backend and the kind is logged; dsh-agent is unaffected', async () => {
    const { backends, logs } = build({ enabled: false })
    try {
      for (const kind of ['claude-code', 'ccb-dev', 'codex', 'antigravity'] as const) {
        assert.equal(backends.backendFor(botOf(kind)), undefined, `${kind} has no backend`)
        assert.ok(logs.includes(`backend.disabled ${kind}`), `${kind} is logged by its own kind`)
      }
      assert.equal(backends.backendFor(botOf('cli-acp')), undefined, 'the same switch governs the ACP adapter')
    } finally {
      await backends.dispose?.()
    }
  })

  it('dsh-agent routes to its own adapter — never the stream-json nor the ACP one — and the external switch does not touch it', async () => {
    for (const enabled of [true, false]) {
      const { backends, logs } = build({ enabled })
      try {
        const dshAgent = backends.backendFor(botOf('dsh-agent'))
        assert.ok(dshAgent !== undefined, `enabled=${String(enabled)}: dsh-agent is routed`)
        assert.notEqual(dshAgent, backends.backendFor(botOf('claude-code')), 'the built-in kind never lands on the stream-json adapter')
        assert.notEqual(dshAgent, backends.backendFor(botOf('cli-acp')), 'the built-in kind never lands on the ACP adapter')
        assert.equal(backends.backendFor(botOf('dsh-agent')), dshAgent, 'one adapter instance for the kind')
        // Its open reaches the dsh agent loop adapter, which alone fails on the missing `ctx.agents`.
        await assert.rejects(dshAgent.open({ bot: botOf('dsh-agent'), cwd: '/repo' }, sink), (error: unknown) => {
          assert.ok(error instanceof BackendOpenError)
          assert.equal(error.kind, 'no-factory')
          assert.match(error.message, /ctx\.agents/)
          return true
        })
        assert.deepEqual(logs.filter((entry) => entry.includes('dsh-agent')), [], 'the built-in kind is never logged as disabled')
      } finally {
        await backends.dispose?.()
      }
    }
  })

  it('openWorker of a disabled stream-json kind refuses before any adapter is built', async () => {
    const { backends } = build({ enabled: false })
    try {
      assert.ok(backends.openWorker !== undefined, 'the registry routes workers through the bot\'s adapter')
      await assert.rejects(
        backends.openWorker({ bot: botOf('claude-code'), cwd: '/repo' }, { worktreePath: '/w', task: 't', dispatchId: 'd1', sink }),
        /agent kind 'claude-code' has no backend/,
      )
    } finally {
      await backends.dispose?.()
    }
  })

  it('S3 · the five kinds through the real composition root: a bot of each kind is stored and routed as itself, and a stored session never crosses kinds', async (t) => {
    // The same knownSession / onSession shape host/index.ts wires (knownSessionOf / recordSession): the `backends` row's
    // kind must be the backend's kind AND the bot's current binding.
    const storage = await createHarness()
    t.after(() => storage.cleanup())
    const opened = await storage.open()
    const sessions = new Map<string, { readonly kind: string; readonly sessionId: string }>()
    const storedKind = (botId: string): string | undefined => opened.bots.get(botId)?.agent.kind
    const knownSessionOf = (kind: string) => (botId: string, _roomId?: string): string | undefined => {
      const record = sessions.get(botId)
      return record !== undefined && record.kind === kind && storedKind(botId) === kind ? record.sessionId : undefined
    }
    const adapters = new Map<string, ReturnType<BackendRegistry['backendFor']>>()
    const options: BackendsOptions = {
      ctx: { on: () => () => undefined, get: () => undefined } as never,
      readSoul: async () => '', readMemory: async () => '',
      antigravity: { knownSession: knownSessionOf('antigravity'), onSession: (botId, _roomId, sessionId) => { sessions.set(botId, { kind: 'antigravity', sessionId }) } },
      cliAcp: { knownSession: knownSessionOf('cli-acp'), onSession: (botId, _roomId, sessionId) => { sessions.set(botId, { kind: 'cli-acp', sessionId }) } },
      claudeStreamJson: {
        knownSession: (botId, roomId) => { const kind = storedKind(botId); return kind === 'claude-code' || kind === 'ccb-dev' ? knownSessionOf(kind)(botId, roomId) : undefined },
        onSession: (botId, _roomId, sessionId) => { const kind = storedKind(botId); if (kind === 'claude-code' || kind === 'ccb-dev') sessions.set(botId, { kind, sessionId }) },
      },
    }
    const backends = createBackends(options)
    const app = createApp(opened, backends, { log: () => undefined })
    t.after(() => app.dispose())
    await app.recover()
    const ids: string[] = []
    for (const [kind, command] of [['dsh-agent', ''], ['claude-code', 'claude'], ['ccb-dev', 'ccb-dev'], ['cli-acp', 'ws'], ['codex', 'codex'], ['antigravity', 'agy']] as const) {
      const bot = await app.facade.bots.create({ name: `bot-${kind}`, ...(kind === 'dsh-agent' ? {} : { agent: { kind, command, args: [] } }) })
      ids.push(bot.id)
      assert.equal(bot.agent.kind, kind, `${kind}: the domain bot keeps the kind`)
      assert.equal(opened.bots.get(bot.id)?.agent.kind, kind, `${kind}: the stored record keeps the kind`)
      const routed = backends.backendFor(bot)
      assert.ok(routed !== undefined, `${kind}: the registry routes the kind`)
      adapters.set(kind, routed)
    }
    assert.equal(new Set(ids).size, 6, 'six bots, six distinct ids')
    assert.equal(adapters.get('claude-code'), adapters.get('ccb-dev'), 'the two stream-json kinds share one adapter')
    assert.notEqual(adapters.get('claude-code'), adapters.get('cli-acp'))
    assert.notEqual(adapters.get('antigravity'), adapters.get('cli-acp'), 'antigravity has its own adapter, distinct from cli-acp')
    assert.equal(new Set(adapters.values()).size, 5)
    assert.notEqual(adapters.get('dsh-agent'), adapters.get('cli-acp'))
    // Rebinding a bot to another kind must not hand over the other kind's session.
    const ccb = ids[2]!
    options.claudeStreamJson?.onSession?.(ccb, 'room-1', 'sess-ccb')
    assert.equal(options.claudeStreamJson?.knownSession?.(ccb, 'room-1'), 'sess-ccb', 'ccb-dev reads its own session')
    assert.equal(options.cliAcp?.knownSession?.(ccb, 'room-1'), undefined, 'the ACP backend never sees a stream-json session')
    await app.facade.bots.update(ccb, { agent: { kind: 'claude-code', command: 'claude', args: [] } })
    assert.equal(options.claudeStreamJson?.knownSession?.(ccb, 'room-1'), undefined, 'after rebinding to claude-code the ccb-dev session is not reused')
  })
})
