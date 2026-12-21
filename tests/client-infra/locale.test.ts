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
