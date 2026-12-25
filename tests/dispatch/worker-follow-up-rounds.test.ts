/**
 * Design 010 S2 · follow-up rounds, second half: `previousRound` (§4.2, L22), the structural paths over a lineage (N8),
 * the human command's removal (R1, F22), the tip that settles before the cancel (L11), the retire wait (L13 a / c — and a `resume` that
 * refuses on its timeout, L31), the
 * receipt's round prefix (分歧八) and the guards that run before the cancel (L14); the review's fixes for a round 1 whose
 * record settles while it is still being opened (N2: the shared worktree is never given back under round 2, the open wait
 * is bounded, the pool slot is reserved before the cancel, the bot is re-read after it). Same composition root as
 * `worker-follow-up.test.ts`.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createApiService } from '../../host/api/service.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { Dispatch } from '../../shared/domain/types.ts'
import { waitFor } from '../helpers/app-harness.ts'
import { receiptsOf, roomWith, waitReceiptLine } from './worker-receipt-helpers.ts'
import { workerCardOf } from './worker-receipt-helpers.ts'
import { logsOf, setup, type Built } from './worker-follow-up-helpers.ts'

const codeOf = (error: unknown): string | undefined => (error instanceof BotRoomsError ? error.code : undefined)
const rejectsCode = (promise: Promise<unknown>, code: string, detail?: string): Promise<void> =>
  assert.rejects(promise, (error: unknown) => codeOf(error) === code && (detail === undefined || error instanceof BotRoomsError && error.message.includes(detail)))
/** Long enough for a test to observe the wait, short enough for the timeout half of a case to finish. */
const RETIRE_WAIT_MS = 200

/** `followUp` in mode `fresh` over any app built by the harness (the first one or a restart), answering the new round alone. */
const followUp = (app: Built['app'], botId: string, input: { readonly dispatchId: string; readonly revision: string }): Promise<Dispatch> =>
  app.facade.dispatch.followUp(botId, { ...input, mode: 'fresh' }).then((opened) => opened.dispatch)

async function failedRound(built: Built, task = 'fix the flaky test', body = 'tests still red') {
  const { app } = built
  const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
  const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task })
  await app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 'Failed: tests red', body, outcome: 'failed' })
  return { roomId, ada, first }
}

describe('previousRound (design 010 §4.2, D3)', () => {
  it('(j) round 1 → undefined; round 2 → the previous round\'s task / state / report body / last 5 card steps / git log lines (fake shell, in the worktree) / branch / baseCommit', async (t) => {
    const built = await setup(t)
    const { app, shell } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'fix the flaky test' })
    for (let at = 1; at <= 7; at += 1) await app.facade.dispatch.progress(first.id, { at, text: `step ${String(at)}` })
    await app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 'later', body: 'tests still red, more steps', outcome: 'failed' })
    assert.equal(await app.facade.dispatch.previousRound(first.id), undefined, 'round 1 has no previous round')
    assert.equal(await app.facade.dispatch.previousRound('disp_nope'), undefined)
    assert.equal(shell.requests.length, 0, 'nothing runs git for a round 1')
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'go on' })
    shell.reply = () => ({ exitCode: 0, signal: null, stdout: 'abc123 fix the build\nabc124 tidy\n\n', stderr: '', truncated: false, timedOut: false })
    const prev = await app.facade.dispatch.previousRound(second.id)
    assert.deepEqual(prev, {
      round: 1, task: 'fix the flaky test', state: 'failed', report: 'tests still red, more steps',
      lastSteps: ['step 3', 'step 4', 'step 5', 'step 6', 'step 7'], commits: ['abc123 fix the build', 'abc124 tidy'],
      branch: first.branch, baseCommit: first.baseCommit,
    })
    assert.equal(shell.requests.length, 1)
    assert.equal(shell.requests[0]!.cwd, first.worktreePath)
    assert.equal(shell.requests[0]!.command, `git --no-optional-locks log --oneline -n ${String(LIMITS.workerPrevRoundCommitsMax)} '${first.baseCommit}..HEAD'`)
    // L22: a failing git is the log's, never the worker's.
    shell.reply = () => ({ exitCode: 128, signal: null, stdout: '', stderr: 'fatal: not a git repository', truncated: false, timedOut: false })
    assert.deepEqual((await app.facade.dispatch.previousRound(second.id))?.commits, [])
    assert.equal(logsOf(built, 'dispatch.prevRoundGitFailed').length, 1)
    shell.reply = () => { throw new Error('shell down') }
    assert.deepEqual((await app.facade.dispatch.previousRound(second.id))?.commits, [])
    assert.equal(logsOf(built, 'dispatch.prevRoundGitFailed').length, 2)
    // L22: a missing predecessor is undefined + a log, never a throw.
    await app.storage.dispatches.update(second.id, (current) => ({ ...current, followUpOf: 'disp_gone' }))
    assert.equal(await app.facade.dispatch.previousRound(second.id), undefined)
    assert.equal(logsOf(built, 'dispatch.lineageCorrupt').length, 1)
  })

  it('a previous round cancelled by D4 has no report (the cancel template is not the worker\'s), and the commits are bounded to 20 × 200', async (t) => {
    const built = await setup(t)
    const { app, shell } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'root' })
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'again' })
    assert.deepEqual(await app.facade.dispatch.previousRound(second.id), {
      round: 1, task: 'root', state: 'failed', report: undefined, lastSteps: [], commits: [], branch: first.branch, baseCommit: first.baseCommit,
    })
    shell.reply = () => ({ exitCode: 0, signal: null, stdout: Array.from({ length: 30 }, (_, at) => `c${String(at)} ${'x'.repeat(300)}`).join('\n'), stderr: '', truncated: false, timedOut: false })
    const commits = (await app.facade.dispatch.previousRound(second.id))!.commits
    assert.equal(commits.length, LIMITS.workerPrevRoundCommitsMax)
    assert.ok(commits.every((line) => line.length === LIMITS.workerReceiptStepMax))
  })

  it('without the shell dep the commits are empty and the rest of the previous round is still answered', async (t) => {
    const built = await setup(t, { shell: false })
    const { app } = built
    const { ada, first } = await failedRound(built)
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'go on' })
    assert.deepEqual(await app.facade.dispatch.previousRound(second.id), {
      round: 1, task: 'fix the flaky test', state: 'failed', report: 'tests still red', lastSteps: [], commits: [], branch: first.branch, baseCommit: first.baseCommit,
    })
    assert.equal(built.shell.requests.length, 0)
  })
})

