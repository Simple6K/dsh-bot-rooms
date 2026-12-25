/**
 * Design 009 S1 (link 1, protocol / domain only): the receipt id is one per failed settlement (N1, D2),
 * `receiptOutcomeOf` decides 发 / 不发 as a pure function (K3), and the receipt body is self-sufficient and
 * asks for at most one @ (K5). The host-side wiring (S2 / S3) has its own files.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { HANDOFF_REPLY_TOOL, RECEIPT_CANCEL_PREFIXES, RECEIPT_CANCEL_REASONS, buildTurnBody, mailId, operationIdFor, receiptOutcomeOf, receiptSinceThenOf, turnEndNoticeOf } from '../../shared/domain/index.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { Receipt, ReceiptEnd, ReceiptOutcome, TurnTrigger } from '../../shared/domain/index.ts'

const handoff = (mailId = 'turn:p1:alice:bob'): Extract<TurnTrigger, { kind: 'handoff' }> => ({ kind: 'handoff', roomId: 'r1', mailId, fromPostId: 'p1' })
const receipt = (attempts: number, settledAt: number, mailId = 'turn:p1:alice:bob'): Extract<TurnTrigger, { kind: 'handoff_failed' }> => ({
  kind: 'handoff_failed', roomId: 'r1', mailId, targetName: 'Bob', outcome: 'failed', error: 'timeout', attempts, settledAt,
})
const due = (trigger: TurnTrigger, state: 'failed' | 'cancelled', error: string, overrides: Partial<Parameters<typeof receiptOutcomeOf>[0]> = {}): ReceiptOutcome | undefined =>
  receiptOutcomeOf({ trigger, end: { state, error }, declined: false, clear: { clearSeq: undefined, fromPostSeq: undefined }, ...overrides })

test('the receipt id is the same for the same (mailId, attempts, settledAt), and differs when either the attempts or the settlement time do', () => {
  assert.equal(operationIdFor(receipt(1, 1_700)), 'turn:mail:turn:p1:alice:bob:failed:1:1700')
  assert.equal(operationIdFor(receipt(1, 1_700)), operationIdFor(receipt(1, 1_700)))
  assert.notEqual(operationIdFor(receipt(1, 1_700)), operationIdFor(receipt(2, 1_700)), 'a retry that failed again is a new receipt (F14)')
  assert.notEqual(operationIdFor(receipt(1, 1_700)), operationIdFor(receipt(1, 1_701)), 'a cancel while queued leaves attempts alone: the settlement time tells them apart (F2 / F3)')
  // The outcome is not part of the id: one settlement has one outcome.
  assert.equal(operationIdFor({ ...receipt(1, 1_700), outcome: 'cancelled' }), operationIdFor(receipt(1, 1_700)))
})

test('the receipt id collides with neither the hand-off turn, the declined receipt, a wake nor a post turn of the same mail / post id', () => {
  const id = operationIdFor(receipt(3, 9))
  assert.notEqual(id, operationIdFor(handoff()))
  assert.notEqual(id, operationIdFor({ kind: 'handoff_result', roomId: 'r1', mailId: 'turn:p1:alice:bob' }))
  // A may @ Cy from its receipt turn: that mail's id extends the receipt id, and Cy's own receipt extends it again — three distinct ids.
  const fromReceipt = mailId(id, 'cy')
  assert.equal(operationIdFor({ ...handoff(fromReceipt), mailId: fromReceipt }), `turn:mail:${id}:cy`)
  assert.notEqual(operationIdFor({ ...handoff(fromReceipt), mailId: fromReceipt }), id)
  assert.notEqual(operationIdFor(receipt(1, 1_701, fromReceipt)), operationIdFor({ ...handoff(fromReceipt), mailId: fromReceipt }))
  assert.notEqual(id, operationIdFor({ kind: 'wake', roomId: 'r1', eventId: 'turn:p1:alice:bob' }, 'bob'))
  assert.equal(operationIdFor({ kind: 'worker_failed', roomId: 'r1', dispatchId: 'disp_1', outcome: 'failed' }), 'turn:dispatch:disp_1', 'a dispatch settles once: no attempts, no time (DW6)')
})

test('any failure of a hand-off turn is due, whatever its reason', () => {
  for (const reason of ['timeout', 'ceiling', 'bot removed', 'the CLI exited 1', 'no reply found after restart']) {
    assert.equal(due(handoff(), 'failed', reason), 'failed', reason)
  }
  assert.equal(due({ ...handoff(), mailId: 'm2' }, 'failed', 'bot removed'), 'failed')
})

test('a cancel is due only for the enumerated reasons and the stream-json abort prefix', () => {
  assert.deepEqual([...RECEIPT_CANCEL_REASONS], ['cancelled by user', 'bot left the room', 'cancelled by the agent'])
  assert.deepEqual([...RECEIPT_CANCEL_PREFIXES], ['agent aborted the turn'])
  for (const reason of [...RECEIPT_CANCEL_REASONS, 'agent aborted the turn (aborted)', 'agent aborted the turn (d']) {
    assert.equal(due(handoff(), 'cancelled', reason), 'cancelled', reason)
  }
  for (const reason of ['history cleared', 'room removed', 'bot removed', 'plugin disposed', 'session closed', 'cancelled by users', 'agent aborted', 'Agent aborted the turn (x)']) {
    assert.equal(due(handoff(), 'cancelled', reason), undefined, reason)
  }
})

test('only hand-off turns are receipted: a receipt turn, the declined receipt, a wake, a worker receipt and a post turn are not', () => {
  const others: readonly TurnTrigger[] = [
    { kind: 'post', roomId: 'r1', postId: 'p1' }, { kind: 'handoff_result', roomId: 'r1', mailId: 'm1' }, { kind: 'wake', roomId: 'r1', eventId: 'e1' },
    receipt(1, 1), { kind: 'worker_failed', roomId: 'r1', dispatchId: 'disp_1', outcome: 'failed' },
  ]
  for (const trigger of others) {
    assert.equal(due(trigger, 'failed', 'timeout'), undefined, trigger.kind)
    assert.equal(due(trigger, 'cancelled', 'cancelled by user'), undefined, trigger.kind)
  }
})

test('a target that declined before gets no receipt, even when its turn then fails; the guards beat the outcome', () => {
  assert.equal(due(handoff(), 'failed', 'timeout', { declined: true }), undefined)
  assert.equal(due(handoff(), 'cancelled', 'cancelled by user', { declined: true }), undefined)
})

test('under the clear point nothing is due; an unknown trigger seq or no clear point does not block', () => {
  const clear = (clearSeq: number | undefined, fromPostSeq: number | undefined) => ({ clear: { clearSeq, fromPostSeq } })
  assert.equal(due(handoff(), 'failed', 'timeout', clear(10, 10)), undefined, 'seq == clear point is under it (I1: the clear folds seq <= clear)')
  assert.equal(due(handoff(), 'failed', 'timeout', clear(10, 3)), undefined)
  assert.equal(due(handoff(), 'cancelled', 'cancelled by user', clear(10, 10)), undefined)
  assert.equal(due(handoff(), 'failed', 'timeout', clear(10, 11)), 'failed')
  assert.equal(due(handoff(), 'cancelled', 'cancelled by user', clear(10, 11)), 'cancelled')
  assert.equal(due(handoff(), 'failed', 'timeout', clear(undefined, 3)), 'failed', 'never cleared')
  assert.equal(due(handoff(), 'failed', 'timeout', clear(10, undefined)), 'failed', 'the trigger post is gone: an unknown seq is not under the point (same as refuseRetryBeforeClear)')
})

const system = (text = ''): Parameters<typeof buildTurnBody>[0]['original'] => ({ id: 'sys', roomId: 'r1', seq: 0, author: { kind: 'system' }, text, createdAt: 0, turns: [] })
const body = (handoffFailed: NonNullable<Parameters<typeof buildTurnBody>[0]['handoffFailed']>) =>
  buildTurnBody({ roomName: 'Release', botName: 'Alice', original: system(), catchUp: '[]', members: ['Bob', 'Cy'], handoffFailed })
const instruction = (text: string): string => text.slice(text.indexOf('</quoted_room_history>\n\n') + '</quoted_room_history>\n\n'.length)
const FAILED = { targetName: 'Bob', outcome: 'failed', error: 'timeout', lastSteps: [], depthCapped: false } as const

test('the receipt body names the target, the outcome word and the reason, keeps the room rules and the roster, and says nothing about handoff_reply', () => {
  const text = body({ ...FAILED, error: 'exit 1' })
  assert.ok(text.startsWith('You are responding in the shared group "Release" as "Alice".'))
  assert.ok(text.includes('@Bob, @Cy'), 'the roster stays: A may hand the work to someone else')
  assert.equal(instruction(text).startsWith('The turn you asked Bob to take with @Bob failed — exit 1.\n\n'), true)
  const cancelled = body({ ...FAILED, outcome: 'cancelled', error: 'cancelled by user' })
  assert.ok(instruction(cancelled).startsWith('The turn you asked Bob to take with @Bob was cancelled — cancelled by user.'))
  assert.equal(text.includes(HANDOFF_REPLY_TOOL), false, 'a receipt is not a hand-off')
})

test('the receipt carries at most the last 10 steps, and the placeholder when there are none', () => {
  assert.equal(LIMITS.handoffReceiptStepsMax, 10)
  const steps = Array.from({ length: 12 }, (_, index) => `tool: Bash · step ${String(index)}`)
  const text = instruction(body({ ...FAILED, lastSteps: steps }))
  assert.ok(text.includes('Last steps of its turn:\n- tool: Bash · step 2\n- tool: Bash · step 3'))
  assert.ok(text.includes('- tool: Bash · step 11\n\n'))
  assert.equal(text.includes('step 0'), false)
  assert.equal(text.includes('step 1\n'), false)
  assert.equal(instruction(body(FAILED)).includes('(No activity record of its turn survived.)'), true)
})

test('a retried target is noted instead of its steps, in three wordings', () => {
  const steps = ['tool: Bash · ran']
  const done = instruction(body({ ...FAILED, lastSteps: steps, sinceThen: 'done' }))
  assert.ok(done.includes('The human has retried Bob since, and that retry completed.'))
  assert.equal(done.includes('ran'), false, 'the ring belongs to the retry (N4)')
  assert.ok(instruction(body({ ...FAILED, sinceThen: 'running' })).includes('The human has retried Bob since; that retry is queued or running now.'))
  assert.ok(instruction(body({ ...FAILED, sinceThen: 'failed' })).includes('The human has retried Bob since, and that retry failed too.'))
})

test('the depth-cap sentence appears only when capped; the one-@ advice is always there', () => {
  const capped = 'This hand-off chain has reached its depth limit (3): an @ in your reply wakes nobody'
  assert.equal(instruction(body(FAILED)).includes(capped), false)
  assert.equal(instruction(body({ ...FAILED, depthCapped: true })).includes(capped), true)
  for (const depthCapped of [false, true]) {
    assert.ok(instruction(body({ ...FAILED, depthCapped })).includes('or @ exactly one member to hand it to — do not @ everyone.'))
  }
  // `DECISIONS.md` O: the configured cap is the number the prose names (the host passes `handoffs.depthMax`); absent → LIMITS.
  assert.ok(instruction(body({ ...FAILED, depthCapped: true, depthLimit: 32 })).includes('reached its depth limit (32): an @ in your reply wakes nobody'))
  assert.equal(instruction(body({ ...FAILED, depthCapped: true, depthLimit: 32 })).includes('(3)'), false)
})

test('the reason is cut to handoffReceiptReasonMax code units inside the body, whatever the caller passed', () => {
  assert.equal(LIMITS.handoffReceiptReasonMax, 300)
  const text = instruction(body({ ...FAILED, error: 'x'.repeat(2_000) }))
  assert.ok(text.includes(`failed — ${'x'.repeat(300)}.\n\n`))
  assert.equal(text.includes('x'.repeat(301)), false)
})

test('handoffRejected still wins over handoffFailed when both are passed; handoffFailed wins over workerFailed', () => {
  const both = buildTurnBody({ roomName: 'R', botName: 'A', original: system(), catchUp: '', handoffRejected: { fromName: 'Bob', reason: undefined }, handoffFailed: FAILED })
  assert.ok(both.includes('Bob declined the hand-off you asked for'))
  const overWorker = buildTurnBody({ roomName: 'R', botName: 'A', original: system(), catchUp: '', handoffFailed: FAILED, workerFailed: { dispatchId: 'disp_1', task: 't', outcome: 'failed', reason: 'r', lastSteps: [] } })
  assert.ok(overWorker.includes('The turn you asked Bob to take'))
})

test('turnEndNoticeOf (S3, K6): every non-post failure post carries turn-failed (with the receipt when one exists); only a cancelled post with a receipt carries turn-cancelled; a post turn gets none', () => {
  const failed: ReceiptEnd = { state: 'failed', error: 'boom' }
  const cancelled: ReceiptEnd = { state: 'cancelled', error: 'cancelled by user' }
  const notified: Receipt = { botName: 'Alice', targetName: 'Bob', state: 'notified' }
  const turn = (trigger: TurnTrigger) => ({ operationId: 'turn:x', trigger })
  for (const trigger of [handoff(), { kind: 'wake', roomId: 'r1', eventId: 'e1' } as TurnTrigger, receipt(1, 1)]) {
    assert.deepEqual(turnEndNoticeOf(turn(trigger), failed, notified, false), { kind: 'turn-failed', turnOpId: 'turn:x', receipt: notified }, trigger.kind)
    assert.deepEqual(turnEndNoticeOf(turn(trigger), failed, undefined, false), { kind: 'turn-failed', turnOpId: 'turn:x' }, `${trigger.kind}: no receipt key`)
    assert.deepEqual(turnEndNoticeOf(turn(trigger), cancelled, notified, false), { kind: 'turn-cancelled', turnOpId: 'turn:x', receipt: notified }, trigger.kind)
    assert.equal(turnEndNoticeOf(turn(trigger), cancelled, undefined, false), undefined, `${trigger.kind}: a structural cancel has no line and no button`)
  }
  const post: TurnTrigger = { kind: 'post', roomId: 'r1', postId: 'p1' }
  assert.equal(turnEndNoticeOf(turn(post), failed, notified, false), undefined, 'its retry button hangs on the trigger post')
  assert.equal(turnEndNoticeOf(turn(post), cancelled, notified, false), undefined)
})

test('turnEndNoticeOf (K6): a failure the host will not retry gets no notice when it owes no receipt — the client gates its button on the failure post\'s own seq, which is above the clear point', () => {
  const failed: ReceiptEnd = { state: 'failed', error: 'boom' }
  const turn = (trigger: TurnTrigger) => ({ operationId: 'turn:x', trigger })
  for (const trigger of [handoff(), { kind: 'wake', roomId: 'r1', eventId: 'e1' } as TurnTrigger, receipt(1, 1)]) {
    assert.equal(turnEndNoticeOf(turn(trigger), failed, undefined, true), undefined, `${trigger.kind}: retryRefused, no receipt`)
  }
  // A receipt is kept whatever the host says about the retry: its result line is true, and `targetGone` is a state the client hides the button for.
  const gone: Receipt = { botName: 'Alice', targetName: 'Bob', state: 'targetGone' }
  assert.deepEqual(turnEndNoticeOf(turn(handoff()), failed, gone, true), { kind: 'turn-failed', turnOpId: 'turn:x', receipt: gone })
  const declined: Receipt = { botName: 'Alice', targetName: 'Bob', state: 'declined' }
  assert.deepEqual(turnEndNoticeOf(turn(handoff()), { state: 'cancelled', error: 'cancelled by user' }, declined, true), { kind: 'turn-cancelled', turnOpId: 'turn:x', receipt: declined })
})

test('the host answers retryRefused with the judgement that refuses the retry, and withholds the prose\'s 「重试」 hint together with the notice (S3)', () => {
  const rooms = readFileSync(new URL('../../host/rooms/index.ts', import.meta.url), 'utf8')
  assert.ok(rooms.includes('const retryRefused = deps.bots.get(turn.botId) === undefined || svc.turns.retryRefused(turn.operationId)'))
  assert.ok(rooms.includes('turnEndNoticeOf(turn, end, receipt, retryRefused)'))
  assert.ok(rooms.includes("const retryHint = retryRefused ? '' : '，可点「重试」'"))
  const turns = readFileSync(new URL('../../host/turns/index.ts', import.meta.url), 'utf8')
  assert.ok(turns.includes('return record !== undefined && underClearPoint(record.roomId, record.trigger)'), 'the same clear-point judgement as refuseRetryBeforeClear')
})

test('receiptSinceThenOf (S2): a target not retried since the settlement is undefined — failed / cancelled at the same attempts; a moved attempt count or a live / done state is a retry, read by its state', () => {
  const trigger = receipt(1, 1_700)
  assert.equal(receiptSinceThenOf(trigger, undefined), undefined, 'F21: no record, no note')
  assert.equal(receiptSinceThenOf(trigger, { attempts: 1, state: 'failed' }), undefined)
  assert.equal(receiptSinceThenOf(trigger, { attempts: 1, state: 'cancelled' }), undefined, 'the cancelled-in-queue retry is this receipt\'s own fact (o\'\')')
  assert.equal(receiptSinceThenOf(trigger, { attempts: 1, state: 'unknown' }), undefined)
  assert.equal(receiptSinceThenOf(trigger, { attempts: 1, state: 'done' }), 'done', 'done at the same attempts cannot happen, but reads as the completed retry')
  assert.equal(receiptSinceThenOf(trigger, { attempts: 1, state: 'reserved' }), 'running')
  assert.equal(receiptSinceThenOf(trigger, { attempts: 1, state: 'delivered' }), 'running')
  assert.equal(receiptSinceThenOf(trigger, { attempts: 2, state: 'failed' }), 'failed', 'F14: retried and failed again')
  assert.equal(receiptSinceThenOf(trigger, { attempts: 2, state: 'done' }), 'done')
  assert.equal(receiptSinceThenOf(trigger, { attempts: 2, state: 'cancelled' }), 'failed', 'a retry that was cancelled did not finish either')
})
