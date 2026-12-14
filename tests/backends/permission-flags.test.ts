/**
 * B · permission settings → argv (`DECISIONS.md` C / B; evidence §7 `docs/ref/evidence/ccb-dev-prompt-channel.md`):
 * `none` sends nothing at all (byte-identical to a child started before the setting existed — the default); `settings`
 * → `--permission-mode <mode>` and / or `--allowedTools <rules, comma-joined>`, each pair as its own argv elements, on
 * the turn and on the worker alike; the same flags written by hand in the user args are dropped whatever the setting
 * is; an empty rule list gives no `--allowedTools`; a resolver that throws reads as `none`.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, type TestContext } from 'node:test'
import { TurnFailed, type BackendSink, type ProgressStep } from '../../host/ports.ts'
import { buildStreamJsonArgs, createClaudeStreamJsonBackend, permissionFlagsOf, userArgsOf } from '../../host/backends/claude-stream-json/index.ts'
import type { EffectivePermission } from '../../shared/domain/permissions.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'

const fakeClaude = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url))
const SOUL = 'You are Ada, a terse assistant.'
const LIMITS = { exitGraceMs: 2_000, terminateGraceMs: 1_000, idleDisposeMs: 60_000, idleRecheckMs: 50 }
const PERMISSION_FLAGS = /--permission-mode|--allowedTools|--allowed-tools|--dangerously-skip-permissions|--allow-dangerously-skip-permissions/u

function makeSink(): BackendSink & { readonly progress: ProgressStep[] } {
  const progress: ProgressStep[] = []
  return { progress, onStatus: () => undefined, onApproval: () => Promise.resolve('unavailable' as const), onProgress: async (step) => { progress.push(step) } }
}

function botFor(args: readonly string[], overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1', name: 'Ada', avatarColor: '#101010', homeDir: '/tmp/dsh-bot-rooms-test/bot-1', workingDirs: [], paused: false,
    agent: { kind: 'ccb-dev', command: process.execPath, args: [fakeClaude, ...args] },
    ...overrides,
  }
}

const turn = (operationId: string, body: string, roomId = 'room-1') => ({ operationId, trigger: { kind: 'post' as const, postId: 'p1', roomId }, body, catchUp: '' })

/** The backend over the fake CLI; `reads` records every (botId, roomId) the resolver was asked for. */
function makeBackend(t: TestContext, effectivePermission?: (botId: string, roomId: string | undefined) => EffectivePermission | undefined): {
  readonly backend: ReturnType<typeof createClaudeStreamJsonBackend>
  readonly spawn: ReturnType<typeof createNodeSpawn>
  readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
  readonly reads: Array<[string, string | undefined]>
} {
  const spawn = createNodeSpawn()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const reads: Array<[string, string | undefined]> = []
  const backend = createClaudeStreamJsonBackend({
    spawn, readSoul: async () => SOUL, limits: LIMITS, forwardStderr: () => undefined,
    ...(effectivePermission === undefined ? {} : { effectivePermission: (botId: string, roomId: string | undefined) => { reads.push([botId, roomId]); return effectivePermission(botId, roomId) } }),
    log: (event, data) => { logs.push({ event, data }) },
  })
  t.after(() => backend.dispose())
  return { backend, spawn, logs, reads }
}

/** The transport part of a child's argv: everything after the user args up to the persona. */
const transportOf = (argv: readonly string[]): string[] => argv.slice(argv.indexOf('--print'), argv.indexOf('--append-system-prompt'))

const workerInput = (worktree: string, sink: BackendSink) => ({ worktreePath: worktree, task: 'make the tests green', dispatchId: 'disp_1', roomId: 'room-1', sink })