describe('a lineage under the structural paths, the command face and the restart (N8, F22, L17)', () => {
  it('(k) cancelRoom cancels the running tip and leaves the ancestor rows as they were; purgeOrphans deletes the whole chain', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ada, first } = await failedRound(built)
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'go on' })
    await app.dispatch.cancelRoom(roomId, 'room removed')
    assert.equal(app.facade.dispatch.get(second.id)?.state, 'failed')
    assert.equal(app.facade.dispatch.get(second.id)?.reason, 'cancelled by the human: room removed')
    assert.equal((await workerCardOf(app, roomId, second.id))?.card?.state, 'terminated')
    assert.equal(app.facade.dispatch.get(first.id)?.reason, 'tests still red', 'round 1 is settled and stays so')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [[], ['cancelled by the human']])
    assert.equal(receiptsOf(app, roomId).length, 1, 'a structural cancel tells nobody (WF8); only round 1\'s own report did')
    // #4 decision A: deleting the room closes the lineage — the shared worktree goes back once, after the records settled.
    assert.deepEqual(built.worktree.removals, [first.worktreePath], 'the shared worktree is given back once when the room is removed')
    assert.equal(await app.dispatch.purgeOrphans(new Set<string>()), 2)
    assert.equal(app.facade.dispatch.list(ada).length, 0)
    assert.deepEqual(built.worktree.removals, [first.worktreePath], 'purgeOrphans does not remove the already-given-back directory a second time')
  })

  it('(l) there is no human follow-up command any more (R1): `dispatch.followUp` on the wire → invalidRequest at the parse, nothing opened; the card\'s cancel command still runs', async (t) => {
    const built = await setup(t)
    const { app } = built
    const service = createApiService({ app, atSeq: () => 0, epoch: () => 'epoch-1' })
    const { ada, first } = await failedRound(built)
    // An old client (not yet ⌘R) still sends the command: it is refused like any unknown command, before the dedup table and the module.
    await assert.rejects(async () => service.parseCommand({ command: { commandId: 'follow-up-1', type: 'dispatch.followUp', dispatchId: first.id, revision: 'from the card' } }),
      (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
    assert.equal(app.facade.dispatch.list(ada).length, 1, 'no record')
    assert.equal(built.workers.opened.length, 1, 'no worker')
    // The card's other command still reaches the module: the settled tip answers AlreadyReported (F22: a thrown command is not recorded).
    await rejectsCode(service.dispatch({ commandId: 'cancel-1', type: 'dispatch.cancel', dispatchId: first.id, reason: 'enough' }), 'AlreadyReported')
    assert.equal(app.facade.dispatch.get(first.id)?.reason, 'tests still red', 'the settled tip stays as it was')
  })

  it('(m) the tip reports while its follow-up is waiting for the tip\'s open → AlreadyReported once, the tip keeps its own outcome, the new round opens all the same (L11 / L13 c)', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    let release: () => void = () => undefined
    workers.holdOpen = new Promise<void>((resolve) => { release = resolve })
    const starting = app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'slow to start' })
    await waitFor(() => workers.opened.length, (count) => count === 1, 'the open began')
    const first = app.facade.dispatch.list(ada)[0]!
    const following = followUp(app, ada, { dispatchId: first.id, revision: 'go on' })
    // The follow-up waits for the open (no cancel yet): the worker reports in the meantime.
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    assert.equal(app.facade.dispatch.get(first.id)?.state, 'running')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [[]])
    await app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 'done after all', body: 'did it', outcome: 'succeeded' })
    release()
    // Round 1's own start sees its record settled when its worker appears: the stray is cancelled and the start reports it.
    await rejectsCode(starting, 'AlreadyReported')
    const second = await following
    assert.equal(app.facade.dispatch.get(first.id)?.state, 'succeeded')
    assert.equal(app.facade.dispatch.get(first.id)?.reason, 'did it')
    assert.equal(second.followUpOf, first.id)
    assert.equal(second.state, 'running')
    assert.equal(logsOf(built, 'dispatch.followUpTipSettled').length, 1)
    assert.equal(logsOf(built, 'dispatch.settleSkipped').length, 0)
    assert.equal(logsOf(built, 'dispatch.settled').some((data) => data.dispatchId === first.id && String(data.reason).includes('superseded')), false, 'the tip was never cancelled')
    // The worker that appeared after its dispatch settled is the re-check's stray, cancelled by name — never left in the worktree.
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['dispatch removed'], []])
    assert.equal(receiptsOf(app, roomId, ada).length, 0, 'a succeeded round makes no receipt')
    // N2: round 1's start fails after the follow-up took its worktree over — it must not give the shared worktree back.
    assert.deepEqual(built.worktree.removals, [])
  })

  it('(n) round 2 under F12 → its receipt line carries "[round 2 · revision of <root task>]"; round 1\'s receipt has no prefix (分歧八)', async (t) => {
    const built = await setup(t, { workerRunMaxMs: 40 })
    const { app } = built
    const { roomId, ada, first } = await failedRound(built)
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'try once more' })
    await waitFor(() => app.facade.dispatch.get(second.id)?.state, (state) => state === 'failed', 'round 2\'s budget')
    const line = await waitReceiptLine(app, roomId, second.id)
    assert.ok(line.text.startsWith('派工「[round 2 · revision of fix the flaky test] try once more」失败：worker run exceeded 40 ms'), line.text)
    const own = await waitReceiptLine(app, roomId, first.id)
    assert.ok(own.text.startsWith('派工「fix the flaky test」失败：tests still red'), own.text)
  })

  it('(o) every refusing guard runs before the cancel: a deleted / re-owned item → ItemNotFound / NotOwner with the running tip untouched (no cancel, no record); no worker backend → BackendUnavailable, the tip untouched', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ids: { Ada: ada, Grace: grace } } = await roomWith(app, 'Ada', 'Grace')
    const item = await app.facade.items.create({ roomId, ownerBotId: ada, title: 'ship it', actor: { kind: 'human' } })
    const tip = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'with an item', itemId: item.id })
    // L5-style hand edit: the item row is gone (today only a repair of the storage can make this).
    await app.storage.dispatches.update(tip.id, (current) => ({ ...current, itemId: 'item_gone' }))
    await rejectsCode(app.facade.dispatch.followUp(ada, { dispatchId: tip.id, revision: 'go on', mode: 'fresh' }), 'ItemNotFound')
    assert.equal(app.facade.dispatch.get(tip.id)?.state, 'running', 'a refused follow-up never cancels the tip (L14)')
    const foreign = await app.facade.items.create({ roomId, ownerBotId: grace, title: 'hers', actor: { kind: 'human' } })
    await app.storage.dispatches.update(tip.id, (current) => ({ ...current, itemId: foreign.id }))
    await rejectsCode(app.facade.dispatch.followUp(ada, { dispatchId: tip.id, revision: 'go on', mode: 'fresh' }), 'NotOwner')
    assert.equal(app.facade.dispatch.get(tip.id)?.state, 'running')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [[]])
    assert.equal(app.facade.dispatch.list(ada).length, 1, 'no record')
    // The bot lost its worker backend (a restart without one): refused the same way, the recovered tip stays unknown.
    // (The item is Ada's again: the Orca guard comes first and would otherwise be the one refusing.)
    await app.storage.dispatches.update(tip.id, (current) => ({ ...current, itemId: item.id }))
    await app.dispose()
    const next = await built.build({ workers: false })
    assert.equal(next.facade.dispatch.get(tip.id)?.state, 'unknown')
    await assert.rejects(next.facade.dispatch.followUp(ada, { dispatchId: tip.id, revision: 'go on', mode: 'fresh' }), (error: unknown) => error instanceof BotRoomsError && error.code === 'BackendUnavailable')
    assert.equal(next.facade.dispatch.get(tip.id)?.state, 'unknown')
    assert.equal(next.facade.dispatch.get(tip.id)?.reason, 'host restarted')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['plugin disposed']], 'only the dispose ended the worker — no refusal cancelled it')
    assert.equal(next.facade.dispatch.list(ada).length, 1)
  })

  it('(p) round 2 running at a restart → unknown · host restarted, its receipt carries the round prefix; the unknown round can be followed up (L17 / L20)', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ada, first } = await failedRound(built)
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'try once more' })
    await app.dispose()
    const next = await built.build()
    assert.equal(next.facade.dispatch.get(second.id)?.state, 'unknown')
    assert.equal(next.facade.dispatch.get(second.id)?.reason, 'host restarted')
    assert.equal((await workerCardOf(next, roomId, second.id))?.card?.state, 'unknown')
    const line = await waitReceiptLine(next, roomId, second.id)
    assert.ok(line.text.startsWith('派工「[round 2 · revision of fix the flaky test] try once more」状态未知（无回报）：host restarted'), line.text)
    const third = await followUp(next, ada, { dispatchId: second.id, revision: 'from the unknown round' })
    assert.equal(third.followUpOf, second.id)
    assert.equal(third.state, 'running')
    // The fresh brief names the unknown tip; how the tip ended is the worker's to fetch (prev-round), not the brief's to claim.
    assert.equal(workers.opened[2]!.worker.task.includes(`You continue the work of dispatch ${second.id} (round 2 of this task)`), true, workers.opened[2]!.worker.task)
    assert.equal(logsOf(built, 'dispatch.followUp').some((data) => data.dispatchId === third.id && data.round === 3), true)
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [[], ['plugin disposed'], []], 'the unknown tip had no session to cancel')
  })

  it('(q) a restart-orphaned unknown round asked for resume is not waited for (known limitation, L17): `retiring` is process memory, so the round opens at once on the stored id — the predecessor\'s child process is nobody\'s to vouch for', async (t) => {
    const built = await setup(t, { workerRetireWaitMs: RETIRE_WAIT_MS })
    const { app, workers } = built
    const { ada, first } = await failedRound(built)
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'try once more' })
    assert.equal(app.storage.dispatches.get(second.id)?.worker.sessionId, 'sess-2', 'the unknown tip carries its session id across the restart')
    await app.dispose()
    const next = await built.build()
    const started = Date.now()
    const answer = await next.facade.dispatch.followUp(ada, { dispatchId: second.id, revision: 'from the unknown round', mode: 'resume' })
    assert.equal(answer.mode, 'resume')
    assert.equal(answer.dispatch.followUpOf, second.id)
    assert.equal(workers.opened[2]!.worker.resumeSessionId, 'sess-2', 'the resumed id is the orphaned round\'s')
    assert.equal(Date.now() - started < RETIRE_WAIT_MS, true, 'nothing was waited for: there is no execution to wait on after a restart')
    assert.deepEqual(logsOf(built, 'dispatch.retireWaitTimedOut'), [])
    assert.deepEqual(logsOf(built, 'dispatch.followUpFailed'), [])
  })
})

