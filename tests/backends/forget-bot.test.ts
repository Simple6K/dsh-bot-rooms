/**
 * Backend registry, design 002 S4 (`bot.remove` step B4): `forgetBot` runs every built adapter's
 * `disposeBot`, then deletes the bot's `backends` row through the `forgetSession` closure
 * `host/index.ts` wires the way it wires `knownSession` / `onSession` (over `app.storage.backends`,
 * a missing row being that call's `false`). An adapter's `disposeBot` that throws — which the port
 * forbids — is logged and the adapters after it still run; a failing row deletion is logged too (the
 * row is weak; the startup sweep removes orphans); `forgetBot` itself never throws.
 */
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { createBackends, type BackendsOptions } from '../../host/backends/index.ts'
import type { BackendSink } from '../../host/ports.ts'
import type { BackendRecord } from '../../host/storage/records.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { createNodeSpawn, fakeAcpServer } from '../cli-acp/helpers/node-spawn.ts'
import { createHarness } from '../storage/helpers/harness.ts'

const botOf = (kind: Bot['agent']['kind'], id = 'bot_1'): Bot => ({
  id, name: 'Ada', avatarColor: '#000000', homeDir: '/tmp/dsh-bot-rooms-test/bot-1', workingDirs: [], paused: false,
  agent: kind === 'dsh-agent' ? { kind } : { kind, command: kind === 'cli-acp' ? process.execPath : kind, args: kind === 'cli-acp' ? [fakeAcpServer, '--mode', 'echo'] : [] },
})
const sink: BackendSink = { onStatus: () => undefined, onApproval: () => new Promise<never>(() => undefined), onProgress: async () => undefined }
const turn = { operationId: 'op-1', trigger: { kind: 'post' as const, postId: 'p1', roomId: 'room-1' }, body: 'hi', catchUp: '' }
const row = (botId: string): BackendRecord => ({ botId, kind: 'cli-acp', sessions: [], sessionId: `sess-${botId}`, workers: [] })

/** `createBackends` over the storage double, with the `forgetSession` wiring of `host/index.ts. */
async function build(t: TestContext, spawn: ReturnType<typeof createNodeSpawn>) {
  const logs: string[] = []
  const harness = await createHarness()
  t.after(() => harness.cleanup())
  const opened = await harness.open()
  const options: BackendsOptions = {
    ctx: { on: () => () => undefined, get: () => undefined } as never,
    log: (event, data) => { logs.push(`${event} ${String(data.botId)}`) },
    readSoul: async () => '', readMemory: async () => '',
    forgetSession: async (botId) => { await opened.backends.delete(botId) },
    // The recording half of the same wiring (`recordSession`); the tests below write their rows themselves.
    cliAcp: { spawn, onSession: (botId, sessionId) => { void opened.backends.replace(botId, { ...row(botId), sessionId }) } },
    claudeStreamJson: { spawn },
  }
  const backends = createBackends(options)
  t.after(() => backends.dispose?.())
  return { backends, logs, opened }
}

describe('backend registry · forgetBot (design 002 S4)', () => {
  it('disposes the bot on every built adapter and deletes its backends row; nothing is built for a bot no adapter served, and a missing row is fine', async (t) => {
    const spawn = createNodeSpawn()
    const { backends, opened } = await build(t, spawn)
    await opened.backends.replace('bot_gone', row('bot_gone'))
    await backends.forgetBot('bot_gone')
    assert.equal(opened.backends.get('bot_gone'), undefined, 'the row is gone')
    assert.equal(spawn.calls.length, 0, 'no adapter was built for a bot nothing served')

    // A live cli-acp process of the bot goes through the registry, and its row with it.
    const acp = backends.backendFor(botOf('cli-acp'))
    assert.ok(acp !== undefined)
    const session = await acp.open({ bot: botOf('cli-acp'), cwd: '/tmp' }, sink)
    await session.deliver(turn, new AbortController().signal)
    await opened.backends.replace('bot_1', row('bot_1'))
    assert.equal(opened.backends.get('bot_1')?.sessionId, 'sess-bot_1')
    assert.equal(spawn.calls[0]?.child.exitCode, null)
    await backends.forgetBot('bot_1')
    assert.notEqual(spawn.calls[0]?.child.exitCode, null, 'the bot\'s process went through the adapter')
    assert.equal(opened.backends.get('bot_1'), undefined, 'its row is gone')
    await backends.forgetBot('bot_1')
    assert.equal(opened.backends.size, 0, 'a second call: no row, no process, no complaint')
  })

  it('an adapter whose disposeBot throws is logged, the adapters after it still run, and the row still goes', async (t) => {
    const spawn = createNodeSpawn()
    const { backends, logs, opened } = await build(t, spawn)
    // The dsh-agent adapter is the first the registry asks; the port forbids a throw, the registry must not rely on it.
    const dshAgent = backends.backendFor(botOf('dsh-agent'))
    assert.ok(dshAgent !== undefined)
    let thrown = 0
    ;(dshAgent as { disposeBot(botId: string): Promise<void> }).disposeBot = async () => { thrown += 1; throw new Error('adapter exploded') }
    const acp = backends.backendFor(botOf('cli-acp'))
    assert.ok(acp !== undefined)
    const session = await acp.open({ bot: botOf('cli-acp'), cwd: '/tmp' }, sink)
    await session.deliver(turn, new AbortController().signal)
    await opened.backends.replace('bot_1', row('bot_1'))
    assert.equal(spawn.calls[0]?.child.exitCode, null)

    await backends.forgetBot('bot_1')
    assert.equal(thrown, 1, 'the failing adapter was asked once')
    assert.ok(logs.includes('backend.disposeBotFailed bot_1'), 'the failure is logged')
    assert.notEqual(spawn.calls[0]?.child.exitCode, null, 'the adapter after the failing one still disposed the bot')
    assert.equal(opened.backends.get('bot_1'), undefined, 'the row went regardless')
  })

  it('a failing row deletion is logged and forgetBot resolves; without a forgetSession closure nothing is deleted and nothing fails', async () => {
    const logs: string[] = []
    const withoutClosure = createBackends({
      ctx: { on: () => () => undefined, get: () => undefined } as never,
      log: (event, data) => { logs.push(`${event} ${String(data.botId)}`) },
      readSoul: async () => '', readMemory: async () => '',
    })
    await withoutClosure.forgetBot('bot_1')
    assert.equal(logs.length, 0, 'no adapter was built and no closure was given: a silent no-op')
    await withoutClosure.dispose?.()

    const failing = createBackends({
      ctx: { on: () => () => undefined, get: () => undefined } as never,
      log: (event, data) => { logs.push(`${event} ${String(data.botId)}`) },
      readSoul: async () => '', readMemory: async () => '',
      forgetSession: async () => { throw new Error('storage domain closed') },
    })
    await failing.forgetBot('bot_1')
    assert.deepEqual(logs, ['backend.sessionForgetFailed bot_1'])
    await failing.dispose?.()
  })
})
