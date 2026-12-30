import assert from 'node:assert/strict'
import test from 'node:test'
import { clipBytes, firstNonEmptyLine, parseTaskSummary, soulFirstParagraph } from '../../shared/domain/index.ts'

test('title, SOUL and UTF-8 limits are independent and preserve characters', () => {
  assert.equal(firstNonEmptyLine(' \r\n hello \n world', 3), 'hel')
  assert.equal(firstNonEmptyLine(' \n ', 3), '')
  assert.equal(firstNonEmptyLine('x😀', 2), 'x')
  for (const line of ['\n', '\r\n']) assert.equal(soulFirstParagraph([' a','b',' ','c'].join(line), 10), 'a' + line + 'b')
  assert.equal(soulFirstParagraph('abc', 2), 'ab')
  assert.equal(clipBytes('a汉字', 6), 'a汉')
  assert.equal(clipBytes('a汉字', 7), 'a汉字')
})
test('one complete decision per audience member, in audience order', () => {
  const a = { botId: 'a', isTask: true, title: 'one', description: 'two' }
  const b = { botId: 'b', isTask: false }
  const parse = (raw: string) => parseTaskSummary(raw, ['a','b'], { itemTitleMax: 3, itemDescriptionMax: 3 })
  assert.deepEqual(parse('```json\n' + JSON.stringify([{ ...b, title: 0 }, a]) + '\n```'), { ok: true, perBot: [a, b] })
  for (const [reason, value] of Object.entries({
    notJson: undefined, notArray: {}, badEntry: [null], unknownBot: [{ ...b, botId: 'x' }], duplicateBot: [b,b],
    missingBot: [b], badTitle: [{ ...a, title: 'long' },b], badDescription: [{ ...a, description: null },b],
  })) assert.deepEqual(parse(JSON.stringify(value) ?? 'oops'), { ok: false, reason })
})
