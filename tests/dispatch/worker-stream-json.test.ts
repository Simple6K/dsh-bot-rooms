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
 *
 * Design 010 R2 / R3: the worker path keeps the init frame's session id on the record, and a follow-up in mode `resume`
 * spawns its child with `--resume <id>` — the resume that takes (same id on the new round, answer `resume`), the one whose
 * transcript is gone (`resume-miss`: a second child without `--resume`, briefed with the pointer, answer `fresh`) and the one
 * whose CLI never gives a verdict (`w-silent`: the same fallback after the bound, L34). Review fixes: a resumed child reports its
 * end like any child (F14 — unknown with / without a crash reason, never F12 at the budget); an attempt that dies before any
 * verdict is missed at once (the bound is for a CLI that hangs); after a fallback the fresh child is the one in the adapter's table.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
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

/** A real repository with one commit (no global hooks, no global identity needed); a realpath (macOS's tmp is a symlink — `prepare` places worktrees under the realpath'ed main root, design 011 N12). */
async function makeRepo(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-repo-')))
  await git(dir, ['init', '-q'])
  await git(dir, ['-c', 'user.email=bot-rooms@test', '-c', 'user.name=bot-rooms', 'commit', '-q', '--allow-empty', '-m', 'init'])
  return dir
}

/** The fake CLI's `--record` file: the argv it saw and the stdin lines it read (the last child that wrote it). */
function recordOf(path: string): { readonly argv: string[]; readonly stdinLines: string[] } {
  return JSON.parse(readFileSync(path, 'utf8')) as { readonly argv: string[]; readonly stdinLines: string[] }
}
const resumedArg = (argv: readonly string[]): string | undefined => (argv.includes('--resume') ? argv[argv.indexOf('--resume') + 1] : undefined)

