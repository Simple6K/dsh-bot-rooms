/**
 * The domain contract is in place but unimplemented (S0): every function exists with its final
 * name and throws `not implemented`, so the "基础层" agent fills bodies without changing call sites.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import * as domain from '../../shared/domain/index.ts'

const FUNCTIONS = [
  'parseMentions', 'audience', 'replyMentions', 'handoffTargets', 'mailId', 'operationIdFor', 'catchUpLines', 'fitCatchUp',
  'buildTurnBody', 'itemTransition', 'isOpenItem', 'closeGuard', 'validateWorkerDone', 'cardTransition', 'exhaustive',
] as const

test('every domain function is exported as a function', () => {
  for (const name of FUNCTIONS) assert.equal(typeof (domain as Record<string, unknown>)[name], 'function', name)
})

test('every domain function throws not implemented until the foundation agent lands', () => {
  const calls: Record<(typeof FUNCTIONS)[number], () => unknown> = {
    parseMentions: () => domain.parseMentions('@Ada hi', []),
    audience: () => domain.audience('@Ada hi', { memberIds: [], replyMode: 'mentions', designatedBotId: undefined }, []),
    replyMentions: () => domain.replyMentions('hi @Ada', [], 'b1'),
    handoffTargets: () => domain.handoffTargets({ reply: 'x', speakerBotId: 'b1', members: [], handedTo: [], depth: 0 }),
    mailId: () => domain.mailId('turn:p1:b1', 'b2'),
    operationIdFor: () => domain.operationIdFor({ kind: 'post', roomId: 'r1', postId: 'p1' }, 'b1'),
    catchUpLines: () => domain.catchUpLines({ messages: [], completed: new Map(), botId: 'b1' }),
    fitCatchUp: () => domain.fitCatchUp([]),
    buildTurnBody: () => domain.buildTurnBody({ roomName: 'r', botName: 'Ada', original: { id: 'p1', roomId: 'r1', seq: 1, author: { kind: 'human' }, text: 'x', createdAt: 0, turnOpIds: [] }, catchUp: '' }),
    itemTransition: () => domain.itemTransition('working', 'done', { kind: 'human' }),
    isOpenItem: () => domain.isOpenItem('working'),
    closeGuard: () => domain.closeGuard({ status: 'working', links: [] }, { workers: [] }),
    validateWorkerDone: () => domain.validateWorkerDone({ dispatchId: 'd1', subject: 's', body: 'b', outcome: 'succeeded' }),
    cardTransition: () => domain.cardTransition({ type: 'approval', state: 'pending', toolName: 'bash' }, { state: 'allowed' }),
    // exhaustive is only callable with a never; the cast mirrors a caller that missed a case.
    exhaustive: () => (domain.exhaustive as (value: unknown) => never)('missed'),
  }
  for (const name of FUNCTIONS) {
    assert.throws(calls[name], /not implemented/u, name)
  }
})

test('catch-up budget constants mirror the design', () => {
  assert.equal(domain.CATCH_UP_MAX, 24_000)
  assert.equal(domain.CATCH_UP_WINDOW, 40)
})