describe('claude-stream-json · B permission flags: pure argv', () => {
  it('permissionFlagsOf: none / absent → nothing; mode → --permission-mode; allow → one --allowedTools element, comma-joined; empty allow → nothing', () => {
    assert.deepEqual(permissionFlagsOf(undefined), [])
    assert.deepEqual(permissionFlagsOf({ kind: 'none' }), [])
    assert.deepEqual(permissionFlagsOf({ kind: 'settings', mode: 'plan', allow: undefined }), ['--permission-mode', 'plan'])
    assert.deepEqual(permissionFlagsOf({ kind: 'settings', mode: undefined, allow: ['Edit'] }), ['--allowedTools', 'Edit'])
    assert.deepEqual(permissionFlagsOf({ kind: 'settings', mode: 'acceptEdits', allow: ['Edit', 'Bash(git:*)', 'Read(//srv/app/**)'] }), [
      '--permission-mode', 'acceptEdits', '--allowedTools', 'Edit,Bash(git:*),Read(//srv/app/**)',
    ], 'the rules are one argv element, comma-joined (evidence §7.2: the CLI splits a list on commas and spaces outside the parentheses)')
    assert.deepEqual(permissionFlagsOf({ kind: 'settings', mode: 'bypassPermissions', allow: [] }), ['--permission-mode', 'bypassPermissions'], 'an empty rule list gives no --allowedTools; bypass needs no extra flag')
    assert.deepEqual(permissionFlagsOf({ kind: 'settings', mode: undefined, allow: [] }), [], 'an empty rule list alone is nothing')
    assert.deepEqual(permissionFlagsOf({ kind: 'settings', mode: undefined, allow: undefined }), [])
  })

  it('buildStreamJsonArgs: the flags sit after the transport (and prompt) flags and before the persona; none leaves the argv untouched', () => {
    const none = buildStreamJsonArgs({ command: 'ccb-dev', userArgs: ['--model', 'x'], persona: 'P', sessionId: 's1', permission: { kind: 'none' } })
    assert.deepEqual(none, buildStreamJsonArgs({ command: 'ccb-dev', userArgs: ['--model', 'x'], persona: 'P', sessionId: 's1' }), 'none is byte-identical to a child started before the setting existed')
    assert.deepEqual(none, ['ccb-dev', '--model', 'x', '--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--append-system-prompt', 'P', '--resume', 's1'])
    const settings = buildStreamJsonArgs({ command: 'ccb-dev', userArgs: ['--model', 'x'], persona: 'P', sessionId: undefined, promptConfig: '/tmp/mcp.json', permission: { kind: 'settings', mode: 'dontAsk', allow: ['Bash(git:*)', 'Edit'] } })
    assert.deepEqual(settings, [
      'ccb-dev', '--model', 'x', '--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json',
      '--mcp-config', '/tmp/mcp.json', '--permission-prompt-tool', 'mcp__bot_rooms_prompt__bot_rooms_prompt',
      '--permission-mode', 'dontAsk', '--allowedTools', 'Bash(git:*),Edit',
      '--append-system-prompt', 'P',
    ])
    const worker = buildStreamJsonArgs({ command: 'ccb-dev', userArgs: [], persona: 'W', sessionId: undefined, worker: true, permission: { kind: 'settings', mode: 'plan', allow: undefined } })
    assert.deepEqual(worker, ['ccb-dev', '--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-mode', 'plan', '--append-system-prompt', 'W'])
  })

  it('a hand-written permission flag in the user args is dropped whatever the setting is (both spellings, with their values); a value that merely spells one stays with its flag', () => {
    const dropped: string[] = []
    const kept: Array<[string, string]> = []
    const args = userArgsOf(['--permission-mode', 'bypassPermissions', '--allowedTools', 'Edit', '--allowed-tools=Write', '--model', '--permission-mode', '--effort', 'high'], (flag) => { dropped.push(flag) }, new Set(['--mcp-config', '--permission-prompt-tool']), (flag, of) => { kept.push([flag, of]) })
    assert.deepEqual(args, ['--model', '--permission-mode', '--effort', 'high'], 'a model named --permission-mode is the CLI\'s reading too; dropping it would leave a dangling --model')
    assert.deepEqual(dropped, ['--permission-mode', '--allowedTools', '--allowed-tools'])
    assert.deepEqual(kept, [['--permission-mode', '--model']])
    // Without the prompt channel a user's own --mcp-config pair is kept (unchanged), the permission flags are dropped all the same.
    assert.deepEqual(userArgsOf(['--mcp-config', 'own.json', '--permission-prompt-tool=stdio', '--permission-mode', 'plan', 'keep']), ['--mcp-config', 'own.json', '--permission-prompt-tool=stdio', 'keep'])
  })
})

