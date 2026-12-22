/**
 * Design 009 S1 (link 2, protocol / domain only): the worker receipt id is one per dispatch (DW6), the receipt
 * body is bounded and discourages re-dispatching into the same failure (DW9 / DW10), and `workerReceiptPost`
 * is the one place the human line and its notice are made (DW5). The host-side wiring is S4.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { HANDOFF_REPLY_TOOL, buildTurnBody, operationIdFor, receiptDetailOf, workerReceiptPost } from '../../shared/domain/index.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { Receipt } from '../../shared/domain/index.ts'

const system = (): Parameters<typeof buildTurnBody>[0]['original'] => ({ id: 'sys', roomId: 'r1', seq: 0, author: { kind: 'system' }, text: '', createdAt: 0, turns: [] })
const body = (workerFailed: NonNullable<Parameters<typeof buildTurnBody>[0]['workerFailed']>) =>
  buildTurnBody({ roomName: 'Release', botName: 'Ada', original: system(), catchUp: '[]', members: ['Bob'], workerFailed })
const instruction = (text: string): string => text.slice(text.indexOf('</quoted_room_history>\n\n') + '</quoted_room_history>\n\n'.length)
const FAILED = { dispatchId: 'disp_1', task: 'Fix the login', outcome: 'failed', reason: 'worker run exceeded 2 ms', lastSteps: [] } as const

test('the worker receipt id is turn:dispatch:<dispatchId> and collides with no hand-off, wake or post turn of a similarly named id', () => {
  const trigger = { kind: 'worker_failed', roomId: 'r1', dispatchId: 'disp_1', outcome: 'failed' } as const
  assert.equal(operationIdFor({ ...trigger, outcome: 'unknown' }), 'turn:dispatch:disp_1', 'one dispatch, one receipt: the outcome is not part of the id')
  assert.notEqual('turn:dispatch:disp_1', operationIdFor({ kind: 'handoff', roomId: 'r1', mailId: 'disp_1', fromPostId: 'p1' }))
  assert.notEqual('turn:dispatch:disp_1', operationIdFor({ kind: 'wake', roomId: 'r1', eventId: 'disp_1' }, 'b1'))
  assert.notEqual('turn:dispatch:disp_1', operationIdFor({ kind: 'post', roomId: 'r1', postId: 'p_1' }, 'b1'))
  assert.notEqual('turn:dispatch:disp_1', 'turn:mail:disp_1:failed:1:1')
})

test('the receipt body names the dispatch, the task, the outcome word and the reason, and says nothing about handoff_reply', () => {
  const text = body(FAILED)
  assert.ok(text.startsWith('You are responding in the shared group "Release" as "Ada".'))
  assert.ok(text.includes('@Bob'), 'the roster stays: B may still @ in its reply')
  assert.equal(instruction(text).startsWith('Your worker (dispatch "disp_1") failed — worker run exceeded 2 ms.\n\nTask: "Fix the login"\n'), true)
  assert.equal(text.includes(HANDOFF_REPLY_TOOL), false)
  assert.ok(instruction(body({ ...FAILED, outcome: 'cancelled', reason: 'cancelled by the human' })).includes('(dispatch "disp_1") was cancelled — cancelled by the human.'))
  const unknown = instruction(body({ ...FAILED, outcome: 'unknown', reason: 'worker ended without worker_done' }))
  assert.ok(unknown.includes('ended with its result unknown — do not assume it succeeded, its branch may hold half-finished work — worker ended without worker_done.'), 'WF3')
})

test('branch, worktree and item id are given only when present', () => {
  const bare = instruction(body(FAILED))
  assert.equal(bare.includes('Where:'), false)
  assert.equal(bare.includes('Item id:'), false)
  const full = instruction(body({ ...FAILED, branch: 'bot-rooms/disp_1', worktreePath: '/w/disp_1', itemId: 'i_9' }))
  assert.ok(full.includes('Where: branch bot-rooms/disp_1, worktree /w/disp_1\n'))
  assert.ok(full.includes('Item id: "i_9"\n'))
  assert.equal(instruction(body({ ...FAILED, branch: 'bot-rooms/disp_1' })).includes('Where: branch bot-rooms/disp_1\n'), true, 'no worktree → no trailing comma')
})

test('at most the last 5 steps, each cut to 200 code units; the placeholder when there are none', () => {
  assert.equal(LIMITS.workerReceiptStepsMax, 5)
  assert.equal(LIMITS.workerReceiptStepMax, 200)
  const steps = Array.from({ length: 8 }, (_, index) => `step ${String(index)} ${'y'.repeat(250)}`)
  const text = instruction(body({ ...FAILED, lastSteps: steps }))
  assert.ok(text.includes('(No worker steps were recorded.)') === false)
  assert.ok(text.includes('Last steps on its worker card:\n- step 3 yyy'), 'the last five of eight, under the worker label')
  assert.ok(text.includes(`- step 7 ${'y'.repeat(200 - 'step 7 '.length)}\n\n`), 'the 200-unit budget includes the step text itself')
  assert.equal(text.includes('step 2 '), false)
  assert.equal(text.includes('y'.repeat(201)), false)
  assert.ok(instruction(body(FAILED)).includes('(No worker steps were recorded.)'))
})

test('the task is cut to itemTitleMax and the reason to handoffReceiptReasonMax inside the body', () => {
  assert.equal(LIMITS.itemTitleMax, 200)
  assert.equal(LIMITS.handoffReceiptReasonMax, 300)
  const text = instruction(body({ ...FAILED, task: 't'.repeat(500), reason: 'r'.repeat(500) }))
  assert.ok(text.includes(`Task: "${'t'.repeat(200)}"`))
  assert.ok(text.includes(`— ${'r'.repeat(300)}.`))
  assert.equal(text.includes('t'.repeat(201)), false)
  assert.equal(text.includes('r'.repeat(301)), false)
})

test('the body asks not to re-dispatch unless the condition changes, and never to @ others for the worker', () => {
  const text = instruction(body(FAILED))
  assert.ok(text.endsWith('Do not dispatch this task again unless you can change what made it fail; if a second worker fails at it too, do it yourself or report it to the human in your reply. Do not @ other members for this worker.'))
})

test('workerReceiptPost: one zh line per outcome, cut to the same bounds, with the notice carrying dispatchId and the receipt', () => {
  const receipt: Receipt = { botName: 'Ada', state: 'notified' }
  const failed = workerReceiptPost('failed', 'Fix the login', 'worker crashed: oom', receipt, 'disp_1')
  assert.equal(failed.text, '派工「Fix the login」失败：worker crashed: oom')
  assert.deepEqual(failed.notice, { kind: 'worker-failed', dispatchId: 'disp_1', receipt })
  assert.equal(workerReceiptPost('cancelled', 'T', 'cancelled by the human', receipt, 'disp_1').text, '派工「T」已取消：cancelled by the human')
  assert.equal(workerReceiptPost('unknown', 'T', 'host restarted', receipt, 'disp_1').text, '派工「T」状态未知（无回报）：host restarted')
  const cut = workerReceiptPost('failed', 't'.repeat(500), 'r'.repeat(500), { botName: '', state: 'failed', detail: 'GlobalTurnQueueFull' }, 'disp_1')
  assert.equal(cut.text, `派工「${'t'.repeat(200)}」失败：${'r'.repeat(300)}`)
  assert.deepEqual(cut.notice.receipt, { botName: '', state: 'failed', detail: 'GlobalTurnQueueFull' }, 'the receipt passes through untouched; the client renders the result line from it')
  assert.equal(cut.text.includes('GlobalTurnQueueFull'), false, 'the result line is rendered from the notice, never parsed from the text (C-9)')
})

test('receiptDetailOf: the one line a failed receipt names its error by — whitespace collapsed, trimmed, cut to handoffReceiptReasonMax', () => {
  assert.equal(receiptDetailOf('GlobalTurnQueueFull'), 'GlobalTurnQueueFull')
  assert.equal(receiptDetailOf('TypeError: disk gone'), 'TypeError: disk gone')
  // A zod / driver message: many lines and indentation, persisted in the post's notice and rendered inline.
  const multi = [
    'ZodError: [',
    '  {',
    '    "code": "invalid_type",',
    '    "expected": "string",',
    '    "path": ["a", 1]',
    '  }',
    ']',
  ].join('\n')
  const detail = receiptDetailOf(multi)
  assert.equal(detail, 'ZodError: [ { "code": "invalid_type", "expected": "string", "path": ["a", 1] } ]')
  assert.equal(receiptDetailOf(`  ${'x'.repeat(400)}\n\t `), 'x'.repeat(300))
  assert.equal(receiptDetailOf('   '), '')
})
