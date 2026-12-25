/**
 * Design 010 S2 · host/dispatch follow-up rounds (§4.1 ②–④, N1–N8, L1–L36, R2 / R3): a follow-up of a dispatch opens a new round
 * on the same worktree / branch with `followUpOf` = the tip, briefing the new worker by mode (pointer-only `fresh`; `resume`
 * hands the tip's recorded session id to the backend, which answers with the mode that ran), a running tip is cancelled silently
 * first, and every guard that can refuse runs before that cancel. Real composition root over the fake workers (`./helpers.ts`),
 * which report session ids the way the real backends do; the guard / previous-round / restart / retire-wait cases are
 * `worker-follow-up-rounds.test.ts`, the backends' own resume paths are `tests/dispatch/worker-backend.test.ts` and
 * `tests/dispatch/worker-stream-json.test.ts`.
 */
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { Dispatch } from '../../shared/domain/types.ts'
import { waitFor } from '../helpers/app-harness.ts'
import { receiptsOf, roomWith, triggerOf } from './worker-receipt-helpers.ts'
import { workerCardOf } from './worker-receipt-helpers.ts'
import { logsOf, setup, type Built } from './worker-follow-up-helpers.ts'

const codeOf = (error: unknown): string | undefined => (error instanceof BotRoomsError ? error.code : undefined)
const rejectsCode = (promise: Promise<unknown>, code: string, detail?: string): Promise<void> =>
  assert.rejects(promise, (error: unknown) => codeOf(error) === code && (detail === undefined || error instanceof BotRoomsError && error.message.includes(detail)))

/** A reported (failed) round 1 and its bot / room: the usual starting point of a follow-up. */
async function failedRound(built: Built, task = 'fix the flaky test', body = 'tests still red') {
  const { app } = built
  const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
  const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task })
  await app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 'Failed: tests red', body, outcome: 'failed' })
  return { roomId, ada, first }
}

const runningOf = (built: Built, botId: string): number => built.app.facade.dispatch.list(botId).filter((record) => record.state === 'running').length

/**
 * `followUp` in mode `fresh` — the mode of every case here — answering the new round alone, like the Facade did before R2.
 * The answer's `mode` and the resume request are `(a)` / `(L33)` below.
 */
const followUp = (app: Built['app'], botId: string, input: { readonly dispatchId: string; readonly revision: string }): Promise<Dispatch> =>
  app.facade.dispatch.followUp(botId, { ...input, mode: 'fresh' }).then((opened) => opened.dispatch)

