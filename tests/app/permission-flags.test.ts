/**
 * B · the three-level permission rule reaches the real child through the real composition root (`createBackends` +
 * `createApp` + `createEffectivePermission`, the resolver `host/index.ts` injects): a ccb-dev bot with a bot-level setting
 * spawns its turn with `--permission-mode` / `--allowedTools`; the room's setting for the member replaces it; the room's
 * explicit「不下发」(`{ inherit: false }`) sends nothing even though the bot has a setting; clearing the room level falls back
 * to the bot's; a worker dispatched in the same room gets the same result on its own child (a room-level `allow` alone too).
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, describe, it } from 'node:test'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import { createBackends, createEffectivePermission } from '../../host/backends/index.ts'
import type { Storage } from '../../host/storage/index.ts'
import { waitFor } from '../helpers/app-harness.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { createHarness } from '../storage/helpers/harness.ts'

const fakeClaude = fileURLToPath(new URL('../backends/helpers/fake-claude.mjs', import.meta.url))
const LIMITS = { exitGraceMs: 2_000, terminateGraceMs: 1_000, idleDisposeMs: 60_000, idleRecheckMs: 50, workerProgressMinIntervalMs: 50 }
const PERMISSION_FLAGS = /--permission-mode|--allowedTools|--allowed-tools/u

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
      if (error !== null) reject(new Error(`git ${args.join(' ')}: ${stderr.toString()}`))
      else resolve(stdout.toString().trim())
    })
  })
}

async function makeRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-perm-repo-'))
  await git(dir, ['init', '-q'])
  await git(dir, ['-c', 'user.email=bot-rooms@test', '-c', 'user.name=bot-rooms', 'commit', '-q', '--allow-empty', '-m', 'init'])
  return dir
}

describe('B · permission settings through the real composition root: room level → bot level → nothing, on the spawned argv', () => {
  let app: BotRoomsApp | undefined
  let storage: Storage | undefined
  let repo: string | undefined
  const spawn = createNodeSpawn()
  after(async () => {
    await app?.dispose()
    await storage?.close()
    if (repo !== undefined) await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })

  it('bot-level flags; the room replaces them; the room sends nothing; back to the bot; a worker follows the room', async () => {
    const harness = await createHarness()
    storage = await harness.open()
    repo = await makeRepo()
    const log: Log = () => undefined
    const backends = createBackends({
      ctx: { on: () => () => undefined, get: () => undefined } as never,
      log,
      readSoul: async () => '',
      readMemory: async () => '',
      claudeStreamJson: { enabled: true, spawn, limits: LIMITS, issueToken: () => 'tk-test', revokeToken: () => undefined },
      // The same wiring as `host/index.ts`: the resolver reads the Facade's records at every spawn.
      effectivePermission: createEffectivePermission({ bot: (botId) => app?.facade.bots.get(botId), room: (roomId) => app?.facade.rooms.get(roomId) }),
    })
    app = createApp(storage, backends, { log })
    await app.recover()
    const { facade } = app
    const bot = await facade.bots.create({
      name: 'Ada', workingDirs: [repo], agent: { kind: 'ccb-dev', command: process.execPath, args: [fakeClaude, '--mode', 'echo'] },
      permission: { mode: 'acceptEdits', allow: ['Edit', 'Bash(git:*)'] },
    })
    const room = await facade.rooms.create({ name: 'permroom', memberIds: [bot.id], replyMode: 'bot', designatedBotId: bot.id })
    let counter = 0

    /** One post → one turn → the argv of the child that ran it. */
    const turnArgv = async (): Promise<readonly string[]> => {
      counter += 1
      const before = spawn.calls.length
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: `hello ${String(counter)}`, commandId: `cmd-perm-${String(counter)}-${randomSuffix()}` })
      const operationId = posted.turns[0]?.operationId
      assert.ok(operationId !== undefined, 'the designated bot got a turn')
      await waitFor(() => facade.turns.get(operationId)?.state, (state) => state === 'done', 'the turn to finish', 15_000)
      // Design 011 F3: the bot's working directory is a repository, so the session runs in its own worktree under it (never elsewhere).
      // The repository root is a realpath (`git rev-parse --show-toplevel`), and macOS's tmp is a symlink (`/var` → `/private/var`).
      const root = realpathSync(repo as string)
      const call = spawn.calls.slice(before).find((entry) => entry.spec.cwd === repo || entry.spec.cwd === root || entry.spec.cwd?.startsWith(`${root}/.agents/worktrees/`) === true)
      assert.ok(call !== undefined, 'the stream-json backend ran the turn in the bot\'s working directory or its session worktree')
      return call.spec.argv
    }
    /** The permission flags of an argv with their values, in order (`[]` = none sent). */
    const permissionFlags = (argv: readonly string[]): string[] => {
      const out: string[] = []
      for (const flag of ['--permission-mode', '--allowedTools', '--allowed-tools']) {
        const at = argv.indexOf(flag)
        if (at !== -1) out.push(flag, argv[at + 1] as string)
      }
      return out
    }

    // 1. No room setting → the bot's own setting is sent.
    assert.deepEqual(permissionFlags(await turnArgv()), ['--permission-mode', 'acceptEdits', '--allowedTools', 'Edit,Bash(git:*)'])

    // 2. The room's setting for this member replaces the bot's (not merged: no `allow` from the bot).
    await facade.rooms.setMemberPermission(room.id, bot.id, { inherit: false, settings: { mode: 'plan' } })
    const replaced = await turnArgv()
    assert.deepEqual(permissionFlags(replaced), ['--permission-mode', 'plan'])
    assert.equal(replaced.includes('Edit,Bash(git:*)'), false, 'the bot\'s rules are not merged into the room\'s setting')

    // 3. The room says「不下发」: nothing, although the bot has a setting.
    await facade.rooms.setMemberPermission(room.id, bot.id, { inherit: false })
    const nothing = await turnArgv()
    assert.deepEqual(permissionFlags(nothing), [], 'no permission flag at all')
    assert.equal(nothing.some((arg) => PERMISSION_FLAGS.test(arg)), false)

    // 4. A worker dispatched in this room gets the room's answer too.
    const before = spawn.calls.length
    const dispatch = await facade.dispatch.start(bot.id, { roomId: room.id, repo, task: 'make the tests green' })
    const workerCall = await waitFor(() => spawn.calls.slice(before).find((entry) => entry.spec.cwd === dispatch.worktreePath), (call) => call !== undefined, 'the worker child', 15_000)
    assert.ok(workerCall !== undefined, 'the stream-json backend opened the worker child in the worktree')
    assert.deepEqual(permissionFlags(workerCall.spec.argv), [], 'the worker follows the room level: nothing')
    await waitFor(() => facade.dispatch.get(dispatch.id)?.state, (state) => state !== undefined && state !== 'running', 'the worker to end', 15_000)

    // 5. Clearing the room level falls back to the bot's setting.
    await facade.rooms.setMemberPermission(room.id, bot.id, { inherit: true })
    assert.deepEqual(permissionFlags(await turnArgv()), ['--permission-mode', 'acceptEdits', '--allowedTools', 'Edit,Bash(git:*)'])

    // 6. A room-level `allow` alone reaches the worker child the same way.
    await facade.rooms.setMemberPermission(room.id, bot.id, { inherit: false, settings: { allow: ['Write'] } })
    const workerBefore = spawn.calls.length
    const second = await facade.dispatch.start(bot.id, { roomId: room.id, repo, task: 'write the notes' })
    const secondWorker = await waitFor(() => spawn.calls.slice(workerBefore).find((entry) => entry.spec.cwd === second.worktreePath), (call) => call !== undefined, 'the second worker child', 15_000)
    assert.ok(secondWorker !== undefined, 'the second worker child was opened in its worktree')
    assert.deepEqual(permissionFlags(secondWorker.spec.argv), ['--allowedTools', 'Write'])
    await waitFor(() => facade.dispatch.get(second.id)?.state, (state) => state !== undefined && state !== 'running', 'the second worker to end', 15_000)
  })
})

let suffixCounter = 0
const randomSuffix = (): string => `${String(Date.now().toString(36))}-${String(suffixCounter += 1)}`
