/**
 * I · workers through the real composition root: a dispatch of a ccb-dev bot → `createBackends.openWorker`
 * routes to the stream-json backend → one print-mode child in the real git worktree → the run ends →
 * the sink's status reaches `host/dispatch` (F14: ended without a report → `unknown`; a crash →
 * `unknown` with the CLI's own reason) and the worker card follows with the progress steps; and the
 * F12 budget: host/dispatch's timer settles `failed` + a `terminated` card exactly once, whichever of
 * the two timers (the adapter's own or dispatch's) fires first — the adapter never reports for it.
 *
 * Design 009: every such settlement also reserves the bot's `worker_failed` receipt turn through the rooms
 * executor, before `dispatch.settled` is logged — so the bot's fake CLI runs a turn in the room afterwards; the
 * receipt itself is `worker-receipt.test.ts`'s, and the reads here wait for the log instead of racing it.
 *
 * A ccb-dev bot cannot start a dispatch itself (the CLI has no verb for it — only the dsh-agent tool
 * or the Facade do), so the test makes the Facade call the `bot-rooms` tool makes for a bot. The
 * worker_done round trip (the worker calling `bot-rooms worker-done` back into the host over the
 * token route) is verified on a real machine — `tests/real/ccb-dev.test.ts` covers the real worker
 * run up to its end; the fake here never calls the CLI, which is exactly the F14 path.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, describe, it } from 'node:test'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import { createBackends } from '../../host/backends/index.ts'
import type { Storage } from '../../host/storage/index.ts'
import { waitFor } from '../helpers/app-harness.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { createHarness } from '../storage/helpers/harness.ts'

const fakeClaude = fileURLToPath(new URL('../backends/helpers/fake-claude.mjs', import.meta.url))
const LIMITS = { exitGraceMs: 2_000, terminateGraceMs: 1_000, idleDisposeMs: 60_000, idleRecheckMs: 50, workerProgressMinIntervalMs: 50 }

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
      if (error !== null) reject(new Error(`git ${args.join(' ')}: ${stderr.toString()}`))
      else resolve(stdout.toString().trim())
    })
  })
}

/** A real repository with one commit (no global hooks, no global identity needed). */
async function makeRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-repo-'))
  await git(dir, ['init', '-q'])
  await git(dir, ['-c', 'user.email=bot-rooms@test', '-c', 'user.name=bot-rooms', 'commit', '-q', '--allow-empty', '-m', 'init'])
  return dir
}