describe('claude-stream-json · B permission flags: the spawned child', () => {
  it('a turn: the resolver is asked for (botId, the trigger\'s room) and the settings become flags on the child', async (t: TestContext) => {
    const { backend, spawn, reads } = makeBackend(t, (botId, roomId) => ({ kind: 'settings', mode: botId === 'bot-1' && roomId === 'room-1' ? 'plan' : 'default', allow: ['Edit'] }))
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--model', 'fake-model']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'x', 'room-1'), new AbortController().signal)
    const argv = spawn.calls[0]?.spec.argv ?? []
    assert.deepEqual(reads, [['bot-1', 'room-1']], 'the room of this turn\'s trigger is what the room level is read from')
    assert.deepEqual(transportOf(argv), ['--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-mode', 'plan', '--allowedTools', 'Edit'])
    assert.deepEqual(argv.slice(0, 6), [process.execPath, fakeClaude, '--mode', 'echo', '--model', 'fake-model'], 'the user args are untouched')
    // A second turn from another room reads that room: one session serves every room the bot is in.
    await session.deliver(turn('op-2', 'y', 'room-2'), new AbortController().signal)
    assert.deepEqual(reads, [['bot-1', 'room-1'], ['bot-1', 'room-2']])
    assert.equal(spawn.calls[1]?.spec.argv.includes('default'), true, 'the second turn got the other room\'s result')
  })

  it('none: no permission flag at all — the argv is the one a child without any setting always had', async (t: TestContext) => {
    const { backend, spawn, reads } = makeBackend(t, () => ({ kind: 'none' }))
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--model', 'fake-model']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    const argv = spawn.calls[0]?.spec.argv ?? []
    assert.deepEqual(reads, [['bot-1', 'room-1']], 'the resolver is consulted (the default is a decision, not a skip)')
    assert.equal(argv.some((arg) => PERMISSION_FLAGS.test(arg)), false)
    assert.deepEqual(transportOf(argv), ['--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json'])
    // Verbatim: the user args, the transport flags, the persona — nothing else (no prompt channel here: no token / url wired).
    assert.equal(argv.length, 14)
    assert.deepEqual(argv.slice(0, 12), [process.execPath, fakeClaude, '--mode', 'echo', '--model', 'fake-model', '--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json'])
    assert.equal(argv[12], '--append-system-prompt')
    assert.match(argv[13] as string, /^You are Ada, a terse assistant\./u)
  })

  it('no resolver wired → none, nothing read, nothing sent (a host that never injected one behaves like before)', async (t: TestContext) => {
    const { backend, spawn } = makeBackend(t)
    const session = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    assert.equal(spawn.calls[0]?.spec.argv.some((arg) => PERMISSION_FLAGS.test(arg)), false)
  })

  it('a resolver that throws or answers undefined → none and a log line; the turn still runs', async (t: TestContext) => {
    let boom = true
    const { backend, spawn, logs } = makeBackend(t, () => { if (boom) throw new Error('storage closed'); return undefined })
    const session = await backend.open({ bot: botFor(['--mode', 'echo']), cwd: '/tmp' }, makeSink())
    const output = await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    assert.equal(output.text, 'Part one for x')
    assert.equal(spawn.calls[0]?.spec.argv.some((arg) => PERMISSION_FLAGS.test(arg)), false)
    assert.deepEqual(logs.filter((entry) => entry.event === 'backend.permissionUnreadable').map((entry) => entry.data.reason), ['storage closed'])
    boom = false
    await session.deliver(turn('op-2', 'y'), new AbortController().signal)
    assert.equal(spawn.calls[1]?.spec.argv.some((arg) => PERMISSION_FLAGS.test(arg)), false, 'undefined reads as none too')
  })

  it('user args naming a permission flag are dropped and logged, settings or not; the transport itself never adds a skip flag', async (t: TestContext) => {
    const { backend, spawn, logs } = makeBackend(t, () => ({ kind: 'none' }))
    const session = await backend.open({ bot: botFor(['--mode', 'echo', '--permission-mode', 'bypassPermissions', '--allowed-tools=Edit']), cwd: '/tmp' }, makeSink())
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    const argv = spawn.calls[0]?.spec.argv ?? []
    assert.equal(argv.includes('bypassPermissions'), false)
    assert.equal(argv.some((arg) => /--allowed-tools|--permission-mode/u.test(arg)), false)
    assert.deepEqual(logs.filter((entry) => entry.event === 'backend.ownedFlagDropped').map((entry) => entry.data.flag), ['--permission-mode', '--allowed-tools'])
    assert.equal(argv.some((arg) => /--dangerously-skip-permissions|--allow-dangerously-skip-permissions/u.test(arg)), false, 'never sent (evidence §7.1: bypassPermissions needs no companion flag)')
  })

  it('the flags host/bots refuses at save time are dropped at spawn too: a record edited by hand cannot pass a skip flag or a settings file', async (t: TestContext) => {
    const { backend, spawn, logs } = makeBackend(t)
    const session = await backend.open({
      bot: botFor([
        '--mode', 'echo',
        '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--settings=/tmp/grants.json', '--settings', '/tmp/other.json',
        '--model', '--settings',
      ]),
      cwd: '/tmp',
    }, makeSink())
    await session.deliver(turn('op-1', 'x'), new AbortController().signal)
    const argv = spawn.calls[0]?.spec.argv ?? []
    assert.equal(argv.some((arg) => /--dangerously-skip-permissions|--allow-dangerously-skip-permissions/u.test(arg)), false, `no skip flag reaches the child: ${argv.join(' ')}`)
    assert.equal(argv.includes('/tmp/grants.json'), false, 'the value of a dropped --settings goes with it')
    assert.equal(argv.includes('/tmp/other.json'), false)
    const modelAt = argv.indexOf('--model')
    assert.equal(argv.filter((arg) => arg === '--settings').length, 1, '--settings survives only as the value of --model')
    assert.deepEqual(argv.slice(modelAt, modelAt + 2), ['--model', '--settings'], 'a --settings that is the value of a user flag is kept')
    assert.deepEqual(argv.slice(argv.indexOf('--mode'), argv.indexOf('--mode') + 2), ['--mode', 'echo'], 'the other user args stay')
    assert.deepEqual(logs.filter((entry) => entry.event === 'backend.ownedFlagDropped').map((entry) => entry.data.flag), [
      '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--settings', '--settings',
    ])
  })

  it('a worker: the same flags from (botId, the dispatch\'s room); none → nothing', async (t: TestContext) => {
    const worktree = mkdtempSync(join(tmpdir(), 'br-permission-worker-'))
    t.after(() => rmSync(worktree, { recursive: true, force: true }))
    const { backend, spawn, reads } = makeBackend(t, (_botId, roomId) => (roomId === 'room-9' ? { kind: 'settings', mode: 'bypassPermissions', allow: ['Write', 'Bash(git:*)'] } : { kind: 'none' }))
    const session = await backend.openWorker({ bot: botFor(['--mode', 'w-tools']), cwd: '/tmp/elsewhere' }, workerInput(worktree, makeSink()))
    const argv = spawn.calls[0]?.spec.argv ?? []
    assert.deepEqual(reads, [['bot-1', 'room-1']])
    assert.deepEqual(transportOf(argv), ['--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json'], 'no room setting for room-1 → nothing')
    await session.cancel('done')
    spawn.calls.length = 0
    await backend.openWorker({ bot: botFor(['--mode', 'w-tools']), cwd: '/tmp/elsewhere' }, { ...workerInput(worktree, makeSink()), roomId: 'room-9', dispatchId: 'disp_2' })
    const second = spawn.calls[0]?.spec.argv ?? []
    assert.deepEqual(reads, [['bot-1', 'room-1'], ['bot-1', 'room-9']])
    assert.deepEqual(transportOf(second), ['--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-mode', 'bypassPermissions', '--allowedTools', 'Write,Bash(git:*)'])
    assert.equal(second.includes('--resume'), false)
    await backend.dispose()
  })

  it('a failing turn still fails with its own reason (the setting is not what the turn reports)', async (t: TestContext) => {
    const { backend } = makeBackend(t, () => ({ kind: 'settings', mode: 'plan', allow: undefined }))
    const session = await backend.open({ bot: botFor(['--mode', 'fail']), cwd: '/tmp' }, makeSink())
    await assert.rejects(session.deliver(turn('op-1', 'x'), new AbortController().signal), (error: unknown) => error instanceof TurnFailed && /error_max_turns/u.test(error.reason))
  })
})
