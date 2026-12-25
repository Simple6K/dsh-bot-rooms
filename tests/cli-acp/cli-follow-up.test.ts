/**
 * Design 010 S3 · the two CLI verbs of the follow-up rounds (§4.1 ①', §4.2, R2) over the real composition root: `dispatch-follow-up`
 * is a bot verb (a worker token and another bot's token are refused before any Facade call) that reaches `facade.dispatch.followUp`
 * with the bot's chosen `mode` and answers the new round's number and the mode that ran; `prev-round` is a worker verb (a bot
 * token is refused) that reaches `facade.dispatch.previousRound` for the token's own dispatch only. The bin end-to-end leg
 * lives in `cli-routes.test.ts`.
 */
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { PreviousRound } from '../../shared/domain/types.ts'
import { createCliDispatcher, type CliIdentity } from '../../host/cli/index.ts'
import { roomWith } from '../dispatch/worker-receipt-helpers.ts'
import { setup } from '../dispatch/worker-follow-up-helpers.ts'

const unauthorized = (pattern: RegExp) => (error: unknown) => error instanceof BotRoomsError && error.code === 'unauthorized' && pattern.test(error.message)
const invalidRequest = (pattern: RegExp) => (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest' && pattern.test(error.message)

/** A reported (failed) round 1 of Ada's, in a room that also holds Bob: the usual starting point. */
async function failedRound(built: Awaited<ReturnType<typeof setup>>) {
  const { app } = built
  const { roomId, ids: { Ada: ada, Bob: bob } } = await roomWith(app, 'Ada', 'Bob')
  const first = await app.facade.dispatch.start(ada, { roomId, repo: '/repos/alpha', task: 'fix the flaky test' })
  await app.facade.dispatch.report(first.id, { dispatchId: first.id, subject: 'Failed: tests red', body: 'tests still red', outcome: 'failed' })
  return { roomId, ada, bob, first }
}

describe('host/cli dispatcher · design 010 follow-up verbs', () => {
  it('dispatch-follow-up reaches facade.dispatch.followUp for the token\'s own bot with its mode and answers round / branch / state / mode; a worker token, another bot\'s token, a blank revision, a missing or unknown mode and an unknown dispatch are refused with nothing opened', async (t) => {
    const built = await setup(t)
    const app = built.app
    const dispatch = createCliDispatcher({ app })
    const { ada, bob, first } = await failedRound(built)
    const asAda: CliIdentity = { botId: ada, dispatchId: undefined }
    const asBob: CliIdentity = { botId: bob, dispatchId: undefined }
    const asWorker: CliIdentity = { botId: ada, dispatchId: first.id }
    const body = { botId: ada, dispatchId: first.id, revision: 'also fix the docs', mode: 'fresh' }
    await assert.rejects(dispatch('dispatch-follow-up', body, asWorker), unauthorized(/worker token/u))
    await assert.rejects(dispatch('dispatch-follow-up', { ...body, botId: bob }, asAda), unauthorized(/bound to bot/u))
    await assert.rejects(dispatch('dispatch-follow-up', { ...body, botId: bob }, asBob), (error: unknown) => error instanceof BotRoomsError && error.code === 'NotOwner', 'Bob\'s own token naming Ada\'s dispatch is the Facade\'s NotOwner')
    await assert.rejects(dispatch('dispatch-follow-up', { ...body, revision: '' }), invalidRequest(/revision/u))
    await assert.rejects(dispatch('dispatch-follow-up', { ...body, revision: '   ' }, asAda), invalidRequest(/blank/u), 'the schema lets blanks through, the module trims and refuses')
    // R2: the mode is required and enumerated on the wire — a missing or unknown one never reaches the Facade, so no running tip is cancelled for it.
    await assert.rejects(dispatch('dispatch-follow-up', { botId: ada, dispatchId: first.id, revision: 'also fix the docs' }), invalidRequest(/mode/u))
    await assert.rejects(dispatch('dispatch-follow-up', { ...body, mode: 'new' }), invalidRequest(/mode/u))
    await assert.rejects(dispatch('dispatch-follow-up', { ...body, dispatchId: 'disp_gone' }, asAda), (error: unknown) => error instanceof BotRoomsError && error.code === 'UnknownDispatch')
    assert.equal(app.facade.dispatch.list(ada).length, 1, 'nothing was opened for a refused call')
    assert.equal(built.workers.opened.length, 1)

    // Round 2 is opened by a backend that records no session id (R3 not reached): the resume below then has nothing to name.
    built.workers.reportSessions = false
    const second = await dispatch('dispatch-follow-up', body, asAda) as { readonly dispatchId: string; readonly round: number; readonly branch: string; readonly state: string; readonly mode: string }
    assert.equal(second.state, 'running')
    assert.equal(second.branch, first.branch)
    assert.equal(second.mode, 'fresh', 'the answer names the mode that ran (R2)')
    assert.equal(app.facade.dispatch.get(second.dispatchId)?.followUpOf, first.id)
    assert.equal(built.workers.opened.length, 2)
    assert.equal(built.worktree.prepares.length, 1, 'the round shares round 1\'s worktree (D2)')
    // A resume on a tip without a stored session id opens fresh and says so (L33) — the CLI caller is told, not misled.
    built.workers.reportSessions = true
    const skipped = await dispatch('dispatch-follow-up', { ...body, dispatchId: second.dispatchId, revision: 'once more', mode: 'resume' }, asAda) as { readonly mode: string; readonly dispatchId: string }
    assert.equal(skipped.mode, 'fresh')
    // With a stored id the same call resumes and the answer says so (R2): the backend got round 3's id.
    const resumed = await dispatch('dispatch-follow-up', { ...body, dispatchId: skipped.dispatchId, revision: 'and again', mode: 'resume' }, asAda) as { readonly mode: string }
    assert.equal(resumed.mode, 'resume')
    assert.equal(built.workers.opened.at(-1)!.worker.resumeSessionId, 'sess-3', 'round 3\'s id is what round 4 resumes')
  })

  it('a third round past a removed worktree is WorktreeFailed judged before the running second round is touched; the round is derived from the chain, not a counter', async (t) => {
    const built = await setup(t)
    const app = built.app
    const dispatch = createCliDispatcher({ app })
    const { ada, first } = await failedRound(built)
    const asAda: CliIdentity = { botId: ada, dispatchId: undefined }
    const second = await dispatch('dispatch-follow-up', { botId: ada, dispatchId: first.id, revision: 'round 2', mode: 'fresh' }, asAda) as { readonly dispatchId: string; readonly round: number }
    assert.equal(second.round, 2)
    rmSync(first.worktreePath, { recursive: true, force: true })
    await assert.rejects(
      dispatch('dispatch-follow-up', { botId: ada, dispatchId: second.dispatchId, revision: 'round 3', mode: 'fresh' }, asAda),
      (error: unknown) => error instanceof BotRoomsError && error.code === 'WorktreeFailed' && /round 1's worktree/u.test(error.message),
    )
    assert.equal(app.facade.dispatch.get(second.dispatchId)?.state, 'running', 'L14: a refusal never cancels the tip')
    assert.equal(built.workers.opened.length, 2)
  })

  it('prev-round answers the worker token\'s own previous round (null for a first round); a bot token and a token of another dispatch are refused before the Facade', async (t) => {
    const built = await setup(t)
    const app = built.app
    const dispatch = createCliDispatcher({ app })
    const { ada, first } = await failedRound(built)
    const second = (await app.facade.dispatch.followUp(ada, { dispatchId: first.id, revision: 'also fix the docs', mode: 'fresh' })).dispatch
    await app.facade.dispatch.report(second.id, { dispatchId: second.id, subject: 'Done', body: 'all green', outcome: 'succeeded' })
    const asRound2: CliIdentity = { botId: ada, dispatchId: second.id }
    const asRound1: CliIdentity = { botId: ada, dispatchId: first.id }
    const previous = await dispatch('prev-round', { dispatchId: second.id }, asRound2) as PreviousRound | null
    assert.equal(previous?.round, 1)
    assert.equal(previous?.task, 'fix the flaky test')
    assert.equal(previous?.state, 'failed')
    assert.equal(previous?.report, 'tests still red')
    assert.deepEqual(previous?.lastSteps, [])
    assert.deepEqual(previous?.commits, [], 'the shell double answers an empty log')
    assert.equal(previous?.branch, first.branch)
    assert.equal(previous?.baseCommit, first.baseCommit)
    // The body's id may only repeat the token's own dispatch: another round of the same lineage is not readable through it.
    await assert.rejects(dispatch('prev-round', { dispatchId: second.id }, asRound1), unauthorized(/bound to dispatch/u))
    assert.equal(await dispatch('prev-round', { dispatchId: first.id }, asRound1), null, 'a first round has no previous round')
    await assert.rejects(dispatch('prev-round', { dispatchId: second.id }, { botId: ada, dispatchId: undefined }), unauthorized(/bound to dispatch none/u))
    assert.equal(await dispatch('prev-round', { dispatchId: 'disp_gone' }, { botId: ada, dispatchId: 'disp_gone' }), null)
  })
})