describe('I · a ccb-dev worker through the real composition root: dispatch → stream-json openWorker → the run ends → dispatch unknown (F14)', () => {
  let app: BotRoomsApp | undefined
  let storage: Storage | undefined
  let repo: string | undefined
  const spawn = createNodeSpawn()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  after(async () => {
    await app?.dispose()
    await storage?.close()
    if (repo !== undefined) await rm(repo, { recursive: true, force: true })
  })

  /** `adapterBudget` / `dispatchBudget`: the two F12 timers (the adapter's own and host/dispatch's), separately on purpose. */
  async function build(budgets: { readonly adapter?: number; readonly dispatch?: number } = {}): Promise<void> {
    const harness = await createHarness()
    storage = await harness.open()
    repo = await makeRepo()
    const log: Log = (event, data) => { logs.push({ event, data }) }
    const backends = createBackends({
      ctx: { on: () => () => undefined, get: () => undefined } as never,
      log,
      readSoul: async () => '',
      readMemory: async () => '',
      claudeStreamJson: {
        enabled: true, spawn, limits: { ...LIMITS, ...(budgets.adapter === undefined ? {} : { workerRunMaxMs: budgets.adapter }) },
        // Per-spawn tokens bound to the dispatch, the way `host/index.ts` mints them: the fake never calls back, but the binding is what the open relies on.
        issueToken: (identity) => `tk-${identity.botId}-${identity.dispatchId ?? 'bot'}`,
        revokeToken: () => undefined,
      },
    })
    app = createApp(storage, backends, { log, ...(budgets.dispatch === undefined ? {} : { workerRunMaxMs: budgets.dispatch }) })
    await app.recover()
  }

  async function rebuild(budgets: { readonly adapter?: number; readonly dispatch?: number } = {}): Promise<void> {
    await app?.dispose()
    app = undefined
    await storage?.close()
    if (repo !== undefined) await rm(repo, { recursive: true, force: true })
    spawn.calls.length = 0
    logs.length = 0
    await build(budgets)
  }

  const workerCard = (roomId: string, dispatchId: string) =>
    waitFor(
      async () => (await app!.facade.posts.page(roomId)).find((post) => post.dispatchId === dispatchId && post.card?.type === 'worker'),
      (post) => post?.card?.state !== undefined && post?.card?.state !== 'running', 'the worker card to leave running', 15_000,
    )

  it('a run that ends without a report: the worker child runs in the worktree, its progress lands on the card, the dispatch becomes unknown and the card says so', async () => {
    await build()
    const { facade } = app!
    const bot = await facade.bots.create({
      name: 'Ada', workingDirs: [repo!],
      agent: { kind: 'ccb-dev', command: process.execPath, args: [fakeClaude, '--mode', 'w-tools'] },
    })
    const room = await facade.rooms.create({ name: 'workroom', memberIds: [bot.id], replyMode: 'mentions' })
    const before = spawn.calls.length
    const dispatch = await facade.dispatch.start(bot.id, { roomId: room.id, repo: repo!, task: 'make the tests green' })
    assert.equal(dispatch.state, 'running')
    assert.ok(dispatch.worktreePath.startsWith(`${repo!}/.agents/worktrees/`), 'a real git worktree was prepared')
    const workerCall = spawn.calls.slice(before).find((call) => call.spec.cwd === dispatch.worktreePath)
    assert.ok(workerCall !== undefined, 'the stream-json backend opened the worker: one child in the worktree')
    assert.equal(workerCall.spec.env?.DSH_BOT_ROOMS_DISPATCH_ID, dispatch.id)
    assert.equal(workerCall.spec.env?.DSH_BOT_ROOMS_BOT_ID, bot.id)
    assert.ok(workerCall.spec.argv.includes('--append-system-prompt'), 'the worker prompt is appended to the CLI')
    assert.ok(workerCall.spec.argv.every((arg) => !/--mcp-config|--permission-prompt-tool|--resume/u.test(arg)), 'a worker gets no prompt channel and no session')
    assert.ok(logs.some((entry) => entry.event === 'worker.open' && entry.data.dispatchId === dispatch.id))

    const settled = await waitFor(() => facade.dispatch.get(dispatch.id), (record) => record?.state === 'unknown', 'dispatch unknown (F14)', 15_000)
    assert.equal(settled?.reason, 'worker ended without worker_done', "the sink's idle status is what host/dispatch was told")
    const card = await waitFor(
      async () => (await facade.posts.page(room.id)).find((post) => post.dispatchId === dispatch.id && post.card?.type === 'worker'),
      (post) => post?.card?.state === 'unknown', 'worker card unknown', 15_000,
    )
    assert.ok(card?.card?.type === 'worker')
    const steps = card.card.steps ?? []
    assert.ok(steps.length >= 1, `the worker's progress reached the card: ${JSON.stringify(steps)}`)
    assert.ok(steps.some((step) => step.text.includes('tool: Write')), 'a tool_use of the worker is on the card')
    assert.ok(steps.some((step) => step.text.includes('permission refused by the CLI')), "the CLI's own refusal is on the card")
    // Design 009: the settlement tells the bot through the rooms executor before it logs (the receipt is the next system command after the card patch).
    await waitFor(() => logs.some((entry) => entry.event === 'dispatch.settled' && entry.data.state === 'unknown'), (done) => done, 'the settlement logged', 15_000)
    assert.deepEqual(app!.dispatch.openWorkOf('item-none'), { workers: [] })
  })

  it('a crashed worker: the dispatch becomes unknown with the crash reason (exit status + stderr tail) on record', async () => {
    await rebuild()
    const { facade } = app!
    const bot = await facade.bots.create({
      name: 'Grace', workingDirs: [repo!],
      agent: { kind: 'ccb-dev', command: process.execPath, args: [fakeClaude, '--mode', 'w-crash'] },
    })
    const room = await facade.rooms.create({ name: 'crashroom', memberIds: [bot.id], replyMode: 'mentions' })
    const dispatch = await facade.dispatch.start(bot.id, { roomId: room.id, repo: repo!, task: 'explode' })
    const settled = await waitFor(() => facade.dispatch.get(dispatch.id), (record) => record?.state === 'unknown', 'dispatch unknown after the crash', 15_000)
    assert.equal(settled?.reason, 'worker crashed: claude stream-json exited code 3 without a result frame: Error: worker exploded\n    at boot (cli.ts:7)')
    const card = await waitFor(
      async () => (await facade.posts.page(room.id)).find((post) => post.dispatchId === dispatch.id && post.card?.type === 'worker'),
      (post) => post?.card?.state === 'unknown', 'worker card unknown after the crash', 15_000,
    )
    assert.ok(card !== undefined)
  })

  it('F12 through the real stream-json worker: at the budget the dispatch is failed with a terminated card, settled exactly once, and the child is ended — never F14 unknown', async () => {
    for (const budgets of [{ dispatch: 400 }, { adapter: 100, dispatch: 400 }, { adapter: 4_000, dispatch: 400 }]) {
      await rebuild(budgets)
      const { facade } = app!
      const bot = await facade.bots.create({
        name: 'Heidi', workingDirs: [repo!],
        agent: { kind: 'ccb-dev', command: process.execPath, args: [fakeClaude, '--mode', 'w-hang'] },
      })
      const room = await facade.rooms.create({ name: 'budgetroom', memberIds: [bot.id], replyMode: 'mentions' })
      const before = spawn.calls.length
      const dispatch = await facade.dispatch.start(bot.id, { roomId: room.id, repo: repo!, task: 'never ends' })
      const settled = await waitFor(() => facade.dispatch.get(dispatch.id), (record) => record?.state !== undefined && record?.state !== 'running', 'the dispatch to settle at the budget', 15_000)
      assert.equal(settled?.state, 'failed', `adapter=${String(budgets.adapter ?? 'default')} dispatch=${String(budgets.dispatch)}: F12, not F14`)
      assert.match(settled?.reason ?? '', /worker run exceeded 400 ms/u)
      const card = await workerCard(room.id, dispatch.id)
      assert.equal(card?.card?.state, 'terminated', 'the card follows the record')
      await waitFor(() => logs.some((entry) => entry.event === 'dispatch.settled'), (done) => done, 'the settlement logged (after its receipt command)', 15_000)
      const settles = logs.filter((entry) => entry.event === 'dispatch.settled')
      assert.deepEqual(settles.map((entry) => entry.data.state), ['failed'], 'exactly one settlement, and it is F12')
      assert.equal(logs.some((entry) => entry.event === 'dispatch.settleFailed' || entry.event === 'dispatch.settleSkipped'), false)
      const workerCall = spawn.calls.slice(before).find((call) => call.spec.cwd === dispatch.worktreePath)
      assert.ok(workerCall !== undefined, 'the worker child was opened in the worktree')
      await waitFor(() => workerCall.child.exitCode ?? workerCall.child.signalCode, (status) => status !== null, 'the worker child to be gone', 15_000)
      assert.equal(facade.dispatch.get(dispatch.id)?.state, 'failed')
    }
  })
})