describe('host/dispatch follow-up rounds (design 010 S2)', () => {
  it('(a) a fresh follow-up of a failed round → a new record on round 1\'s worktree / branch / baseCommit / repo / item, no prepare, the worker briefed with a pointer in the same cwd, the card shows the revision alone, the answer says fresh', async (t) => {
    const built = await setup(t)
    const { app, workers, worktree } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const item = await app.facade.items.create({ roomId, ownerBotId: ada, title: 'ship it', actor: { kind: 'human' } })
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'fix the flaky test', itemId: item.id })
    await app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 'Failed: tests red', body: 'tests still red', outcome: 'failed' })
    const answer = await app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'also fix the docs', mode: 'fresh' })
    const second = answer.dispatch
    assert.equal(answer.mode, 'fresh', 'the answer names the mode that ran (R2)')
    assert.equal(second.state, 'running')
    assert.equal(second.followUpOf, first.id)
    for (const field of ['branch', 'worktreePath', 'baseCommit', 'repo', 'itemId'] as const) assert.equal(second[field], first[field], field)
    assert.equal(second.task, 'also fix the docs', 'the record shows the revision alone')
    assert.equal(worktree.prepares.length, 1, 'no worktree is prepared for a follow-up (D2)')
    assert.deepEqual(worktree.removals, [])
    assert.equal(workers.opened.length, 2)
    const opened = workers.opened[1]!
    assert.equal(opened.input.cwd, first.worktreePath)
    assert.equal(opened.worker.worktreePath, first.worktreePath)
    assert.equal(opened.worker.dispatchId, second.id, 'progress / approvals / worker_done bind to the new round')
    assert.equal(opened.worker.roomId, roomId)
    assert.equal(opened.worker.resumeSessionId, undefined, 'a fresh round resumes nothing')
    // R3: every round records its own worker's session id — the backend's report through `WorkerInput.onSession`, written once.
    assert.equal(app.storage.dispatches.get(first.id)?.worker.sessionId, 'sess-1', 'round 1 keeps the id its worker reported')
    assert.equal(app.storage.dispatches.get(second.id)?.worker.sessionId, 'sess-2', 'round 2 records its own (a fresh session)')
    assert.equal(answer.dispatch.worker.sessionId, 'sess-2', 'the id reaches the domain and the answer')
    // R2: the fresh brief is a pointer and the revision — no summary of the previous round (the worker fetches it on demand).
    const brief = opened.worker.task
    assert.ok(brief.startsWith('## Follow-up (round 2 of 5)\n'), brief)
    assert.ok(brief.includes(`You continue the work of dispatch ${first.id} (round 1 of this task) in this same worktree and branch`), brief)
    assert.ok(brief.includes('bot-rooms_worker_prev_round (dsh-agent) or the bot-rooms CLI verb prev-round'), brief)
    assert.equal(brief.includes('fix the flaky test'), false, 'the previous task is not injected')
    assert.equal(brief.includes('tests still red'), false, 'the previous report is not injected')
    assert.ok(brief.endsWith('## Revision (round 2 of 5)\nalso fix the docs'), brief)
    const card = (await workerCardOf(app, roomId, second.id))!
    assert.equal(card.card?.type, 'worker')
    assert.equal(card.card?.task, 'also fix the docs')
    assert.equal(card.card?.branch, first.branch)
    assert.ok(logsOf(built, 'dispatch.followUp').some((data) => data.dispatchId === second.id && data.followUpOf === first.id && data.round === 2 && data.mode === 'fresh'))
  })

  it('(L33) mode resume on a tip without a stored session id → opened fresh with the pointer brief, the answer says fresh, dispatch.followUpResumeSkipped; an unknown mode is invalidRequest before anything (N6)', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    // A round opened by a backend without session ids (or before R3): the resume request cannot be honoured and is not refused either.
    workers.reportSessions = false
    const { ada, first } = await failedRound(built)
    workers.reportSessions = true
    assert.equal(app.storage.dispatches.get(first.id)?.worker.sessionId, undefined)
    const answer = await app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'go on', mode: 'resume' })
    assert.equal(answer.mode, 'fresh', 'the bot learns that no resume happened')
    assert.equal(answer.dispatch.followUpOf, first.id)
    assert.ok(workers.opened[1]!.worker.task.includes(`You continue the work of dispatch ${first.id} (round 1 of this task)`), workers.opened[1]!.worker.task)
    assert.equal(workers.opened[1]!.worker.resumeSessionId, undefined)
    assert.equal(logsOf(built, 'dispatch.followUpResumeFallback').length, 0, 'nothing was handed to the backend, so nothing fell back there')
    assert.deepEqual(logsOf(built, 'dispatch.followUpResumeSkipped'), [{ dispatchId: first.id, reason: 'no session id' }])
    // The wire enumerates the mode; a caller reaching the module without it is refused before any guard with a side effect.
    await rejectsCode(app.facade.dispatch.followUp(ada, { dispatchId: answer.dispatch.id, revision: 'x', mode: 'new' as never }), 'invalidRequest', 'mode must be one of')
    assert.equal(app.facade.dispatch.get(answer.dispatch.id)?.state, 'running', 'the running tip is not cancelled by a bad mode')
    assert.equal(workers.opened.length, 2, 'no worker')
  })

  it('(y) mode resume with a stored session id → the backend gets the tip\'s id and the revision brief (the pointer brief as its fallback), the round records the SAME id, the answer says resume, the card shows the revision', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ada, first } = await failedRound(built, 'fix the flaky test', 'tests still red')
    const answer = await app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'also fix the docs', mode: 'resume' })
    const second = answer.dispatch
    assert.equal(answer.mode, 'resume', 'the backend restored the session, and says so')
    assert.equal(second.followUpOf, first.id)
    assert.equal(second.task, 'also fix the docs', 'the record and the card carry the revision alone, whatever the mode')
    const card = (await workerCardOf(app, roomId, second.id))!
    assert.equal(card.card?.type, 'worker')
    assert.equal(card.card?.task, 'also fix the docs')
    assert.equal(workers.opened.length, 2)
    const opened = workers.opened[1]!.worker
    assert.equal(opened.resumeSessionId, 'sess-1', 'the tip\'s recorded id is what the backend is asked to resume')
    assert.ok(opened.task.startsWith('## Revision (round 2 of 5)\nalso fix the docs'), opened.task)
    assert.ok(opened.freshBrief !== undefined && opened.freshBrief.includes(`You continue the work of dispatch ${first.id} (round 1 of this task)`), `${opened.freshBrief}: the fallback text travels along`)
    assert.equal(app.storage.dispatches.get(first.id)?.worker.sessionId, 'sess-1')
    assert.equal(app.storage.dispatches.get(second.id)?.worker.sessionId, 'sess-1', 'a resumed round is the same session: the record says so (N1)')
    assert.equal(logsOf(built, 'dispatch.followUpResumeFallback').length, 0)
    assert.ok(logsOf(built, 'dispatch.followUp').some((data) => data.dispatchId === second.id && data.mode === 'resume'))
  })

  it('(z) mode resume the backend cannot restore → the round opens fresh on the pointer brief, the answer says fresh, dispatch.followUpResumeFallback; the round records the fresh id', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { ada, first } = await failedRound(built)
    workers.failResume = true
    const answer = await app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'go on', mode: 'resume' })
    assert.equal(answer.mode, 'fresh', 'the bot learns that the resume fell back')
    assert.equal(answer.dispatch.followUpOf, first.id)
    assert.equal(workers.opened[1]!.worker.resumeSessionId, 'sess-1', 'the backend was asked; it could not')
    assert.ok(workers.opened[1]!.worker.freshBrief?.includes('## Revision (round 2 of 5)'), 'the fresh brief is the one the backend falls back on')
    assert.equal(app.storage.dispatches.get(answer.dispatch.id)?.worker.sessionId, 'sess-2', 'the fallback session is a new one, recorded as such')
    assert.deepEqual(logsOf(built, 'dispatch.followUpResumeFallback'), [{ dispatchId: answer.dispatch.id, followUpOf: first.id }])
    assert.ok(logsOf(built, 'dispatch.followUp').some((data) => data.dispatchId === answer.dispatch.id && data.mode === 'fresh'))
  })

  it('(ab) a session id reported after the round is gone never brings the record back, and a write that fails is the log\'s (never the round\'s)', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    // A backend whose id lands late (claude's init frame after a cancel): the report is kept and fired once the record is deleted.
    workers.reportSessions = false
    const { first } = await failedRound(built)
    const report = workers.opened[0]!.worker.onSession!
    await app.dispatch.purgeOrphans(new Set<string>())
    assert.equal(app.storage.dispatches.get(first.id), undefined, 'the round is gone')
    report({ mode: 'fresh', sessionId: 'sess-late' })
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    assert.equal(app.storage.dispatches.get(first.id), undefined, 'no resurrection')
  })

  it('(b) a running tip → cancelled silently (failed · superseded by round 2 · terminated card · one cancel · no worker-failed), then the new round runs; its brief points at the cancelled tip', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'fix the flaky test' })
    await app.facade.dispatch.progress(first.id, { at: 1, text: 'step 1' })
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'try again' })
    const tip = app.facade.dispatch.get(first.id)!
    assert.equal(tip.state, 'failed')
    assert.equal(tip.reason, 'cancelled by the human: superseded by round 2')
    assert.equal((await workerCardOf(app, roomId, first.id))?.card?.state, 'terminated')
    assert.equal(second.followUpOf, first.id)
    assert.equal(second.state, 'running')
    assert.equal(workers.opened.length, 2)
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['cancelled by the human'], []], 'the tip is cancelled exactly once, the new round not at all')
    assert.ok(workers.opened[1]!.worker.task.includes(`You continue the work of dispatch ${first.id} (round 1 of this task)`), workers.opened[1]!.worker.task)
    // D4: no receipt — the new round's card was written through the same system queue after the cancel's card patch.
    await workerCardOf(app, roomId, second.id)
    assert.equal(receiptsOf(app, roomId).length, 0)
    assert.equal(built.backend.deliveries.filter((delivery) => delivery.input.trigger.kind === 'worker_failed').length, 0)
    assert.equal(logsOf(built, 'dispatch.receiptQueued').length, 0)
    assert.equal(logsOf(built, 'dispatch.receiptFailed').length, 0)
    assert.equal(logsOf(built, 'dispatch.cancelFailed').length, 0)
  })

  it('(c) the round past the limit → FollowUpLimit naming the count and "start a new task", judged before the cancel: the last round is untouched, no record, no worker', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    let id = (await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'root task' })).id
    for (let round = 2; round <= LIMITS.workerFollowUpRoundsMax; round += 1) {
      await app.facade.dispatch.report(id, { dispatchId: id, subject: 'more', body: '', outcome: 'failed' })
      id = (await followUp(app, ada, { dispatchId: id, revision: `round ${String(round)}` })).id
    }
    assert.equal(app.facade.dispatch.list(ada).length, LIMITS.workerFollowUpRoundsMax)
    await assert.rejects(app.facade.dispatch.followUp(ada, { dispatchId: id, revision: 'one more', mode: 'fresh' }), (error: unknown) =>
      error instanceof BotRoomsError && error.code === 'FollowUpLimit' && error.message.includes(`already has ${String(LIMITS.workerFollowUpRoundsMax)} rounds`) && error.message.includes('start a new task'))
    assert.equal(app.facade.dispatch.get(id)?.state, 'running', 'the running tip is not cancelled by a refusal (L4)')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), workers.opened.map(() => []))
    assert.equal(app.facade.dispatch.list(ada).length, LIMITS.workerFollowUpRoundsMax, 'no record')
    assert.equal(workers.opened.length, LIMITS.workerFollowUpRoundsMax, 'no worker')
  })

  it("(c') the cap is the CONFIGURED one: `workerFollowUpRoundsMax: 2` refuses round 3 with `limit 2`, and 7 lets a chain grow past LIMITS (the app option must reach the dispatch module)", async (t) => {
    const two = await setup(t, { workerFollowUpRoundsMax: 2 })
    const twoRoom = await roomWith(two.app, 'Ada')
    let id = (await two.app.facade.dispatch.start(twoRoom.ids.Ada, { roomId: twoRoom.roomId, repo: '/repos/alpha', task: 'root task' })).id
    await two.app.facade.dispatch.report(id, { dispatchId: id, subject: 'more', body: '', outcome: 'failed' })
    id = (await followUp(two.app, twoRoom.ids.Ada, { dispatchId: id, revision: 'round 2' })).id
    await two.app.facade.dispatch.report(id, { dispatchId: id, subject: 'more', body: '', outcome: 'failed' })
    await assert.rejects(two.app.facade.dispatch.followUp(twoRoom.ids.Ada, { dispatchId: id, revision: 'round 3', mode: 'fresh' }), (error: unknown) =>
      error instanceof BotRoomsError && error.code === 'FollowUpLimit' && error.message.includes('already has 2 rounds') && error.message.includes('limit 2'))
    assert.equal(two.app.facade.dispatch.list(twoRoom.ids.Ada).length, 2, 'no third record')
    const seven = await setup(t, { workerFollowUpRoundsMax: 7 })
    const sevenRoom = await roomWith(seven.app, 'Ada')
    let deep = (await seven.app.facade.dispatch.start(sevenRoom.ids.Ada, { roomId: sevenRoom.roomId, repo: '/repos/alpha', task: 'root task' })).id
    for (let round = 2; round <= 7; round += 1) {
      await seven.app.facade.dispatch.report(deep, { dispatchId: deep, subject: 'more', body: '', outcome: 'failed' })
      deep = (await followUp(seven.app, sevenRoom.ids.Ada, { dispatchId: deep, revision: `round ${String(round)}` })).id
    }
    assert.equal(seven.app.facade.dispatch.list(sevenRoom.ids.Ada).length, 7, 'past LIMITS.workerFollowUpRoundsMax')
  })

  it('(d) a round that is not the tip → invalidRequest naming the tip; the running tip is not touched', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { ada, first } = await failedRound(built)
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'round 2' })
    await rejectsCode(app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'a fork', mode: 'fresh' }), 'invalidRequest', second.id)
    assert.equal(app.facade.dispatch.get(second.id)?.state, 'running')
    assert.equal(app.facade.dispatch.list(ada).length, 2, 'no fork (N3)')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [[], []])
  })

  it('(e) another bot names the dispatch → NotOwner, nothing happens; a blank revision → invalidRequest; an unknown id → UnknownDispatch', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { ada, first } = await failedRound(built)
    const grace = (await app.facade.bots.create({ name: 'Grace', workingDirs: ['/repos/alpha'] })).id
    await rejectsCode(app.facade.dispatch.followUp(grace, { dispatchId: first.id, revision: 'mine now', mode: 'fresh' }), 'NotOwner')
    await rejectsCode(app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: '   ', mode: 'fresh' }), 'invalidRequest')
    await rejectsCode(app.facade.dispatch.followUp(ada, { dispatchId: 'disp_nope', revision: 'x', mode: 'fresh' }), 'UnknownDispatch')
    assert.equal(app.facade.dispatch.list(ada).length, 1)
    assert.equal(workers.opened.length, 1)
  })

  it('(L5) a corrupt chain (a hand-edited followUpOf naming a missing round, a self-reference) → invalidRequest + dispatch.lineageCorrupt, before the cancel: the running tip is untouched', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'root' })
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'round 2' })
    await app.storage.dispatches.update(second.id, (current) => ({ ...current, followUpOf: 'disp_gone' }))
    await rejectsCode(app.facade.dispatch.followUp(ada, { dispatchId: second.id, revision: 'round 3', mode: 'fresh' }), 'invalidRequest', 'broken')
    assert.equal(logsOf(built, 'dispatch.lineageCorrupt').length, 1)
    assert.equal(app.facade.dispatch.get(second.id)?.state, 'running', 'not cancelled (N5: judged before the cancel)')
    await app.storage.dispatches.update(second.id, (current) => ({ ...current, followUpOf: second.id }))
    await rejectsCode(app.facade.dispatch.followUp(ada, { dispatchId: second.id, revision: 'round 3', mode: 'fresh' }), 'invalidRequest', 'broken')
    assert.equal(app.facade.dispatch.list(ada).length, 2)
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['cancelled by the human'], []])
  })

  it('(f) openWorker throws → the round is failed with the error and a failed card, the error is rethrown, the shared worktree is NOT given back; (q) the lineage is neither locked nor reserved: the next follow-up succeeds', async (t) => {
    const built = await setup(t)
    const { app, workers, worktree } = built
    const { roomId, ada, first } = await failedRound(built)
    workers.openError = new Error('spawn failed')
    await assert.rejects(app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'once more', mode: 'fresh' }), /spawn failed/u)
    const failed = app.facade.dispatch.list(ada)[1]!
    assert.equal(failed.followUpOf, first.id)
    assert.equal(failed.state, 'failed')
    assert.equal(failed.reason, 'worker open failed: spawn failed')
    assert.equal((await workerCardOf(app, roomId, failed.id))?.card?.state, 'failed')
    assert.equal(receiptsOf(app, roomId).filter((turn) => triggerOf(turn).dispatchId === failed.id).length, 0, 'a round that never started tells nobody (WF7)')
    assert.deepEqual(worktree.removals, [], 'the worktree is round 1\'s and stays (N2)')
    assert.equal(worktree.prepares.length, 1)
    workers.openError = undefined
    const third = await followUp(app, ada, { dispatchId: failed.id, revision: 'and again' })
    assert.equal(third.followUpOf, failed.id)
    assert.equal(third.state, 'running', 'a failed open leaves the lineage followable (L15)')
    assert.equal(logsOf(built, 'dispatch.start').some((data) => data.dispatchId === third.id && data.followUpOf === failed.id), true)
    // The pool slot of the failed round was released: the bot still gets its three workers.
    for (const task of ['second', 'third']) await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task })
    assert.equal(runningOf(built, ada), 3)
    await rejectsCode(app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'fourth' }), 'TooManyWorkers')
  })

  it('(g) two concurrent follow-ups of one lineage → one opens round 2, the other is refused as already starting (no fork, one cancel of the tip)', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'root' })
    const outcomes = await Promise.allSettled([
      followUp(app, ada, { dispatchId: first.id, revision: 'from the bot' }),
      followUp(app, ada, { dispatchId: first.id, revision: 'from the human' }),
    ])
    assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1)
    const refused = outcomes.find((outcome) => outcome.status === 'rejected')
    assert.ok(refused !== undefined && refused.status === 'rejected' && codeOf(refused.reason) === 'invalidRequest' && String(refused.reason.message).includes('already starting'))
    assert.equal(app.facade.dispatch.list(ada).length, 2)
    assert.equal(app.facade.dispatch.get(first.id)?.reason, 'cancelled by the human: superseded by round 2')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['cancelled by the human'], []])
  })

  it('(h) pool: three running including the tip → the follow-up cancels the tip and three run; three running besides the tip → TooManyWorkers, nothing cancelled, no record', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { roomId, ids: { Ada: ada, Grace: grace } } = await roomWith(app, 'Ada', 'Grace')
    const [tip, otherA, otherB] = (await Promise.all(['tip', 'a', 'b'].map((task) => app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task })))) as [Dispatch, Dispatch, Dispatch]
    const second = await followUp(app, ada, { dispatchId: tip.id, revision: 'again' })
    assert.equal(second.state, 'running')
    assert.equal(runningOf(built, ada), 3, 'the cancelled tip released its slot to the new round')
    assert.equal(app.facade.dispatch.get(otherA.id)?.state, 'running')
    assert.equal(app.facade.dispatch.get(otherB.id)?.state, 'running')
    // Grace: a settled tip plus three running workers of her own.
    const gTip = await app.facade.dispatch.start(grace, { roomId, repo: '/repos/alpha', task: 'g tip' })
    await app.facade.dispatch.report(gTip.id, { dispatchId: gTip.id, subject: 'done', body: 'half way', outcome: 'failed' })
    const gOthers = await Promise.all(['g1', 'g2', 'g3'].map((task) => app.facade.dispatch.start(grace, { roomId, repo: '/repos/alpha', task })))
    await rejectsCode(app.facade.dispatch.followUp(grace, { dispatchId: gTip.id, revision: 'full', mode: 'fresh' }), 'TooManyWorkers')
    assert.equal(app.facade.dispatch.get(gTip.id)?.reason, 'half way', 'the settled tip is not cancelled by a refusal (L8)')
    assert.equal(app.facade.dispatch.list(grace).length, 4, 'no record')
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['cancelled by the human'], [], [], [], [], [], [], []], 'only Ada\'s tip was cancelled (opened: tip, a, b, round 2, g tip, g1..g3)')
    assert.equal(gOthers.every((other) => app.facade.dispatch.get(other.id)?.state === 'running'), true)
  })

  it('(i) round 1\'s worktree directory is gone → WorktreeFailed ("start a new task"), judged before the cancel: no record, no card, the tip untouched', async (t) => {
    const built = await setup(t)
    const { app, workers } = built
    const { ada, first } = await failedRound(built)
    rmSync(first.worktreePath, { recursive: true, force: true })
    await assert.rejects(app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'again', mode: 'fresh' }), (error: unknown) =>
      error instanceof BotRoomsError && error.code === 'WorktreeFailed' && error.message.includes('start a new task'))
    assert.equal(app.facade.dispatch.list(ada).length, 1)
    assert.equal(workers.opened.length, 1)
    assert.equal(app.facade.dispatch.get(first.id)?.reason, 'tests still red')
  })

  it('a follow-up round reports like any other: succeeded → done card, no receipt, its item event mails the owner; its record is a full DispatchRecord (N1)', async (t) => {
    const built = await setup(t)
    const { app } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const item = await app.facade.items.create({ roomId, ownerBotId: ada, title: 'ship it', actor: { kind: 'human' } })
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'fix the flaky test', itemId: item.id })
    await app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 'half', body: 'still red', outcome: 'failed' })
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'finish it' })
    await app.facade.dispatch.report(second.id, { dispatchId: second.id, subject: 'done', body: 'did, found, remains' })
    const record = app.storage.dispatches.get(second.id)!
    assert.equal(record.state, 'succeeded')
    assert.equal(record.reason, 'did, found, remains')
    // R3: the field is written on the worker path — the id the backend reported for this round's own session (N1).
    assert.equal(record.worker.sessionId, 'sess-2', 'every round records its own worker\'s session id')
    assert.equal((await workerCardOf(app, roomId, second.id))?.card?.state, 'done')
    const commented = app.facade.items.events(item.id).filter((event) => event.kind === 'commented')
    assert.equal(commented.length, 2, 'one event per round (N1)')
    assert.notEqual(commented[1]?.mail, null, 'the successful round mails the owner like any round')
    assert.equal(receiptsOf(app, roomId, ada).length, 1, 'only round 1\'s own failed report made a receipt')
  })

  it('the round\'s worker keeps its own F12 budget and the previous round\'s timer is gone: the tip cancelled by D4 is never touched by its old timer', async (t) => {
    const built = await setup(t, { workerRunMaxMs: 60 })
    const { app, workers } = built
    const { roomId, ids: { Ada: ada } } = await roomWith(app, 'Ada')
    const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'root' })
    const second = await followUp(app, ada, { dispatchId: first.id, revision: 'again' })
    await waitFor(() => app.facade.dispatch.get(second.id)?.state, (state) => state === 'failed', 'round 2\'s own budget')
    await new Promise((resolve) => { setTimeout(resolve, 80) })
    assert.equal(app.facade.dispatch.get(first.id)?.reason, 'cancelled by the human: superseded by round 2', 'round 1 settled once, by the cancel')
    assert.equal(logsOf(built, 'dispatch.settleSkipped').length, 0)
    assert.deepEqual(workers.opened.map((worker) => worker.cancels), [['cancelled by the human'], ['timeout']])
    assert.equal(logsOf(built, 'dispatch.settled').filter((data) => data.dispatchId === first.id).length, 1)
  })
})
