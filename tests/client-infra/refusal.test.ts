/**
 * `client/panel/refusal`: the toast for a refused command is a sentence in the UI language keyed by
 * the host's error code (REPORT §4 known issue: the toast used to show `MentionInvalid: @ at 0`).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { refusalText } from '../../client/panel/refusal.ts'
import { TransportError } from '../../client/transport/http.ts'

const t = (key: string, params?: Record<string, unknown>): string => (params === undefined ? key : `${key} ${JSON.stringify(params)}`)

test('a coded refusal becomes its sentence; the host detail is not shown for codes that have one', () => {
  assert.equal(refusalText(new TransportError(400, 'MentionInvalid', 'MentionInvalid: @ at 0'), t), 'error.MentionInvalid')
  assert.equal(refusalText(new TransportError(429, 'GlobalTurnQueueFull', 'GlobalTurnQueueFull: 2 audience'), t), 'error.GlobalTurnQueueFull')
  assert.equal(refusalText(new TransportError(409, 'AskClosed'), t), 'error.AskClosed')
})

test('invalidRequest and codes without a sentence quote the host detail without the `Code: ` prefix', () => {
  assert.equal(refusalText(new TransportError(400, 'invalidRequest', 'invalidRequest: title'), t), 'error.invalidRequest {"detail":"title"}')
  assert.equal(refusalText(new TransportError(409, 'ItemHasOpenWork', 'ItemHasOpenWork: dispatch:d1 (working)'), t), 'error.host {"code":"ItemHasOpenWork","detail":"dispatch:d1 (working)"}')
  assert.equal(refusalText(new TransportError(500, 'InternalError', 'InternalError'), t), 'error.host {"code":"InternalError","detail":"InternalError"}')
})

test('BotInRoom (design 002) names the rooms the host listed, without the bot id prefix; other shapes are shown as they are', () => {
  assert.equal(refusalText(new TransportError(409, 'BotInRoom', 'BotInRoom: b1: 开发组、闲聊'), t), 'error.BotInRoom {"rooms":"开发组、闲聊"}')
  assert.equal(refusalText(new TransportError(409, 'BotInRoom', 'BotInRoom: still somewhere'), t), 'error.BotInRoom {"rooms":"still somewhere"}')
  // A room / bot another client deleted meanwhile reads as a sentence, not as `RoomNotFound: r1`.
  assert.equal(refusalText(new TransportError(404, 'RoomNotFound', 'RoomNotFound: r1'), t), 'error.RoomNotFound')
  assert.equal(refusalText(new TransportError(404, 'BotNotFound', 'BotNotFound: b1'), t), 'error.BotNotFound')
})

test('FollowUpLimit (design 010) is its own sentence — 「开一个新任务」 — not the host\'s round count', () => {
  assert.equal(refusalText(new TransportError(429, 'FollowUpLimit', 'FollowUpLimit: this task already has 5 rounds (limit 5); start a new task'), t), 'error.FollowUpLimit')
})

test('a failure without a host code keeps its own message', () => {
  assert.equal(refusalText(new TransportError(0, undefined, 'network error: ECONNREFUSED'), t), 'network error: ECONNREFUSED')
  assert.equal(refusalText(new TransportError(503, undefined), t), 'HTTP 503')
  assert.equal(refusalText(new Error('boom'), t), 'boom')
  assert.equal(refusalText('plain', t), 'plain')
})
