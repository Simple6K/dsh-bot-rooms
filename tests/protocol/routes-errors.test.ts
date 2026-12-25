/**
 * Route helpers and the error-code → HTTP status mapping (design 3.4 `host/api` rows).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { API_PREFIX, CLI_PREFIX, TAB_ITEMS_ID, TAB_MEMBERS_ID, TOOL_NAME_PREFIX } from '../../shared/protocol/constants.ts'
import { ERROR_CODES, BotRoomsError, errorBody, httpStatusOf, isErrorCode } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { CLI_VERBS, ROUTES, cliRoutePath, resourceUrl, routePath, stateUrl } from '../../shared/protocol/routes.ts'

test('naming prefixes follow the locked product decisions', () => {
  assert.equal(API_PREFIX, '/dsh-bot-rooms/api')
  assert.equal(CLI_PREFIX, '/dsh-bot-rooms/cli')
  assert.equal(TOOL_NAME_PREFIX, 'bot-rooms_')
  assert.equal(TAB_ITEMS_ID, 'dsh-bot-rooms:items')
  assert.equal(TAB_MEMBERS_ID, 'dsh-bot-rooms:members')
  assert.deepEqual(CLI_VERBS, ['worker-done', 'item-update', 'item-ask', 'progress', 'memory-write', 'handoff-reply', 'prompt', 'dispatch', 'dispatch-follow-up', 'prev-round', 'item-add'])
})

test('route helpers build the absolute paths the browser passes through hostRouteUrl', () => {
  assert.equal(routePath('events'), '/dsh-bot-rooms/api/events')
  assert.equal(stateUrl({ roomId: 'r 1' }), '/dsh-bot-rooms/api/state?roomId=r%201')
  assert.equal(resourceUrl({ kind: 'post', roomId: 'r1', beforeSeq: 200, limit: 50 }), '/dsh-bot-rooms/api/resource?kind=post&roomId=r1&beforeSeq=200&limit=50')
  assert.equal(resourceUrl({ kind: 'item', id: 'i1' }), '/dsh-bot-rooms/api/resource?kind=item&id=i1')
  assert.equal(cliRoutePath('worker-done'), '/dsh-bot-rooms/cli/worker-done')
  // Design 010: the two new verbs sit under the same prefix (one route each, registered from `CLI_VERBS`).
  assert.equal(cliRoutePath('dispatch-follow-up'), '/dsh-bot-rooms/cli/dispatch-follow-up')
  assert.equal(cliRoutePath('prev-round'), '/dsh-bot-rooms/cli/prev-round')
})

test('every route sits under the API prefix', () => {
  for (const path of Object.values(ROUTES)) assert.ok(path.startsWith(`${API_PREFIX}/`), path)
})

test('error codes are unique and map to the designed HTTP statuses', () => {
  assert.equal(new Set(ERROR_CODES).size, ERROR_CODES.length)
  const expected: Partial<Record<(typeof ERROR_CODES)[number], number>> = {
    MentionInvalid: 400, MentionAmbiguous: 400, RoomQueueFull: 429, GlobalTurnQueueFull: 429, RoomNotFound: 404,
    PostNotFound: 404, TextTooLong: 413, AlreadyDecided: 409, ItemClosed: 409, badToken: 401, storageUnavailable: 503, internal: 500,
    TooManyWorkers: 429,
  }
  for (const [code, status] of Object.entries(expected)) assert.equal(httpStatusOf(code as 'internal'), status, code)
  for (const code of ERROR_CODES) assert.ok(httpStatusOf(code) >= 400 && httpStatusOf(code) <= 503, code)
  // Design 010 D5: a lineage at its round limit is a capacity refusal like the pool limits, not a 400.
  assert.equal(httpStatusOf('FollowUpLimit'), 429)
  assert.equal(isErrorCode('FollowUpLimit'), true)
})

test('BotRoomsError carries the code and a stable message', () => {
  const error = new BotRoomsError('RoomQueueFull', '64 pending')
  assert.ok(error instanceof Error)
  assert.equal(error.name, 'BotRoomsError')
  assert.equal(error.code, 'RoomQueueFull')
  assert.equal(error.message, 'RoomQueueFull: 64 pending')
  assert.equal(new BotRoomsError('internal').message, 'internal')
  assert.deepEqual(errorBody('internal'), { code: 'internal' })
  assert.deepEqual(errorBody('RoomNotFound', 'r1'), { code: 'RoomNotFound', message: 'r1' })
  assert.equal(isErrorCode('internal'), true)
  assert.equal(isErrorCode('nope'), false)
})

test('queue bounds and caps match design 1.3', () => {
  assert.equal(LIMITS.roomUserQueueMax, 64)
  assert.equal(LIMITS.roomSystemQueueMax, 16)
  assert.equal(LIMITS.globalPendingTurnsMax, 100)
  assert.equal(LIMITS.postTextMax, 16_000)
  assert.equal(LIMITS.catchUpMax, 24_000)
  assert.equal(LIMITS.catchUpWindow, 40)
  assert.equal(LIMITS.handoffDepthMax, 3)
  assert.equal(LIMITS.askWriteRetryDelaysMs.length, 3)
  // Design 010: rounds per lineage, prev-round commits, the retire wait.
  assert.equal(LIMITS.workerFollowUpRoundsMax, 5)
  assert.equal(LIMITS.workerPrevRoundCommitsMax, 20)
  assert.equal(LIMITS.workerRetireWaitMs, 10_000)
  for (const delays of [LIMITS.mailBackoffMs, LIMITS.memoryRetryDelaysMs, LIMITS.askWriteRetryDelaysMs, LIMITS.storageRetryDelaysMs]) {
    assert.ok(delays.every((delay, index) => index === 0 || delay > delays[index - 1]!), 'backoff must grow')
  }
})