describe('the previous round\'s execution ends before the new one starts (design 010 L13)', () => {
  it('(r) the tip is done but its `ended` has not resolved → round 2\'s openWorker waits for it; past workerRetireWaitMs it opens anyway with dispatch.retireWaitTimedOut', async (t) => {
    const built = await setup(t, { workerRetireWaitMs: RETIRE_WAIT_MS })
    const { app, workers } = built
    const { ada, first } = await failedRound(built)
    let release: () => void = () => undefined
    workers.ended = new Promise<void>((resolve) => { release = resolve })
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'go on' })
    assert.equal(workers.opened.length, 2, 'a session without `ended` (round 1 was opened before the knob) is not waited for')
    // Round 2 was opened with `ended`: reporting it settles the record while the execution "runs on".
    await app.facade.dispatch.report(second.id, { dispatchId: second.id, subject: 'done', body: 'did it', outcome: 'failed' })
    const following = followUp(app, ada, { dispatchId: second.id, revision: 'and again' })
    await new Promise((resolve) => { setTimeout(resolve, RETIRE_WAIT_MS / 4) })
    assert.equal(workers.opened.length, 2, 'round 3 waits for round 2\'s execution to end')
    assert.equal(logsOf(built, 'dispatch.retireWaitTimedOut').length, 0)
    // Every session opened from now on never reports its end: round 3's, for the bounded half below.
    workers.ended = new Promise<void>(() => undefined)
    release()
    const third = await following
    assert.equal(third.followUpOf, second.id)
    assert.equal(workers.opened.length, 3)
    assert.equal(logsOf(built, 'dispatch.retireWaitTimedOut').length, 0)
    // Bounded: an execution that never reports its end must not block the lineage for good.
    await app.facade.dispatch.report(third.id, { dispatchId: third.id, subject: 'done', body: 'did it', outcome: 'failed' })
    const started = Date.now()
    const fourth = await followUp(app, ada, { dispatchId: third.id, revision: 'past the wait' })
    assert.equal(fourth.followUpOf, third.id)
    assert.equal(Date.now() - started >= RETIRE_WAIT_MS - 20, true, 'the wait really was the bound')
    assert.deepEqual(logsOf(built, 'dispatch.retireWaitTimedOut').map((data) => data.dispatchId), [third.id])
    assert.equal(workers.opened.length, 4)
  })

  it('(s) the tip\'s open is still in flight → the follow-up waits for the registration, then cancels exactly once: no stray worker, the record fails with the superseded reason', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    let release: () => void = () => undefined
    workers.holdOpen = new Promise<void>((resolve) => { release = resolve })
    const starting = app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'slow to start' })
    await waitFor(() => workers.opened.length, (count) => count === 1, 'the open began')
    const first = app.facade.dispatch.list(ada)[0]!
    const following = followUp(app, ada, { dispatchId: first.id, revision: 'go on' })
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    assert.equal(app.facade.dispatch.get(first.id)?.state, 'running', 'not cancelled before its session exists')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [[]])
    release()
    await starting
    const second = await following
    assert.equal(app.facade.dispatch.get(first.id)?.reason, 'cancelled by the human: superseded by round 2')
    assert.equal((await workerCardOf(app, roomId, first.id))?.card?.state, 'terminated')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['cancelled by the human'], []], 'one cancel of the registered session, no "dispatch removed" stray')
    assert.equal(second.followUpOf, first.id)
    assert.equal(second.state, 'running')
    assert.equal(logsOf(built, 'dispatch.cancelFailed').length, 0)
  })

  it('(t) the human cancels a still-spawning round 1, then the bot follows it up: round 1\'s start reports AlreadyReported and does not give the shared worktree back; round 2 runs in it', async (t) => {
    const built = await setup(t)
    const { app, workers, worktree } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    let release: () => void = () => undefined
    workers.holdOpen = new Promise<void>((resolve) => { release = resolve })
    const starting = app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'slow to spawn' })
    await waitFor(() => workers.opened.length, (count) => count === 1, 'the open began')
    const first = app.facade.dispatch.list(ada)[0]!
    // The card's 「取消派工」 does not wait for the open (design 002): the record fails with no session to cancel.
    await app.dispatch.cancel(first.id)
    const following = followUp(app, ada, { dispatchId: first.id, revision: 'go on' })
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    assert.equal(workers.opened.length, 1, 'round 2 waits for the stray round 1 is still spawning')
    release()
    await rejectsCode(starting, 'AlreadyReported')
    const second = await following
    assert.equal(second.state, 'running')
    assert.equal(second.worktreePath, first.worktreePath)
    assert.equal(second.followUpOf, first.id)
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['dispatch removed'], []])
    assert.equal((await workerCardOf(app, roomId, first.id))?.card?.state, 'terminated')
    assert.deepEqual(worktree.removals, [], 'the shared worktree is not given back under round 2 (N2)')
  })

  it('(u) the wait for a tip\'s open is bounded by workerRetireWaitMs: a spawn that never answers does not lock the lineage — past the bound the tip is cancelled (dispatch.retireWaitTimedOut, phase open), round 2 opens, and the stray that appears after the follow-up returned is cancelled with the worktree kept', async (t) => {
    const built = await setup(t, { workerRetireWaitMs: RETIRE_WAIT_MS })
    const { app, workers, worktree } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    let release: () => void = () => undefined
    workers.holdOpen = new Promise<void>((resolve) => { release = resolve })
    t.after(() => { release() })
    const starting = app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'never answers' })
    await waitFor(() => workers.opened.length, (count) => count === 1, 'the open began')
    const first = app.facade.dispatch.list(ada)[0]!
    // Round 1's open awaits the promise it captured; only round 2's open is free from here.
    workers.holdOpen = undefined
    const following = followUp(app, ada, { dispatchId: first.id, revision: 'go on' })
    const second = await following
    assert.deepEqual(logsOf(built, 'dispatch.retireWaitTimedOut'), [{ dispatchId: first.id, waitMs: RETIRE_WAIT_MS, phase: 'open' }], 'the open wait really was the bound')
    assert.equal(app.facade.dispatch.get(first.id)?.state, 'failed')
    assert.equal(app.facade.dispatch.get(first.id)?.reason, 'cancelled by the human: superseded by round 2')
    assert.deepEqual(workers.opened.map((worker) => [...worker.cancels]), [[], []], 'there was no session to cancel; the stray is the re-check\'s')
    assert.equal(second.state, 'running')
    assert.equal(second.followUpOf, first.id)
    release()
    await rejectsCode(starting, 'AlreadyReported')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['dispatch removed'], []])
    // The claim went with the follow-up; the successor record it wrote keeps the worktree claimed durably.
    assert.deepEqual(worktree.removals, [])
    assert.equal((await workerCardOf(app, roomId, first.id))?.card?.state, 'terminated')
    const third = await followUp(app, ada, { dispatchId: second.id, revision: 'and again' })
    assert.equal(third.followUpOf, second.id, 'the lineage is not left locked')
  })

  it('(v) a follow-up that lands after round 1\'s record exists but before its card is written waits for the open: one registered session, one cancel, no stray, the card terminated, the worktree kept', async (t) => {
    // Released before the app is disposed (the hook order is the registration order): a write still held would block the table's write chain.
    let releaseWrite: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { releaseWrite = resolve })
    t.after(() => { releaseWrite() })
    const built = await setup(t)
    const { app, workers, worktree } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    // Hold round 1's progressPostId write: the record is `running`, the card is posted, no worker is spawned yet.
    const table = app.storage.dispatches
    const update = table.update.bind(table)
    let held = false
    table.update = async (id, changer) => {
      const current = table.get(id)
      if (!held && current !== undefined && current.progressPostId === undefined && current.state === 'running' && changer({ ...current }).progressPostId !== undefined) {
        held = true
        await gate
      }
      return update(id, changer)
    }
    const starting = app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'slow card' })
    await waitFor(() => held, (is) => is, 'the card write is held')
    const first = app.facade.dispatch.list(ada)[0]!
    assert.equal(first.state, 'running')
    const following = followUp(app, ada, { dispatchId: first.id, revision: 'go on' })
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    assert.equal(workers.opened.length, 0, 'nothing is spawned while round 1 is still being opened')
    assert.equal(app.facade.dispatch.get(first.id)?.state, 'running', 'the tip is not cancelled before its session exists')
    releaseWrite()
    await starting
    const second = await following
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['cancelled by the human'], []], 'one cancel of the registered session, no "dispatch removed" stray')
    assert.equal((await workerCardOf(app, roomId, first.id))?.card?.state, 'terminated')
    assert.equal(second.state, 'running')
    assert.deepEqual(worktree.removals, [])
  })

  it('(y) mode resume while the tip\'s execution has not ended within workerRetireWaitMs → invalidRequest "has not exited", dispatch.followUpFailed stage retire, no record, no worker, the tip already cancelled by D4 and the lineage free; the same tip retried once it ended opens round 2 resumed', async (t) => {
    // Released before the app is disposed (the hook order is the registration order): an execution still held would hang the dispose.
    let release: () => void = () => undefined
    const ended = new Promise<void>((resolve) => { release = resolve })
    t.after(() => { release() })
    const built = await setup(t, { workerRetireWaitMs: RETIRE_WAIT_MS })
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    workers.ended = ended
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'root' })
    assert.equal(app.storage.dispatches.get(first.id)?.worker.sessionId, 'sess-1', 'the running tip already recorded its session')
    // L31: the tip is cancelled (D4) and then waited for; the wait times out, and a resume refuses rather than share the transcript.
    const started = Date.now()
    await assert.rejects(app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'go on', mode: 'resume' }), (error: unknown) =>
      error instanceof BotRoomsError && error.code === 'invalidRequest' && error.message.includes('has not exited') && error.message.includes('try again'))
    assert.equal(Date.now() - started >= RETIRE_WAIT_MS - 20, true, 'the wait really was the bound')
    assert.deepEqual(logsOf(built, 'dispatch.retireWaitTimedOut'), [{ dispatchId: first.id, waitMs: RETIRE_WAIT_MS, phase: 'retire' }])
    assert.equal(logsOf(built, 'dispatch.followUpFailed').some((data) => data.id === first.id && data.stage === 'retire' && data.code === 'invalidRequest'), true)
    assert.equal(app.facade.dispatch.get(first.id)?.state, 'failed', 'D4 ran first: the cancel precedes the wait')
    assert.equal(app.facade.dispatch.get(first.id)?.reason, 'cancelled by the human: superseded by round 2')
    assert.equal((await workerCardOf(app, roomId, first.id))?.card?.state, 'terminated')
    assert.equal(app.facade.dispatch.list(ada).length, 1, 'no record')
    assert.equal(workers.opened.length, 1, 'no worker')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['cancelled by the human']])
    assert.equal(logsOf(built, 'dispatch.followUpResumeFallback').length, 0)
    // The lock, the reservation and the claim went with the refusal: once the predecessor ended, the same tip is retried and resumed.
    release()
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    workers.ended = undefined
    const answer = await app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'go on', mode: 'resume' })
    assert.equal(answer.mode, 'resume')
    assert.equal(answer.dispatch.followUpOf, first.id)
    assert.equal(answer.dispatch.state, 'running')
    assert.equal(workers.opened[1]!.worker.resumeSessionId, 'sess-1', 'the retry resumes the tip\'s session')
    assert.equal(logsOf(built, 'dispatch.retireWaitTimedOut').length, 1, 'the retry did not wait again')
  })

  it('(y-b) the L31 refusal, settled-tip branch: a settled tip whose `ended` never resolves + mode resume → invalidRequest phase retire, no record, no worker, nothing cancelled; a `fresh` follow-up of the same tip opens anyway', async (t) => {
    // Released before the app is disposed (the hook order is the registration order): an execution still held would hang the dispose.
    let release: () => void = () => undefined
    const ended = new Promise<void>((resolve) => { release = resolve })
    t.after(() => { release() })
    const built = await setup(t, { workerRetireWaitMs: RETIRE_WAIT_MS })
    const { app, workers } = built
    // Every session from here on never reports its end: round 1 settles (reported) while its execution "runs on" for good.
    workers.ended = ended
    const { ada, first } = await failedRound(built)
    await assert.rejects(app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'go on', mode: 'resume' }), (error: unknown) =>
      error instanceof BotRoomsError && error.code === 'invalidRequest' && error.message.includes('has not exited'))
    assert.deepEqual(logsOf(built, 'dispatch.retireWaitTimedOut'), [{ dispatchId: first.id, waitMs: RETIRE_WAIT_MS, phase: 'retire' }])
    assert.ok(logsOf(built, 'dispatch.followUpFailed').some((data) => data.id === first.id && data.stage === 'retire' && data.code === 'invalidRequest'))
    assert.equal(app.facade.dispatch.list(ada).length, 1, 'no record')
    assert.equal(workers.opened.length, 1, 'no worker')
    assert.equal(app.facade.dispatch.get(first.id)?.state, 'failed', 'a settled tip is not cancelled again')
    // L13: a fresh round only shares the worktree and opens anyway, past the same wait.
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'go on' })
    assert.equal(second.followUpOf, first.id)
    assert.equal(workers.opened.length, 2)
  })

  it('(y-c) the L31 refusal, open phase: a tip whose open is still in flight and whose record already carries a session id + mode resume → the bounded open wait, then invalidRequest phase open; the stray that appears later is cancelled by the re-check and, no successor existing, round 1\'s start gives its worktree back', async (t) => {
    let release: () => void = () => undefined
    // Released before the app is disposed (the hook order is the registration order): an open still held would hang the dispose.
    const held = new Promise<void>((resolve) => { release = resolve })
    t.after(() => { release() })
    const built = await setup(t, { workerRetireWaitMs: RETIRE_WAIT_MS })
    const { app, workers, worktree } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    workers.holdOpen = held
    const starting = app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'slow to start' })
    await waitFor(() => workers.opened.length, (count) => count === 1, 'the open began')
    const first = app.facade.dispatch.list(ada)[0]!
    // A backend that reports its id before its open resolves (L5-style hand edit: the fake reports after the hold).
    await app.storage.dispatches.update(first.id, (current) => ({ ...current, worker: { ...current.worker, sessionId: 'sess-early' } }))
    workers.holdOpen = undefined
    await assert.rejects(app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'go on', mode: 'resume' }), (error: unknown) =>
      error instanceof BotRoomsError && error.code === 'invalidRequest' && error.message.includes('has not exited'))
    assert.deepEqual(logsOf(built, 'dispatch.retireWaitTimedOut'), [{ dispatchId: first.id, waitMs: RETIRE_WAIT_MS, phase: 'open' }])
    assert.equal(app.facade.dispatch.get(first.id)?.state, 'failed', 'D4 ran first: the cancel precedes the refusal')
    assert.equal(app.facade.dispatch.get(first.id)?.reason, 'cancelled by the human: superseded by round 2')
    assert.equal(app.facade.dispatch.list(ada).length, 1, 'no record')
    assert.equal(workers.opened.length, 1, 'no worker')
    release()
    await rejectsCode(starting, 'AlreadyReported')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['dispatch removed']], 'the stray is the re-check\'s')
    // The refusal wrote no successor: round 1's failed open owns the worktree again and gives it back (N2 only protects a taken-over one).
    assert.deepEqual(worktree.removals, [first.worktreePath])
  })
})

