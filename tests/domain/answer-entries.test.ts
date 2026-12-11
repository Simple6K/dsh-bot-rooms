/**
 * What the question card submits (`item.answer.answers`, C): one entry per question in question
 * order — single choice → the label, multi choice → the labels in option order, several questions
 * name the question (Orca botItemQuickReplyText); an unanswered question is refused up front.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { answerEntries, quickReplyText } from '../../shared/domain/index.ts'
import type { ItemQuestion } from '../../shared/domain/index.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'

const single: ItemQuestion = { prompt: 'Which branch?', options: ['main', 'dev'], multi: undefined, recommended: 1 }
const multi: ItemQuestion = { prompt: 'Which ones?', options: ['a', 'b', 'c'], multi: true, recommended: undefined }
const free: ItemQuestion = { prompt: 'Where?', options: ['here'], multi: undefined, recommended: undefined }

test('one entry per question in order: single → its label, multi → its labels in option order, several questions name the question', () => {
  assert.deepEqual(answerEntries([single], [['dev']]), { ok: true, entries: ['dev'] })
  assert.deepEqual(answerEntries([multi], [['c', 'a']]), { ok: true, entries: ['a、c'] })
  const several = answerEntries([single, multi, free], [['dev'], ['c', 'a'], ['here']])
  assert.deepEqual(several, { ok: true, entries: ['Which branch? → dev', 'Which ones? → a、c', 'Where? → here'] })
  // A single-choice entry is exactly what a quick reply of that question would post.
  assert.equal(several.ok && several.entries[0], quickReplyText([single, multi, free], 0, 'dev'))
  // The wire bound is the question bound: one answer never needs more entries than questions.
  const max = answerEntries(Array.from({ length: LIMITS.askQuestionsMax }, (_, index) => ({ ...free, prompt: `Q${String(index)}?` })), Array.from({ length: LIMITS.askQuestionsMax }, () => ['here']))
  assert.equal(max.ok && max.entries.length, LIMITS.askQuestionsMax)
})

test('a question without a choice, or a label that is not one of its own options, is refused before anything is sent', () => {
  assert.deepEqual(answerEntries([single], [undefined]), { ok: false, code: 'MissingChoice', questionIndex: 0 })
  assert.deepEqual(answerEntries([single, free], [['dev'], []]), { ok: false, code: 'MissingChoice', questionIndex: 1 })
  assert.deepEqual(answerEntries([multi], [['nope']]), { ok: false, code: 'UnknownOption', questionIndex: 0 })
  // Another question's label does not count for this one (the old flat list let it).
  assert.deepEqual(answerEntries([single, free], [['here'], ['here']]), { ok: false, code: 'UnknownOption', questionIndex: 0 })
})
