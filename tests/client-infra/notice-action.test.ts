/**
 * Design 009 S5 (K6 / K10 / DW11): the pure half of a system post's notice — which command its button sends
 * (`client/stream/noticeAction.ts`) and the result line its receipt renders (`client/stream/receiptLine.ts`).
 * Node loads no `.tsx` here; the component is pinned by its source lines (it must run exactly what the pure
 * modules decide).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DICTIONARY } from '../../client/locale.ts'
import { noticeActionOf, noticeLabelKeyOf, noticeRetryableOf } from '../../client/stream/noticeAction.ts'
import { noticeReceiptOf, receiptLineOf } from '../../client/stream/receiptLine.ts'
import type { PostDto, ReceiptDto, SystemNoticeDto } from '../../shared/protocol/dto.ts'

const streamSource = readFileSync(new URL('../../client/stream/Stream.tsx', import.meta.url), 'utf8')

test('turn-failed → the same turn.retry the Message retry button sends, with its label and toast; the component sends exactly this', () => {
  const notice: SystemNoticeDto = { kind: 'turn-failed', turnOpId: 'turn:mail:m1', receipt: { botName: 'Alice', targetName: 'Bob', state: 'notified' } }
  assert.deepEqual(noticeActionOf(notice, true), { command: { type: 'turn.retry', operationId: 'turn:mail:m1' }, labelKey: 'stream.retry', doneKey: 'toast.retrySent' })
  assert.equal(noticeLabelKeyOf(notice), 'stream.retry')
  // A failure that owed no receipt (a wake or receipt turn's own failure) keeps the button and has no line; one whose retry the host
  // will refuse never reaches the client as a notice at all (rooms' `retryRefused`, design 009 K6).
  assert.deepEqual(noticeActionOf({ kind: 'turn-failed', turnOpId: 'turn:wake:e1:b1' }, true), { command: { type: 'turn.retry', operationId: 'turn:wake:e1:b1' }, labelKey: 'stream.retry', doneKey: 'toast.retrySent' })
  assert.equal(noticeReceiptOf({ kind: 'turn-failed', turnOpId: 'turn:wake:e1:b1' }), undefined)
  // The existing retry button under a bot post: the same command and toast, so both buttons do the same thing.
  assert.ok(streamSource.includes("{ type: 'turn.retry', operationId: failedTurn.operationId }, t, t('toast.retrySent'))"), 'Message retry unchanged')
  // SystemPost holds no command literal of its own: every button runs `noticeActionOf`'s decision.
  const systemPost = streamSource.slice(streamSource.indexOf('function SystemPost('))
  assert.ok(!systemPost.includes("type: 'handoff.retry'") && !systemPost.includes("type: 'item.resend'") && !systemPost.includes("type: 'turn.retry'"))
  assert.ok(systemPost.includes('const action = noticeActionOf(notice, props.retryable)'))
  assert.ok(systemPost.includes('runCommand(props.store, props.notify, action.command, props.t, props.t(action.doneKey))'))
})

test('the clear-point gate (design 004 F13): !retryable removes turn.retry and handoff.retry, keeps item.resend', () => {
  const failed: SystemNoticeDto = { kind: 'turn-failed', turnOpId: 't1' }
  const handoff: SystemNoticeDto = { kind: 'handoff-incomplete', turnOpId: 't1' }
  const mail: SystemNoticeDto = { kind: 'mail-failed', itemId: 'i1', eventId: 'evt_1' }
  assert.equal(noticeActionOf(failed, false), undefined)
  assert.equal(noticeActionOf(handoff, false), undefined)
  assert.deepEqual(noticeActionOf(mail, false), { command: { type: 'item.resend', itemId: 'i1', eventId: 'evt_1' }, labelKey: 'stream.resend', doneKey: 'toast.resendSent' })
  // The gate is the only input that changes with `retryable`: the commands themselves do not.
  assert.deepEqual(noticeActionOf(mail, true), noticeActionOf(mail, false))
})

test('#2: a notice gates on the trigger post seq the host sends, not on the notice post\'s own seq; a later clear hides it without a refetch', () => {
  const post = (seq: number, notice: SystemNoticeDto): Pick<PostDto, 'seq' | 'notice'> => ({ seq, notice })
  const handoff: SystemNoticeDto = { kind: 'handoff-incomplete', turnOpId: 'turn_1', triggerSeq: 3 }
  // The notice lands above the clear point (10 > 5) but its turn was triggered below it (3 <= 5): the host refuses handoff.retry.
  assert.equal(noticeRetryableOf(post(10, handoff), 5), false)
  assert.equal(noticeActionOf(handoff, noticeRetryableOf(post(10, handoff), 5)), undefined, 'no 重试交接 button')
  // Triggered above the point: the gate passes and the button is byte-identical to before.
  const after: SystemNoticeDto = { kind: 'handoff-incomplete', turnOpId: 'turn_1', triggerSeq: 7 }
  assert.equal(noticeRetryableOf(post(10, after), 5), true)
  assert.deepEqual(noticeActionOf(after, noticeRetryableOf(post(10, after), 5)), {
    command: { type: 'handoff.retry', turnOpId: 'turn_1' }, labelKey: 'stream.retryHandoff', doneKey: 'toast.handoffRetrySent',
  })
  // A second clear moves the line forward: the same cached notice (fetched when the anchor was above the old line) hides its button.
  assert.equal(noticeRetryableOf(post(10, after), 9), false)
  // turn-failed uses the same anchor (its turn's trigger post) and keeps the same command when allowed.
  const failed: SystemNoticeDto = { kind: 'turn-failed', turnOpId: 'turn_1', triggerSeq: 2 }
  assert.equal(noticeActionOf(failed, noticeRetryableOf(post(11, failed), 5)), undefined, 'no 重试 button')
  const failedAfter: SystemNoticeDto = { kind: 'turn-failed', turnOpId: 'turn_1', triggerSeq: 8 }
  assert.deepEqual(noticeActionOf(failedAfter, noticeRetryableOf(post(11, failedAfter), 5)), {
    command: { type: 'turn.retry', operationId: 'turn_1' }, labelKey: 'stream.retry', doneKey: 'toast.retrySent',
  })
  // No anchor (a wake, a card-less dispatch, an older host): the notice's own seq is the fallback, the gate before #2.
  const wake: SystemNoticeDto = { kind: 'turn-failed', turnOpId: 'turn:wake:e1' }
  assert.equal(noticeRetryableOf(post(10, wake), 5), true)
  assert.equal(noticeRetryableOf(post(4, wake), 5), false)
  // No clear point: nothing is gated. 「重发」 is not a turn retry: it ignores the gate as before.
  assert.equal(noticeRetryableOf(post(1, handoff), undefined), true)
  const mail: SystemNoticeDto = { kind: 'mail-failed', itemId: 'i1', eventId: 'evt_1' }
  assert.equal(noticeRetryableOf(post(4, mail), 5), false)
  assert.deepEqual(noticeActionOf(mail, noticeRetryableOf(post(4, mail), 5)), {
    command: { type: 'item.resend', itemId: 'i1', eventId: 'evt_1' }, labelKey: 'stream.resend', doneKey: 'toast.resendSent',
  })
  // The component gates a system post through this pure function; SystemPost still runs only what noticeActionOf decides.
  assert.ok(streamSource.includes('retryable={noticeRetryableOf(post, props.clearSeq)}'))
})

test('targetGone → no button (turn.retry must be refused with BotNotFound); turn-cancelled / worker-failed / no notice → none', () => {
  const gone: SystemNoticeDto = { kind: 'turn-failed', turnOpId: 't1', receipt: { botName: 'Alice', targetName: 'Bob', state: 'targetGone' } }
  assert.equal(noticeActionOf(gone, true), undefined, 'retryable or not')
  assert.equal(noticeActionOf(gone, false), undefined)
  assert.equal(noticeLabelKeyOf(gone), 'stream.retry', 'the label mapping is about the kind; the button is about the action')
  const cancelled: SystemNoticeDto = { kind: 'turn-cancelled', turnOpId: 't1', receipt: { botName: 'Alice', state: 'notified' } }
  assert.equal(noticeActionOf(cancelled, true), undefined)
  assert.equal(noticeLabelKeyOf(cancelled), undefined)
  const worker: SystemNoticeDto = { kind: 'worker-failed', dispatchId: 'disp_1', receipt: { botName: 'Ada', state: 'notified' } }
  assert.equal(noticeActionOf(worker, true), undefined, 're-dispatching is the bot\'s call (DW11)')
  assert.equal(noticeLabelKeyOf(worker), undefined)
  assert.equal(noticeActionOf(undefined, true), undefined)
  assert.equal(noticeLabelKeyOf(undefined), undefined)
  // The other receipt states keep the button: only a deleted target makes the retry impossible.
  for (const state of ['notified', 'absent', 'declined', 'failed'] as const) {
    assert.notEqual(noticeActionOf({ kind: 'turn-failed', turnOpId: 't1', receipt: { botName: 'Alice', state } }, true), undefined, state)
  }
})

test('handoff-incomplete and mail-failed are byte-identical to the buttons before design 009', () => {
  assert.deepEqual(noticeActionOf({ kind: 'handoff-incomplete', turnOpId: 'turn:p1:b1' }, true), {
    command: { type: 'handoff.retry', turnOpId: 'turn:p1:b1' }, labelKey: 'stream.retryHandoff', doneKey: 'toast.handoffRetrySent',
  })
  assert.deepEqual(noticeActionOf({ kind: 'mail-failed', itemId: 'i1', eventId: 'evt_1' }, true), {
    command: { type: 'item.resend', itemId: 'i1', eventId: 'evt_1' }, labelKey: 'stream.resend', doneKey: 'toast.resendSent',
  })
  assert.equal(noticeLabelKeyOf({ kind: 'handoff-incomplete', turnOpId: 't' }), 'stream.retryHandoff')
  assert.equal(noticeLabelKeyOf({ kind: 'mail-failed', itemId: 'i', eventId: 'e' }), 'stream.resend')
  // Every label and toast the actions name is a dictionary key in both languages.
  for (const notice of [
    { kind: 'handoff-incomplete', turnOpId: 't' }, { kind: 'mail-failed', itemId: 'i', eventId: 'e' }, { kind: 'turn-failed', turnOpId: 't' },
  ] as const) {
    const action = noticeActionOf(notice, true)
    assert.ok(action !== undefined)
    for (const key of [action.labelKey, action.doneKey]) {
      assert.ok(key in DICTIONARY.zh, `${key} zh`)
      assert.ok(key in DICTIONARY.en, `${key} en`)
    }
  }
})

test('the result line carries the attribute the amber rule keys: a dispatcher who was not told (failed / absent) is a warning on the system post too', () => {
  const css = readFileSync(new URL('../../client/styles.css', import.meta.url), 'utf8')
  assert.ok(css.includes(".br-sys__receipt[data-state='failed'], .br-sys__receipt[data-state='absent']"), 'the selector is keyed on data-state')
  assert.ok(streamSource.includes('className="br-sys__receipt" data-state={receipt.state}'), 'the span sets data-state (data-bot-rooms-receipt alone never matched the rule)')
})

test('receiptLineOf: the five states → their sentence and params; the receipt a notice carries', () => {
  const base: Pick<ReceiptDto, 'botName' | 'targetName'> = { botName: 'Alice', targetName: 'Bob' }
  assert.deepEqual(receiptLineOf({ ...base, state: 'notified' }), { key: 'stream.receipt.notified', params: { name: 'Alice' } })
  assert.deepEqual(receiptLineOf({ ...base, state: 'absent' }), { key: 'stream.receipt.absent', params: { name: 'Alice' } })
  assert.deepEqual(receiptLineOf({ ...base, state: 'declined' }), { key: 'stream.receipt.declined', params: { name: 'Alice', target: 'Bob' } })
  assert.deepEqual(receiptLineOf({ ...base, state: 'failed', detail: 'GlobalTurnQueueFull' }), { key: 'stream.receipt.failed', params: { name: 'Alice', detail: 'GlobalTurnQueueFull' } })
  assert.deepEqual(receiptLineOf({ ...base, state: 'targetGone' }), { key: 'stream.receipt.targetGone', params: { name: 'Alice', target: 'Bob' } })
  // A worker receipt carries no target name (DW11): only the worker link's three states reach it, none names a target.
  const worker: ReceiptDto = { botName: 'Ada', state: 'failed', detail: 'NotMember' }
  assert.deepEqual(receiptLineOf(worker), { key: 'stream.receipt.failed', params: { name: 'Ada', detail: 'NotMember' } })
  // Optional fields absent → empty strings, never `undefined` in the params (the template would keep its placeholder).
  assert.deepEqual(receiptLineOf({ botName: 'Ada', state: 'failed' }), { key: 'stream.receipt.failed', params: { name: 'Ada', detail: '' } })
  assert.deepEqual(receiptLineOf({ botName: 'Alice', state: 'targetGone' }), { key: 'stream.receipt.targetGone', params: { name: 'Alice', target: '' } })
  // Every key is a dictionary key in both languages, and each placeholder has its param.
  for (const state of ['notified', 'absent', 'declined', 'failed', 'targetGone'] as const) {
    const line = receiptLineOf({ ...base, state, detail: 'd' })
    for (const language of ['zh', 'en'] as const) {
      const template: string = DICTIONARY[language][line.key]
      for (const [, placeholder] of template.matchAll(/\{(\w+)\}/gu)) assert.ok(placeholder! in line.params, `${line.key} ${language}: {${placeholder}} has no param`)
    }
  }
})

test('F18: an empty botName (the hand-off mail is gone) omits the name and the 「可直接 @A 告知」 tail', () => {
  const line = receiptLineOf({ botName: '', state: 'failed', detail: 'hand-off mail not found' })
  assert.deepEqual(line, { key: 'stream.receipt.failedUnnamed', params: { detail: 'hand-off mail not found' } })
  for (const language of ['zh', 'en'] as const) {
    const template: string = DICTIONARY[language][line.key]
    assert.deepEqual([...template.matchAll(/\{(\w+)\}/gu)].map((match) => match[1]), ['detail'])
    assert.ok(!template.includes('@'), 'no @ tail without a name')
  }
  assert.notEqual(DICTIONARY.zh[line.key], DICTIONARY.zh['stream.receipt.failed'])
})

test('noticeReceiptOf: only the three receipt kinds carry one; turn-failed without a receipt has none', () => {
  const receipt: ReceiptDto = { botName: 'Ada', state: 'notified' }
  assert.equal(noticeReceiptOf(undefined), undefined)
  assert.equal(noticeReceiptOf({ kind: 'handoff-incomplete', turnOpId: 't' }), undefined)
  assert.equal(noticeReceiptOf({ kind: 'mail-failed', itemId: 'i', eventId: 'e' }), undefined)
  assert.equal(noticeReceiptOf({ kind: 'turn-failed', turnOpId: 't' }), undefined)
  assert.equal(noticeReceiptOf({ kind: 'turn-failed', turnOpId: 't', receipt }), receipt)
  assert.equal(noticeReceiptOf({ kind: 'turn-cancelled', turnOpId: 't', receipt }), receipt)
  assert.equal(noticeReceiptOf({ kind: 'worker-failed', dispatchId: 'd', receipt }), receipt)
})