describe('I · a ccb-dev worker through the real composition root: dispatch → stream-json openWorker → the run ends → dispatch unknown (F14)', () => {
  let app: BotRoomsApp | undefined
  let storage: Storage | undefined
  let repo: string | undefined
  const spawn = createNodeSpawn()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  after(async () => {
    await app?.dispose()
    await storage?.close()
    if (repo !== undefined) await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })

  /** `adapterBudget` / `dispatchBudget`: the two F12 timers (the adapter's own and host/dispatch's), separately on purpose; `retireWaitMs` bounds the resume verdict (design 010 L34). */
  async function build(budgets: { readonly adapter?: number; readonly dispatch?: number; readonly retireWaitMs?: number } = {}): Promise<void> {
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
        enabled: true, spawn, limits: {
          ...LIMITS,
          ...(budgets.adapter === undefined ? {} : { workerRunMaxMs: budgets.adapter }),
          ...(budgets.retireWaitMs === undefined ? {} : { workerRetireWaitMs: budgets.retireWaitMs }),
        },
        // Per-spawn tokens bound to the dispatch, the way `host/index.ts` mints them: the fake never calls back, but the binding is what the open relies on.
        issueToken: (identity) => `tk-${identity.botId}-${identity.dispatchId ?? 'bot'}`,
        revokeToken: () => undefined,
      },
    })
    app = createApp(storage, backends, { log, ...(budgets.dispatch === undefined ? {} : { workerRunMaxMs: budgets.dispatch }) })
    await app.recover()
  }

  async function rebuild(budgets: { readonly adapter?: number; readonly dispatch?: number; readonly retireWaitMs?: number } = {}): Promise<void> {
    await app?.dispose()
    app = undefined
    await storage?.close()
    if (repo !== undefined) await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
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
    assert.equal(settled?.worker.sessionId, 'sess-fresh-1', 'design 010 R3: the init frame\'s session id is kept on the worker path (it was discarded before)')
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

  /** A ccb-dev bot over the fake in `mode`, a room with it, and round 1 run to its end (its own, or the F12 budget when `dispatch` is given): a settled tip with a real worktree. The fake records each child under its dispatch id in `recordDir`. */
  async function settledRound(mode: string, recordDir: string, budgets: { readonly dispatch?: number; readonly retireWaitMs?: number }) {
    await rebuild(budgets)
    const { facade } = app!
    const bot = await facade.bots.create({
      name: 'Ivy', workingDirs: [repo!],
      agent: { kind: 'ccb-dev', command: process.execPath, args: [fakeClaude, '--mode', mode, '--record-dir', recordDir] },
    })
    const room = await facade.rooms.create({ name: 'resumeroom', memberIds: [bot.id], replyMode: 'mentions' })
    const first = await facade.dispatch.start(bot.id, { roomId: room.id, repo: repo!, task: 'make the tests green' })
    const settled = await waitFor(() => facade.dispatch.get(first.id), (record) => record !== undefined && record.state !== 'running', 'round 1 to settle', 15_000)
    return { facade, bot, room, first, settled }
  }
  /** The fake's record for one dispatch's last child (a fallback overwrites the attempt's). */
  const recordOfDispatch = (recordDir: string, dispatchId: string) => recordOf(join(recordDir, `${dispatchId}.json`))

  it('design 010 R2 / R3: a resume follow-up spawns `--resume <round 1\'s id>` with the revision as the message; the round records the same id and the answer says resume', async () => {
    const recordDir = await mkdtemp(join(tmpdir(), 'br-resume-'))
    const { facade, bot, first, settled } = await settledRound('w-hang', recordDir, { dispatch: 1_200 })
    assert.equal(settled!.worker.sessionId, 'sess-fresh-1', 'round 1 (a CLI that prints its init, then hangs) recorded its id')
    const before = spawn.calls.length
    const answer = await facade.dispatch.followUp(bot.id, { dispatchId: first.id, revision: 'also fix the docs', mode: 'resume' })
    assert.equal(answer.mode, 'resume', 'the init frame came: the resume took')
    assert.equal(answer.dispatch.followUpOf, first.id)
    assert.equal(answer.dispatch.worker.sessionId, 'sess-fresh-1', 'a resumed round is the same session (N1)')
    const round2 = spawn.calls.slice(before).find((call) => call.spec.cwd === first.worktreePath)
    assert.ok(round2 !== undefined, 'one child for round 2')
    assert.equal(resumedArg(round2.spec.argv), 'sess-fresh-1', 'the previous round\'s id is what the CLI is asked to resume')
    assert.equal(spawn.calls.slice(before).filter((call) => call.spec.cwd === first.worktreePath).length, 1, 'no fallback child')
    const record = recordOfDispatch(recordDir, answer.dispatch.id)
    const message = JSON.parse(record.stdinLines[0]!) as { session_id?: string; message: { content: string } }
    assert.equal(message.session_id, 'sess-fresh-1', `the stdin message names the resumed session, as the turn path's does: ${JSON.stringify(record)}`)
    rmSync(recordDir, { recursive: true, force: true })
    assert.ok(message.message.content.startsWith('## Revision (round 2 of 5)\nalso fix the docs'), message.message.content)
    assert.ok(logs.some((entry) => entry.event === 'worker.open' && entry.data.dispatchId === answer.dispatch.id && entry.data.resumeAttempt === true))
    assert.equal(logs.some((entry) => entry.event === 'backend.resumeFallback'), false)
    assert.equal(logs.some((entry) => entry.event === 'dispatch.followUpResumeFallback'), false)
    await waitFor(() => facade.dispatch.get(answer.dispatch.id), (record) => record?.state === 'failed', 'round 2 at its own budget', 15_000)
    await waitFor(() => round2.child.exitCode ?? round2.child.signalCode, (status) => status !== null, 'the resumed child to be gone', 15_000)
  })

  it('design 010 R2 / L29: a resume whose transcript is gone (the CLI\'s "No conversation found" result) → the attempt child is ended, a second child runs without `--resume` on the pointer brief, the answer says fresh and the round records the new id', async () => {
    const recordDir = await mkdtemp(join(tmpdir(), 'br-resume-miss-'))
    // `resume-miss` without `--resume` behaves like echo: round 1 runs normally and records its id; only the resumed child fails.
    const { facade, bot, first, settled } = await settledRound('resume-miss', recordDir, { retireWaitMs: 5_000 })
    assert.equal(settled!.worker.sessionId, 'sess-fresh-1')
    assert.equal(settled!.state, 'unknown', 'round 1 ran echo-like to its own end (no report → F14)')
    const before = spawn.calls.length
    const answer = await facade.dispatch.followUp(bot.id, { dispatchId: first.id, revision: 'also fix the docs', mode: 'resume' })
    assert.equal(answer.mode, 'fresh', 'the bot learns that the resume fell back')
    const children = spawn.calls.slice(before).filter((call) => call.spec.cwd === first.worktreePath)
    assert.equal(children.length, 2, 'the attempt, then the fresh child')
    assert.equal(resumedArg(children[0]!.spec.argv), 'sess-fresh-1')
    assert.equal(resumedArg(children[1]!.spec.argv), undefined, 'the fallback child resumes nothing')
    // The fresh child overwrites the dispatch's record once it has read its stdin; until then the attempt's is still there.
    const path = join(recordDir, `${answer.dispatch.id}.json`)
    const record = await waitFor(() => { try { return recordOf(path) } catch { return undefined } }, (value) => value !== undefined && !value.argv.includes('--resume'), 'the fresh child\'s record', 15_000)
    assert.ok(record !== undefined)
    assert.ok(record.stdinLines[0]!.includes('You continue the work of dispatch'), 'the fallback child is briefed with the pointer, not the revision alone')
    assert.ok(logs.some((entry) => entry.event === 'backend.resumeFallback' && entry.data.dispatchId === answer.dispatch.id), 'the adapter says why')
    assert.ok(logs.some((entry) => entry.event === 'dispatch.followUpResumeFallback' && entry.data.dispatchId === answer.dispatch.id), 'and host/dispatch says it for the round')
    assert.equal(logs.some((entry) => entry.event === 'dispatch.followUpResumeSkipped'), false, 'a session id was there: this is the backend\'s fallback, not L33')
    // The attempt's error result never reached host/dispatch as a status: the round ran to its own end on the fresh child.
    await waitFor(() => facade.dispatch.get(answer.dispatch.id), (record2) => record2?.state !== undefined && record2.state !== 'running', 'round 2 to end (echo mode)', 15_000)
    assert.notEqual(facade.dispatch.get(answer.dispatch.id)?.reason, 'worker crashed: claude stream-json exited code 1 without a result frame')
    await waitFor(() => children[0]!.child.exitCode ?? children[0]!.child.signalCode, (status) => status !== null, 'the attempt child to be gone', 15_000)
    rmSync(recordDir, { recursive: true, force: true })
  })

  it('design 010 R2 / L34: a resume whose CLI never gives a verdict → past workerRetireWaitMs it counts as failed: the attempt child is cancelled, the fresh child is briefed with the pointer, the answer says fresh', async () => {
    const recordDir = await mkdtemp(join(tmpdir(), 'br-resume-silent-'))
    // `w-silent` prints no init at all, so round 1 records no id: a hand-written one stands in for a round that had one.
    const { facade, bot, first } = await settledRound('w-silent', recordDir, { dispatch: 1_200, retireWaitMs: 300 })
    assert.equal(facade.dispatch.get(first.id)?.worker.sessionId, undefined, 'no init, no id (L34: a later resume would be L33)')
    await storage!.dispatches.update(first.id, (current) => ({ ...current, worker: { ...current.worker, sessionId: 'sess-hand-edited' } }))
    const before = spawn.calls.length
    const started = Date.now()
    const answer = await facade.dispatch.followUp(bot.id, { dispatchId: first.id, revision: 'go on', mode: 'resume' })
    assert.equal(Date.now() - started >= 280, true, 'the open waited for the bound before falling back')
    assert.equal(answer.mode, 'fresh')
    const children = spawn.calls.slice(before).filter((call) => call.spec.cwd === first.worktreePath)
    assert.equal(children.length, 2)
    assert.equal(resumedArg(children[0]!.spec.argv), 'sess-hand-edited')
    assert.equal(resumedArg(children[1]!.spec.argv), undefined)
    assert.ok(logs.some((entry) => entry.event === 'backend.resumeFallback' && entry.data.dispatchId === answer.dispatch.id && String(entry.data.reason).includes('no verdict within 300 ms')))
    await waitFor(() => children[0]!.child.exitCode ?? children[0]!.child.signalCode, (status) => status !== null, 'the attempt child is cancelled for good', 15_000)
    assert.equal(facade.dispatch.get(answer.dispatch.id)?.state, 'running', 'the fresh child runs the round')
    await waitFor(() => facade.dispatch.get(answer.dispatch.id), (record2) => record2?.state === 'failed', 'round 2 at its own budget', 15_000)
    rmSync(recordDir, { recursive: true, force: true })
  })

  it('design 010 F14 for a resumed round: the attempt child IS the round\'s child, so its end reaches host/dispatch — one that ends without worker_done settles unknown, never F12 at the budget', async () => {
    const recordDir = await mkdtemp(join(tmpdir(), 'br-resume-end-'))
    // echo under `--resume` prints its init carrying the resumed id, then a success result and exits: a resumed worker without a report.
    const { facade, bot, first, settled } = await settledRound('echo', recordDir, {})
    assert.equal(settled!.worker.sessionId, 'sess-fresh-1')
    assert.equal(settled!.state, 'unknown')
    const answer = await facade.dispatch.followUp(bot.id, { dispatchId: first.id, revision: 'also fix the docs', mode: 'resume' })
    assert.equal(answer.mode, 'resume')
    const round2 = await waitFor(() => facade.dispatch.get(answer.dispatch.id), (record) => record?.state === 'unknown', 'round 2 settled by its own child\'s end (F14)', 15_000)
    assert.equal(round2?.reason, 'worker ended without worker_done', "the resumed child's idle status reached the sink like a fresh child's would")
    // The record turns `unknown` inside the settle write; the `dispatch.settled` line follows the receipt enqueue — read it with a wait, not at once.
    await waitFor(() => logs.some((entry) => entry.event === 'dispatch.settled' && entry.data.dispatchId === answer.dispatch.id && entry.data.state === 'unknown'), (found) => found, 'the settlement is logged', 5_000)
    rmSync(recordDir, { recursive: true, force: true })
  })

  it('design 010 F14 for a resumed round, the crash: a child that dies after its init settles unknown with the crash reason on record and the card', async () => {
    const recordDir = await mkdtemp(join(tmpdir(), 'br-resume-crash-'))
    // crash-after-init: round 1 records its id before it dies; round 2 resumes, takes, and dies the same way.
    const { facade, bot, room, first } = await settledRound('crash-after-init', recordDir, {})
    assert.equal(facade.dispatch.get(first.id)?.worker.sessionId, 'sess-fresh-1')
    const answer = await facade.dispatch.followUp(bot.id, { dispatchId: first.id, revision: 'also fix the docs', mode: 'resume' })
    assert.equal(answer.mode, 'resume')
    const round2 = await waitFor(() => facade.dispatch.get(answer.dispatch.id), (record) => record?.state === 'unknown', 'round 2 settled by its own child\'s crash (F14)', 15_000)
    assert.equal(round2?.reason, 'worker crashed: claude stream-json exited code 3 without a result frame: Error: died after init')
    const card = await waitFor(
      async () => (await facade.posts.page(room.id)).find((post) => post.dispatchId === answer.dispatch.id && post.card?.type === 'worker'),
      (post) => post?.card?.state === 'unknown', 'the resumed round\'s card says unknown', 15_000,
    )
    assert.ok(card !== undefined)
    rmSync(recordDir, { recursive: true, force: true })
  })

  it('design 010 L29 / L34: a resume attempt whose CLI dies before any verdict is missed at once, not after workerRetireWaitMs — the fallback is fresh and the log names the exit, not a timeout', async () => {
    const recordDir = await mkdtemp(join(tmpdir(), 'br-resume-died-'))
    // `w-crash` prints no init, so round 1 records no id: a hand-written one stands in for a round that had one.
    const { facade, bot, first, settled } = await settledRound('w-crash', recordDir, { retireWaitMs: 5_000 })
    assert.equal(settled!.state, 'unknown')
    await storage!.dispatches.update(first.id, (current) => ({ ...current, worker: { ...current.worker, sessionId: 'sess-hand-edited' } }))
    const before = spawn.calls.length
    const started = Date.now()
    const answer = await facade.dispatch.followUp(bot.id, { dispatchId: first.id, revision: 'go on', mode: 'resume' })
    assert.equal(Date.now() - started < 3_000, true, `the open did not sit out the ${String(5_000)} ms bound: ${String(Date.now() - started)} ms`)
    assert.equal(answer.mode, 'fresh')
    const children = spawn.calls.slice(before).filter((call) => call.spec.cwd === first.worktreePath)
    assert.equal(children.length, 2)
    assert.equal(resumedArg(children[0]!.spec.argv), 'sess-hand-edited')
    assert.ok(logs.some((entry) => entry.event === 'backend.resumeFallback' && entry.data.dispatchId === answer.dispatch.id && String(entry.data.reason).includes('exited code 3 without a result frame')), 'the log names the attempt\'s exit')
    // The attempt's crash is the open's verdict, not a status of the round; the round then ends on its own (fresh) child, once.
    const round2 = await waitFor(() => facade.dispatch.get(answer.dispatch.id), (record) => record?.state === 'unknown', 'round 2 to end', 15_000)
    await waitFor(() => logs.filter((entry) => entry.event === 'dispatch.settled' && entry.data.dispatchId === answer.dispatch.id).length, (count) => count === 1, 'exactly one settlement of round 2', 15_000)
    assert.equal(round2?.state, 'unknown')
    rmSync(recordDir, { recursive: true, force: true })
  })

  it('design 010 L34: after a fallback the fresh child is the one in the adapter\'s table — a dispose ends it and nothing is left incomplete (a cancelled attempt\'s late finish never removes its successor)', async () => {
    const recordDir = await mkdtemp(join(tmpdir(), 'br-resume-table-'))
    const { facade, bot, first } = await settledRound('w-silent', recordDir, { dispatch: 2_500, retireWaitMs: 300 })
    await storage!.dispatches.update(first.id, (current) => ({ ...current, worker: { ...current.worker, sessionId: 'sess-hand-edited' } }))
    const before = spawn.calls.length
    const answer = await facade.dispatch.followUp(bot.id, { dispatchId: first.id, revision: 'go on', mode: 'resume' })
    assert.equal(answer.mode, 'fresh')
    const children = spawn.calls.slice(before).filter((call) => call.spec.cwd === first.worktreePath)
    assert.equal(children.length, 2)
    await waitFor(() => children[0]!.child.exitCode ?? children[0]!.child.signalCode, (status) => status !== null, 'the attempt child to be gone', 15_000)
    assert.equal(children[1]!.child.exitCode ?? children[1]!.child.signalCode, null, 'the fresh child (w-silent) runs the round')
    // Unload: every worker in the table is aborted; the fresh child must be among them — not a budget (round 2 never settled).
    assert.equal(logs.some((entry) => entry.event === 'dispatch.settled' && entry.data.dispatchId === answer.dispatch.id), false)
    await app!.dispose()
    app = undefined
    await waitFor(() => children[1]!.child.exitCode ?? children[1]!.child.signalCode, (status) => status !== null, 'the fresh child is ended by the dispose', 15_000)
    assert.equal(logs.some((entry) => entry.event === 'worker.disposeIncomplete'), false)
    rmSync(recordDir, { recursive: true, force: true })
  })
})