describe('the tip is cancelled only once the follow-up owns what it needs (design 010 L8 / L14 / N2)', () => {
  const runningOf = (built: Built, botId: string): number => built.app.facade.dispatch.list(botId).filter((record) => record.state === 'running').length

  it('(w) the pool slot is reserved before the cancel: a `start` landing while the tip\'s cancel tears down is refused TooManyWorkers and the follow-up opens round 2 — the tip is not cancelled for nothing', async (t) => {
    // Released before the app is disposed (the hook order is the registration order): a cancel still held would hang the dispose.
    let releaseCancel: () => void = () => undefined
    const held = new Promise<void>((resolve) => { releaseCancel = resolve })
    t.after(() => { releaseCancel() })
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    workers.holdCancel = held
    const [tip, otherA, otherB] = (await Promise.all(['tip', 'a', 'b'].map((task) => app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task })))) as [Dispatch, Dispatch, Dispatch]
    const following = followUp(app, ada, { dispatchId: tip.id, revision: 'go on' })
    await waitFor(() => app.facade.dispatch.get(tip.id)?.state, (state) => state === 'failed', 'the tip settled; its cancel is still tearing down')
    // The tip's slot is free for the count, but the follow-up holds it: the same bot cannot take it in the window.
    await rejectsCode(app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'takes the freed slot' }), 'TooManyWorkers')
    releaseCancel()
    const second = await following
    assert.equal(second.state, 'running')
    assert.equal(runningOf(built, ada), 3, 'round 2 took the tip\'s slot, nothing else')
    assert.equal(app.facade.dispatch.list(ada).length, 4, 'no fifth record: the refused start wrote nothing')
    const cancelsOf = (dispatchId: string): readonly string[] => workers.opened.find((worker) => worker.worker.dispatchId === dispatchId)?.cancels ?? []
    assert.deepEqual(cancelsOf(tip.id), ['cancelled by the human'], 'the tip once, and nothing else')
    for (const other of [otherA.id, otherB.id, second.id]) assert.deepEqual(cancelsOf(other), [])
    assert.equal(app.facade.dispatch.get(otherA.id)?.state, 'running')
    assert.equal(app.facade.dispatch.get(otherB.id)?.state, 'running')
  })

  it('(x) the bot removed while the tip\'s cancel tears down → BotNotFound after the wait (dispatch.followUpFailed stage recheck): no record, no worker, the slot and the lock released', async (t) => {
    // Released before the app is disposed (the hook order is the registration order): a cancel still held would hang the dispose.
    let releaseCancel: () => void = () => undefined
    const held = new Promise<void>((resolve) => { releaseCancel = resolve })
    t.after(() => { releaseCancel() })
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    workers.holdCancel = held
    const tip = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'doomed' })
    const following = followUp(app, ada, { dispatchId: tip.id, revision: 'go on' })
    await waitFor(() => app.facade.dispatch.get(tip.id)?.state, (state) => state === 'failed', 'the tip settled; its cancel is still tearing down')
    // Leave the room, then delete the bot (BotInRoom): B3 → cancelBot walks the running records only — the tip is already
    // settled and round 2 does not exist yet, so nothing of this lineage is cancelled by it.
    await app.facade.rooms.removeMember(roomId, ada)
    await app.facade.bots.remove(ada)
    releaseCancel()
    await rejectsCode(following, 'BotNotFound')
    assert.equal(logsOf(built, 'dispatch.followUpFailed').some((data) => data.stage === 'recheck' && data.code === 'BotNotFound'), true)
    assert.equal(workers.opened.length, 1, 'no worker for a bot that no longer exists')
    assert.equal(app.facade.dispatch.list(ada).length, 1, 'no record')
  })

  it('(w-b) the D4 cancel itself is bounded: a tip whose teardown never answers does not hold the follow-up — past workerRetireWaitMs it goes on (dispatch.cancelWaitTimedOut), round 2 opens, and the lineage lock, the slot and the claim are free', async (t) => {
    // Released before the app is disposed (the hook order is the registration order): a cancel still held would hang the dispose.
    let releaseCancel: () => void = () => undefined
    const held = new Promise<void>((resolve) => { releaseCancel = resolve })
    t.after(() => { releaseCancel() })
    const built = await setup(t, { workerRetireWaitMs: RETIRE_WAIT_MS })
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    workers.holdCancel = held
    const tip = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'unkillable' })
    const started = Date.now()
    const second = await followUp(app, ada, { dispatchId: tip.id, revision: 'go on' })
    assert.equal(Date.now() - started < RETIRE_WAIT_MS * 4, true, 'the follow-up returned: the cancel was not awaited for good')
    assert.deepEqual(logsOf(built, 'dispatch.cancelWaitTimedOut'), [{ dispatchId: tip.id, waitMs: RETIRE_WAIT_MS }])
    assert.equal(app.facade.dispatch.get(tip.id)?.state, 'failed', 'the record was settled before the teardown was awaited')
    assert.equal(second.followUpOf, tip.id)
    assert.equal(second.state, 'running')
    assert.equal(workers.opened.length, 2)
    assert.equal(runningOf(built, ada), 1, 'the tip\'s slot went with its settlement; round 2 took it')
    // The lineage is free: a third round of the same chain can start while the tip's cancel is still tearing down.
    workers.holdCancel = undefined
    const third = await followUp(app, ada, { dispatchId: second.id, revision: 'and again' })
    assert.equal(third.followUpOf, second.id)
    assert.equal(workers.opened.length, 3)
  })
})
