/**
 * S2 · the protocol additions are backward compatible: an item question card (no `callId`, no
 * `descriptions` / `header`) parses byte for byte as before, on the wire and in storage; the new
 * `item.answer` shapes (a turn card by `postId`, a dismissal) sit beside the unchanged item
 * shape; the `prompt` CLI verb carries exactly what Claude Code sends its permission prompt tool.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { CLI_REQUEST_SCHEMAS, CliPromptReplySchema, PROMPT_ENV, parseCliRequest } from '../../shared/protocol/cli.ts'
import { CommandDtoSchema } from '../../shared/protocol/commands.ts'
import { CardDtoSchema, PostDtoSchema, QuestionCardDtoSchema } from '../../shared/protocol/dto.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { CardRecordSchema, PostRecordSchema, QuestionRecordSchema } from '../../host/storage/records.ts'
import { cardTransition } from '../../shared/domain/cards.ts'

const commandId = 'cmd-0123456789'

test('an item question card is unchanged on the wire and in storage; a turn card adds callId / descriptions / header', () => {
  const old = { type: 'question', state: 'open', title: 'Stuck', questions: [{ prompt: 'Which?', options: ['a', 'b'], multi: true, recommended: 1 }], answer: undefined }
  const { answer: _answer, ...oldCard } = old
  assert.deepEqual(QuestionCardDtoSchema.parse(oldCard), oldCard, 'no default is added to an old card')
  assert.deepEqual(QuestionRecordSchema.parse(oldCard.questions[0]), oldCard.questions[0])
  assert.deepEqual(CardRecordSchema.parse(oldCard), oldCard)
  assert.deepEqual(CardDtoSchema.parse({ ...oldCard, state: 'answered', answer: ['a'] }), { ...oldCard, state: 'answered', answer: ['a'] })
  assert.equal(PostDtoSchema.safeParse({ id: 'p1', roomId: 'r1', seq: 1, author: { kind: 'bot', botId: 'b1', name: 'Ada' }, kind: 'card', text: 't', createdAt: 1, card: oldCard, turnOpId: 'op1' }).success, true)
  const turn = { type: 'question', state: 'open', title: 'Color pick', callId: 'op1#toolu_1', questions: [{ prompt: 'Red or blue?', options: ['Red', 'Blue'], descriptions: ['warm', 'cool'], header: 'Color' }] }
  assert.deepEqual(QuestionCardDtoSchema.parse(turn), turn)
  assert.deepEqual(QuestionRecordSchema.parse(turn.questions[0]), turn.questions[0], 'the new optional fields persist unchanged')
  assert.deepEqual(PostRecordSchema.parse({ id: 'p1', roomId: 'r1', seq: 1, author: { kind: 'system' }, kind: 'card', text: '', createdAt: 1, card: turn }), { id: 'p1', roomId: 'r1', seq: 1, author: { kind: 'system' }, kind: 'card', text: '', createdAt: 1, card: turn })
  assert.equal(QuestionCardDtoSchema.safeParse({ ...turn, callId: '' }).success, false, 'a callId, when present, is non-empty')
  // The state machine is the same for both kinds: open → answered / cancelled, then frozen.
  assert.equal(cardTransition(turn as never, { state: 'cancelled' }).ok, true)
  assert.equal(cardTransition(turn as never, { state: 'answered', answer: ['Red'] }).ok, true)
  assert.equal(cardTransition({ ...turn, state: 'cancelled' } as never, { state: 'answered' }).ok, false)
  assert.equal(cardTransition(turn as never, { callId: 'x' } as never).ok, false, 'callId is fixed when the card is written')
})

test('item.answer: the item shape is unchanged; a turn card answers by postId with raw choices or is dismissed; mixed shapes are refused', () => {
  assert.deepEqual(CommandDtoSchema.parse({ commandId, type: 'item.answer', itemId: 'i1', answers: ['dev'] }), { commandId, type: 'item.answer', itemId: 'i1', answers: ['dev'] })
  assert.deepEqual(
    CommandDtoSchema.parse({ commandId, type: 'item.answer', postId: 'p1', answers: ['Red', 'Which? → A、B'], choices: [['Red'], ['A', 'B']] }),
    { commandId, type: 'item.answer', postId: 'p1', answers: ['Red', 'Which? → A、B'], choices: [['Red'], ['A', 'B']] },
  )
  assert.deepEqual(CommandDtoSchema.parse({ commandId, type: 'item.answer', postId: 'p1', reject: true }), { commandId, type: 'item.answer', postId: 'p1', answers: [], reject: true })
  assert.deepEqual(CommandDtoSchema.parse({ commandId, type: 'item.answer', postId: 'p1', reject: true, reason: 'later' }), { commandId, type: 'item.answer', postId: 'p1', answers: [], reject: true, reason: 'later' })
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', itemId: 'i1', answers: [] }).success, false, 'an item answer still needs one entry per question')
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', postId: 'p1', answers: [] }).success, false, 'a turn card is answered with entries or dismissed, not neither')
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', postId: 'p1', answers: ['a'], choices: [['a'], []] }).success, false, 'no empty choice entry')
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', itemId: 'i1', postId: 'p1', answers: ['a'] }).success, false)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', answers: ['a'] }).success, false)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', itemId: 'i1', answers: ['a'], reject: true }).success, false)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', itemId: 'i1', answers: ['a'], choices: [['a']] }).success, false, 'choices belong to the turn shape')
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', postId: 'p1', answers: ['a'], reason: 'why' }).success, false)
  assert.equal(CommandDtoSchema.safeParse({ commandId, type: 'item.answer', postId: '', answers: ['a'] }).success, false)
})

test('the prompt CLI verb carries the request exactly as Claude Code sends its permission prompt tool, and the reply is its decision shape', () => {
  const body = { tool_name: 'AskUserQuestion', input: { questions: [{ question: 'q', options: [{ label: 'a' }, { label: 'b' }] }] }, tool_use_id: 'toolu_1' }
  assert.deepEqual(parseCliRequest('prompt', body), { ...body, type: 'prompt' })
  assert.deepEqual(parseCliRequest('prompt', { tool_name: 'Bash', input: { command: 'ls' } }), { tool_name: 'Bash', input: { command: 'ls' }, type: 'prompt' }, 'tool_use_id is optional (the host mints the dedup key)')
  assert.equal(CLI_REQUEST_SCHEMAS.prompt.safeParse({ tool_name: '', input: {} }).success, false)
  assert.equal(CLI_REQUEST_SCHEMAS.prompt.safeParse({ tool_name: 'Bash' }).success, false, 'input is required (an empty object is what the CLI sends when it has none)')
  assert.equal(CLI_REQUEST_SCHEMAS.prompt.safeParse({ tool_name: 'Bash', input: [], tool_use_id: 'x' }).success, false)
  assert.throws(() => parseCliRequest('prompt', { tool_name: 'x'.repeat(201), input: {} }), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
  assert.deepEqual(CliPromptReplySchema.parse({ behavior: 'allow', updatedInput: { command: 'ls' } }), { behavior: 'allow', updatedInput: { command: 'ls' } })
  assert.deepEqual(CliPromptReplySchema.parse({ behavior: 'deny', message: 'no' }), { behavior: 'deny', message: 'no' })
  assert.equal(CliPromptReplySchema.safeParse({ behavior: 'allow' }).success, false, 'allow without updatedInput is refused (the CLI would run the tool with no input)')
  assert.equal(CliPromptReplySchema.safeParse({ behavior: 'deny' }).success, false, 'a deny carries a message')
  assert.deepEqual(PROMPT_ENV, { url: 'BOT_ROOMS_PROMPT_URL', token: 'BOT_ROOMS_PROMPT_TOKEN', timeoutMs: 'BOT_ROOMS_PROMPT_TIMEOUT_MS' })
})
