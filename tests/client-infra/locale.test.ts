/**
 * client/locale: zh and en carry exactly the same keys, every sentence is non-empty and the
 * placeholders ({name}, …) of a key match across the two languages — a missing `{rooms}` would
 * render a toast that never names the rooms.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { DICTIONARY } from '../../client/locale.ts'

const zh = DICTIONARY.zh
const en = DICTIONARY.en

const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/gu)].map((match) => match[1] ?? '').sort()

test('zh and en list exactly the same keys, none empty, with the same placeholders', () => {
  const zhKeys = Object.keys(zh).sort()
  assert.deepEqual(Object.keys(en).sort(), zhKeys)
  for (const key of zhKeys) {
    const zhText: string = zh[key as keyof typeof zh]
    const enText: string = en[key as keyof typeof en]
    assert.notEqual(zhText.trim(), '', `${key} zh`)
    assert.notEqual(enText.trim(), '', `${key} en`)
    assert.deepEqual(placeholders(enText), placeholders(zhText), `${key}: placeholders differ`)
  }
})

test('the delete copy of design 002 is complete in both languages and names what it deletes', () => {
  for (const key of ['shell.deleteRoom', 'confirm.deleteRoomTitle', 'confirm.deleteRoomBody', 'confirm.deleteBotTitle', 'confirm.deleteBotBody', 'confirm.delete', 'editor.deleteBot', 'toast.roomRemoved', 'toast.botRemoved', 'error.BotInRoom'] as const) {
    assert.ok(key in zh, `${key} zh`)
    assert.ok(key in en, `${key} en`)
  }
  assert.deepEqual(placeholders(zh['confirm.deleteRoomTitle']), ['name'])
  assert.deepEqual(placeholders(zh['error.BotInRoom']), ['rooms'], 'the BotInRoom toast carries the room names')
  // The consequence sentence says the two things a person must know: a room is gone for good, a bot's home stays.
  assert.match(zh['confirm.deleteRoomBody'], /无法恢复/u)
  assert.match(en['confirm.deleteRoomBody'], /cannot be undone/u)
  assert.match(zh['confirm.deleteBotBody'], /家目录/u)
  assert.match(en['confirm.deleteBotBody'], /home directory/u)
  assert.notEqual(zh['confirm.delete'], zh['form.cancel'])
  assert.notEqual(en['confirm.delete'], en['form.cancel'])
})

test('the clear-history copy of design 004 is complete in both languages and says fold / forget / no undo', () => {
  for (const key of [
    'settings.history', 'settings.clearHistory', 'members.clearHistoryHint', 'confirm.clearHistoryTitle', 'confirm.clearHistoryBody', 'confirm.clear', 'toast.historyCleared',
    'stream.fold', 'stream.foldPending', 'stream.foldMore', 'stream.cleared', 'stream.clearedAt',
  ] as const) {
    assert.ok(key in zh, `${key} zh`)
    assert.ok(key in en, `${key} en`)
  }
  assert.deepEqual(placeholders(zh['confirm.clearHistoryTitle']), ['name'])
  assert.deepEqual(placeholders(zh['toast.historyCleared']), ['name'])
  assert.deepEqual(placeholders(zh['stream.fold']), ['count'], 'N is clearPoint.seq')
  assert.deepEqual(placeholders(zh['stream.foldPending']), ['count', 'pending'])
  assert.deepEqual(placeholders(zh['stream.clearedAt']), ['time'])
  assert.deepEqual(placeholders(zh['stream.foldMore']), [], 'the "still needs loading" note is appended to either fold sentence')
  assert.deepEqual(placeholders(zh['stream.cleared']), [], 'the divider before `/state` lands has no time yet')
  // The confirm body names the three things a person must know: nothing is deleted (folded), the bots forget, no undo.
  assert.match(zh['confirm.clearHistoryBody'], /不会被删除/u)
  assert.match(zh['confirm.clearHistoryBody'], /忘记/u)
  assert.match(zh['confirm.clearHistoryBody'], /不能撤销/u)
  assert.match(en['confirm.clearHistoryBody'], /are not deleted/u)
  assert.match(en['confirm.clearHistoryBody'], /forget/u)
  assert.match(en['confirm.clearHistoryBody'], /cannot be undone/u)
  assert.notEqual(zh['confirm.clear'], zh['confirm.delete'], 'a clear is not a delete')
  assert.notEqual(en['confirm.clear'], en['confirm.delete'])
  assert.notEqual(zh['confirm.clear'], zh['form.cancel'])
  assert.notEqual(en['confirm.clear'], en['form.cancel'])
})

test('the turn activity copy of design 008 is complete in both languages with the design\'s wording and placeholders', () => {
  const keys = [
    'activity.working', 'activity.step', 'activity.seconds', 'activity.minutesSeconds', 'activity.hoursMinutes', 'activity.done', 'activity.doneIn', 'activity.toolCalls',
    'activity.failed', 'activity.stopped', 'activity.stepsOmitted', 'activity.stepsLabel', 'activity.expand', 'activity.collapse',
    'activity.state.running', 'activity.state.done', 'activity.state.failed',
  ] as const
  for (const key of keys) {
    assert.ok(key in zh, `${key} zh`)
    assert.ok(key in en, `${key} en`)
  }
  // The running header 「● {name} 正在工作 · 第 {count} 步 · {duration}」 and the three duration shapes.
  assert.deepEqual(placeholders(zh['activity.working']), ['name'])
  assert.deepEqual(placeholders(zh['activity.step']), ['count'])
  assert.deepEqual(placeholders(zh['activity.seconds']), ['n'])
  assert.deepEqual(placeholders(zh['activity.minutesSeconds']), ['n', 's'])
  assert.deepEqual(placeholders(zh['activity.hoursMinutes']), ['m', 'n'])
  // The summary lines: 「已完成，用时 {duration}」, 「{count} 次工具调用」, 「处理失败 · {count} 步」, 「已停止 · {count} 步」.
  assert.deepEqual(placeholders(zh['activity.doneIn']), ['duration'])
  assert.deepEqual(placeholders(zh['activity.toolCalls']), ['count'])
  assert.match(zh['activity.failed'], /^处理失败 · \{count\} 步$/u)
  assert.match(zh['activity.stopped'], /^已停止 · \{count\} 步$/u)
  assert.deepEqual(placeholders(zh['activity.done']), [], 'no ranMs → the bare 「已完成」')
  assert.deepEqual(placeholders(zh['activity.stepsOmitted']), ['count'])
  // The accessibility strings: the list label, the toggle's two titles, the three step states.
  assert.deepEqual(placeholders(zh['activity.stepsLabel']), [])
  assert.deepEqual(placeholders(zh['activity.expand']), [])
  assert.deepEqual(placeholders(zh['activity.collapse']), [])
  assert.notEqual(zh['activity.expand'], zh['activity.collapse'])
  assert.notEqual(en['activity.expand'], en['activity.collapse'])
  for (const state of ['running', 'done', 'failed'] as const) {
    assert.deepEqual(placeholders(zh[`activity.state.${state}`]), [])
    assert.notEqual(en[`activity.state.${state}`].trim(), '')
  }
})

test('the receipt copy of design 009 is complete in both languages: five result lines for the dispatcher, plus the nameless F18 one', () => {
  // Five states → five sentences (K10: 「已通知 Alice」 / 「Alice 已不在房间，未通知」 / 「未能通知 Alice（…）；可直接 @Alice 告知」 /
  // 「Bob 此前已拒绝这次交接（…）」 / 「已通知 Alice；Bob 已被删除，不可重试」); the sixth is F18's line without a name.
  const keys = ['stream.receipt.notified', 'stream.receipt.absent', 'stream.receipt.declined', 'stream.receipt.failed', 'stream.receipt.failedUnnamed', 'stream.receipt.targetGone'] as const
  for (const key of keys) {
    assert.ok(key in zh, `${key} zh`)
    assert.ok(key in en, `${key} en`)
    assert.equal(new Set([zh[key], en[key]].map((text) => text.trim())).size, 2, `${key}: the two languages say it in their own words`)
  }
  assert.equal(zh['stream.receipt.notified'], '已通知 {name}')
  assert.equal(zh['stream.receipt.absent'], '{name} 已不在房间，未通知')
  assert.equal(zh['stream.receipt.declined'], '{target} 此前已拒绝这次交接（拒绝回执已交给 {name}）')
  assert.equal(zh['stream.receipt.failed'], '未能通知 {name}（{detail}）；可直接 @{name} 告知')
  assert.equal(zh['stream.receipt.failedUnnamed'], '未能通知派发者（{detail}）')
  assert.equal(zh['stream.receipt.targetGone'], '已通知 {name}；{target} 已被删除，不可重试')
  assert.deepEqual(placeholders(zh['stream.receipt.notified']), ['name'])
  assert.deepEqual(placeholders(zh['stream.receipt.absent']), ['name'])
  assert.deepEqual(placeholders(zh['stream.receipt.declined']), ['name', 'target'])
  assert.deepEqual(placeholders(zh['stream.receipt.failed']), ['detail', 'name', 'name'], 'the @ tail names the dispatcher a second time')
  assert.deepEqual(placeholders(zh['stream.receipt.failedUnnamed']), ['detail'], 'no name → no @ tail')
  assert.deepEqual(placeholders(zh['stream.receipt.targetGone']), ['name', 'target'])
  // The 「重试」 the turn-failed notice offers is the existing Message retry label (K6), not a new key.
  assert.equal(zh['stream.retry'], '重试')
  assert.equal(en['stream.retry'], 'Retry')
})

test('the follow-up copy of design 010 is complete in both languages: the round badge, the previous-round panel, the FollowUpLimit sentence — and the revise box is gone (R1)', () => {
  const keys = [
    'card.roundLabel', 'card.previousRound', 'card.previousRoundJump', 'card.previousRoundSuperseded', 'error.FollowUpLimit',
  ] as const
  for (const key of keys) {
    assert.ok(key in zh, `${key} zh`)
    assert.ok(key in en, `${key} en`)
    assert.notEqual(zh[key].trim(), en[key].trim(), `${key}: the two languages say it in their own words`)
  }
  // R1: no human entry — the card's revise box, its toast and their keys are removed (a person quotes the card and @-mentions the bot).
  for (const gone of ['card.reviseWorker', 'card.revisePlaceholder', 'card.reviseSubmit', 'card.reviseRunningHint', 'toast.followUpSent']) {
    assert.equal(gone in zh, false, `${gone} zh`)
    assert.equal(gone in en, false, `${gone} en`)
  }
  assert.deepEqual(placeholders(zh['card.roundLabel']), ['n'], 'the badge is 「第 {n} 轮 · 修订」')
  assert.deepEqual(placeholders(zh['error.FollowUpLimit']), [], 'the client does not know the configured cap (分歧十一): a sentence without a number')
  // The FollowUpLimit sentence stays as the toast for the code (it still reaches the client through an error); it names the way forward.
  assert.match(zh['error.FollowUpLimit'], /开一个新任务/u)
  assert.match(en['error.FollowUpLimit'], /start a new task/u)
  assert.match(zh['card.previousRoundSuperseded'], /接替/u)
  assert.match(en['card.previousRoundSuperseded'], /[Ss]uperseded/u)
  assert.notEqual(zh['card.previousRoundJump'], zh['stream.quoteJump'], 'a jump of its own, not the quote jump')
})

test('the fork copy of design 011 is complete in both languages: the 「分叉 n」 badge, the three queued sentences, the member row names the copy', () => {
  const keys = ['activity.fork', 'stream.queuedNoFork', 'stream.queuedLinesFull', 'stream.queuedTrunkBusy'] as const
  for (const key of keys) {
    assert.ok(key in zh, `${key} zh`)
    assert.ok(key in en, `${key} en`)
    assert.notEqual(zh[key].trim(), en[key].trim(), `${key}: the two languages say it in their own words`)
  }
  // The badge is one number; the three queued sentences each name the bot (the host never puts a line number on a waiting turn).
  assert.deepEqual(placeholders(zh['activity.fork']), ['n'])
  for (const key of ['stream.queuedNoFork', 'stream.queuedLinesFull', 'stream.queuedTrunkBusy'] as const) assert.deepEqual(placeholders(zh[key]), ['name'], key)
  assert.deepEqual(placeholders(zh['stream.thinking']), ['name'], 'the fallback sentence takes the same param')
  // The three sentences differ only by their bracketed reason; the neutral one (trunk-busy) names no backend and no cap.
  const stem = '{name} 的主线在忙 · 排队中'
  for (const key of ['stream.queuedNoFork', 'stream.queuedLinesFull', 'stream.queuedTrunkBusy'] as const) assert.ok(zh[key].startsWith(stem), `${key}: ${zh[key]}`)
  assert.match(zh['stream.queuedNoFork'], /（后端不支持分叉）$/u)
  assert.match(zh['stream.queuedLinesFull'], /（线数已满）$/u)
  assert.equal(zh['stream.queuedTrunkBusy'], stem)
  for (const key of ['stream.queuedNoFork', 'stream.queuedLinesFull', 'stream.queuedTrunkBusy'] as const) assert.ok(en[key].startsWith('{name}\'s main line is busy · queued'), `${key}: ${en[key]}`)
  assert.match(en['stream.queuedNoFork'], /\(the backend cannot fork\)$/u)
  assert.match(en['stream.queuedLinesFull'], /\(all lines taken\)$/u)
  assert.equal(en['stream.queuedTrunkBusy'], '{name}\'s main line is busy · queued')
  assert.equal(new Set([zh['stream.queuedNoFork'], zh['stream.queuedLinesFull'], zh['stream.queuedTrunkBusy'], zh['stream.thinking']]).size, 4, 'four distinct sentences')
  // The member row: a room directory means a worktree copy of it (design 011 F3), in both languages.
  assert.equal(zh['members.followRoom'], '在房间目录的副本里工作')
  assert.match(en['members.followRoom'], /[Cc]opy of the room directory/u)
})
