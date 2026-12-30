/**
 * A2.3: the domain declaration — name, version, layout, ten tables — and the persistence record
 * schemas (zod round-trips, additive fields, path-safe keys, record → domain mapping).
 */
import { toItem } from '../../host/storage/records-items.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { STORAGE_DOMAIN, STORAGE_DOMAIN_VERSION } from '../../shared/protocol/constants.ts'
import { UNIT_NAME_RE, defineStorageDomain, storageTable } from '../../host/storage/kv-adapter.ts'
import {
  AllowlistRecordSchema, BackendRecordSchema, BotRecordSchema, CommandRecordSchema, DispatchRecordSchema, ItemRecordSchema,
  MailRecordSchema, PostChunkRecordSchema, RoomRecordSchema, TurnRecordSchema, assertSafeKey, chunkKey, parseChunkKey, toBot, toDispatch, toPost,
  toRoom, toTurn, turnKey, turnOperationIdOf,
} from '../../host/storage/records.ts'
import { STORAGE_DOMAIN_NAME, STORAGE_TABLES, botRoomsSpec } from '../../host/storage/spec.ts'
import { z } from 'zod'

test('the storage domain name is what dsh UNIT_NAME_RE accepts (closes design Q5)', () => {
  assert.equal(STORAGE_DOMAIN, 'dsh-bot-rooms')
  assert.equal(STORAGE_DOMAIN_NAME, 'dsh_bot_rooms')
  assert.match(STORAGE_DOMAIN_NAME, UNIT_NAME_RE)
  assert.doesNotMatch(STORAGE_DOMAIN, UNIT_NAME_RE, 'the package name itself is not a valid unit name')
  assert.throws(() => defineStorageDomain({ name: STORAGE_DOMAIN, version: 1, tables: {} }), /must match/)
  for (const table of STORAGE_TABLES) assert.match(table, UNIT_NAME_RE)
})

test('the spec is version 1, per-record, with exactly the ten designed tables', () => {
  assert.equal(botRoomsSpec.version, STORAGE_DOMAIN_VERSION)
  assert.equal(botRoomsSpec.layout, 'per-record')
  assert.deepEqual(Object.keys(botRoomsSpec.tables).sort(), [...STORAGE_TABLES].sort())
  assert.deepEqual([...STORAGE_TABLES], ['bots', 'commands', 'rooms', 'posts', 'turns', 'mails', 'items', 'dispatches', 'allowlist', 'backends'])
})

test('defineStorageDomain fails loud on the same misconfigurations as dsh defineDomain', () => {
  assert.throws(() => defineStorageDomain({ name: 'ok', version: 1.5, tables: {} }), /non-negative integer/)
  assert.throws(() => defineStorageDomain({ name: 'ok', version: 1, layout: 'huge' as 'per-record', tables: {} }), /layout/)
  assert.throws(() => defineStorageDomain({ name: 'ok', version: 1, tables: { 'Bad Table': storageTable(z.string()) } }), /table name/)
  assert.throws(() => defineStorageDomain({ name: 'ok', version: 1, tables: {}, global: { schema: z.string().nullable(), initial: null } }), /must not accept null/)
})

const bot = {
  id: 'b1', name: 'Ada', avatarColor: '#123456', homeDir: '/tmp/home/b1', workingDirs: ['/repo'],
  agent: { kind: 'dsh-agent' }, paused: false,
}

test('bot / room records round-trip and strip unknown keys', () => {
  const parsed = BotRecordSchema.parse({ ...bot, extra: 'dropped' })
  assert.deepEqual(parsed, bot)
  assert.equal(BotRecordSchema.safeParse({ ...bot, paused: 'no' }).success, false)
  const room = RoomRecordSchema.parse({ id: 'r1', name: 'Room', memberIds: ['b1'], replyMode: 'bot', designatedBotId: 'b1', defaultWorkingDir: '/repo' })
  assert.deepEqual(toRoom(room), {
    id: 'r1', name: 'Room', memberIds: ['b1'], replyMode: 'bot', designatedBotId: 'b1', defaultWorkingDir: '/repo',
  })
})

test('optional record keys read back as the domain\'s required-undefined keys', () => {
  const room = RoomRecordSchema.parse({ id: 'r1', name: 'Room', memberIds: [], replyMode: 'mentions' })
  const mapped = toRoom(room)
  assert.ok('designatedBotId' in mapped)
  assert.equal(mapped.designatedBotId, undefined)
  assert.equal(mapped.defaultWorkingDir, undefined)
  const post = toPost(PostChunkRecordSchema.shape.posts.element.parse({
    id: 'p1', roomId: 'r1', seq: 1, author: { kind: 'human' }, kind: 'message', text: 'hi', createdAt: 5,
  }))
  for (const key of ['commandId', 'card', 'itemId', 'dispatchId', 'turnOpId']) assert.ok(key in post, key)
  assert.equal(post.card, undefined)
})

test('design 004 · clearPoint: a room row written before it parses without it (no default, ADR-3); with it the domain carries it unchanged; a bad point is refused', () => {
  const oldRow = { id: 'r1', name: 'Room', memberIds: ['b1'], replyMode: 'mentions' }
  const parsed = RoomRecordSchema.parse(oldRow)
  assert.deepEqual(parsed, oldRow, 'no key is invented for a row that never had a clear point')
  assert.equal('clearPoint' in parsed, false)
  const mapped = toRoom(parsed)
  assert.equal(mapped.clearPoint, undefined)
  assert.equal('clearPoint' in mapped, false, 'toRoom passes the record through: an absent point stays absent (optional like memberPermissions)')

  const withPoint = { ...oldRow, clearPoint: { seq: 12, at: 1_700_000_000_000 } }
  assert.deepEqual(RoomRecordSchema.parse(withPoint), withPoint)
  assert.deepEqual(toRoom(RoomRecordSchema.parse(withPoint)).clearPoint, { seq: 12, at: 1_700_000_000_000 })
  // An empty room clears at 0: the point is the room's lastSeq, which is 0 before any post.
  assert.deepEqual(RoomRecordSchema.parse({ ...oldRow, clearPoint: { seq: 0, at: 1 } }).clearPoint, { seq: 0, at: 1 })
  assert.equal(RoomRecordSchema.safeParse({ ...oldRow, clearPoint: { seq: -1, at: 1 } }).success, false, 'seq is non-negative (I1 starts at 1, an empty room is 0)')
  assert.equal(RoomRecordSchema.safeParse({ ...oldRow, clearPoint: { seq: 1.5, at: 1 } }).success, false, 'seq is an integer')
  assert.equal(RoomRecordSchema.safeParse({ ...oldRow, clearPoint: { seq: '7', at: 1 } }).success, false)
  assert.equal(RoomRecordSchema.safeParse({ ...oldRow, clearPoint: { seq: 7 } }).success, false, 'at is required')
  assert.equal(RoomRecordSchema.safeParse({ ...oldRow, clearPoint: { seq: 7, at: -1 } }).success, false, 'at is ms, non-negative')
  assert.equal(RoomRecordSchema.safeParse({ ...oldRow, clearPoint: null }).success, false, 'absent, never null: clearing is `delete` / no key')
  // A point is a plain value: unknown keys inside it are stripped like everywhere else in a record.
  assert.deepEqual(RoomRecordSchema.parse({ ...oldRow, clearPoint: { seq: 7, at: 1, extra: true } }).clearPoint, { seq: 7, at: 1 })
})

test('post chunk records validate their posts and cards keep their type-specific shape', () => {
  const chunk = PostChunkRecordSchema.parse({
    roomId: 'r1', chunk: 0,
    posts: [{ id: 'p1', roomId: 'r1', seq: 1, author: { kind: 'bot', botId: 'b1', name: 'Ada' }, kind: 'card', text: '', createdAt: 1,
      card: { type: 'approval', state: 'pending', toolName: 'Bash', reason: 'rm -rf' }, turnOpId: 'turn:p1:b1' }],
  })
  assert.equal(chunk.posts[0]?.card?.type, 'approval')
  assert.equal(PostChunkRecordSchema.safeParse({ roomId: 'r1', chunk: 0, posts: [{ id: 'p1', seq: 0 }] }).success, false)
})

test('turn, mail, item, dispatch, allowlist, command and backend records validate', () => {
  const base = { roomId: 'r1', botId: 'b1' }
  const turn = TurnRecordSchema.parse({
    operationId: 'turn:p1:b1', ...base, trigger: { kind: 'post', roomId: 'r1', postId: 'p1' }, state: 'reserved', attempts: 0,
    contextVersion: 0, runningMs: 0, handoffEvaluated: false, handedTo: [], depth: 0, createdAt: 1, updatedAt: 1,
  })
  assert.equal(turn.context, undefined)
  assert.equal(TurnRecordSchema.safeParse({ ...turn, trigger: { kind: 'email' } }).success, false)
  // #1 (ADR-3): a row from before the sent body carries no key; a delivered row with one round-trips byte for byte.
  assert.equal('body' in turn, false)
  assert.equal(TurnRecordSchema.parse({ ...turn, state: 'delivered', body: 'You are …' }).body, 'You are …')
  const mail = MailRecordSchema.parse({ id: 'm1', type: 'handoff', state: 'sent', roomId: 'r1', fromBotId: 'a', toBotId: 'b', srcTurnOpId: 't', createdAt: 1 })
  // #31 (ADR-3): rows from before the names carry neither key; a row with them round-trips.
  assert.equal('fromName' in mail, false)
  assert.equal('toName' in mail, false)
  assert.deepEqual(MailRecordSchema.parse({ ...mail, fromName: 'A', toName: 'B' }), { ...mail, fromName: 'A', toName: 'B' })
  assert.equal(mail.answered, undefined)
  const item = ItemRecordSchema.parse({
    id: 'i1', number: 1, roomId: 'r1', ownerId: 'b1', ownerName: 'Ada', title: 'T', description: null, doneMeans: null, status: 'planned',
    links: [{ type: 'dispatch', ref: 'd1', state: 'working' }], version: 0, lastEventId: 'e0', events: [], createdAt: 1, updatedAt: 1,
  })
  assert.equal(item.ask, undefined)
  assert.equal(item.titleSource, 'first-line')
  assert.equal('sourcePostId' in item, false)
  const links = [{ type: 'handoff', ref: 'm', toBotId: 'b' }]
  const sourced = toItem(ItemRecordSchema.parse({ ...item, links, titleSource: 'model', sourcePostId: 'p' }))
  assert.deepEqual(sourced.links, links)
  assert.equal(sourced.sourcePostId, 'p')
  assert.equal(sourced.titleSource, 'model')
  assert.throws(() => ItemRecordSchema.parse({ ...item, titleSource: 'llm' }))
  const dispatch = DispatchRecordSchema.parse({
    id: 'd1', roomId: 'r1', botId: 'b1', repo: '/repo', task: 'do', branch: 'w', worktreePath: '/w', baseCommit: 'abc', state: 'running',
    worker: { pid: 42 }, startedAt: 1,
  })
  assert.equal(dispatch.worker.sessionId, undefined)
  // Design 010 R3: the worker path now writes the field; a row with it round-trips and maps to the domain as written.
  const resumed = DispatchRecordSchema.parse({ ...{ id: 'd2', roomId: 'r1', botId: 'b1', repo: '/repo', task: 'do', branch: 'w', worktreePath: '/w', baseCommit: 'abc', state: 'running' }, worker: { pid: undefined, sessionId: 'bot-rooms-worker-d1-x' }, startedAt: 1 })
  assert.equal(resumed.worker.sessionId, 'bot-rooms-worker-d1-x')
  assert.equal(toDispatch(resumed).worker.sessionId, 'bot-rooms-worker-d1-x')
  assert.equal(AllowlistRecordSchema.safeParse({ botId: 'b1', tools: ['Bash'] }).success, true)
  const command = CommandRecordSchema.parse({ id: 'cmd-12345678', at: 1, result: { type: 'void' } })
  assert.deepEqual(command.result, { type: 'void' })
  assert.equal(CommandRecordSchema.safeParse({ id: 'c', at: 1, result: undefined }).success, false)
  assert.equal(BackendRecordSchema.safeParse({ botId: 'b1', kind: 'cli-acp', pid: 7, workers: [] }).success, true)
  assert.equal(BackendRecordSchema.safeParse({ botId: 'b1', kind: 'acp', workers: [] }).success, false)
  assert.equal(ItemRecordSchema.safeParse({ ...item, status: 'archived' }).success, false)
})

test('design 009 · receipt triggers and notices: a turn / post row written before them parses unchanged; the new members round-trip and map to the domain as written', () => {
  const base = { roomId: 'r1', botId: 'b1', state: 'reserved', attempts: 0, contextVersion: 0, runningMs: 0, handoffEvaluated: false, handedTo: [], depth: 0, createdAt: 1, updatedAt: 1 }
  // ADR-3: the four older kinds get no new key and no default.
  for (const trigger of [
    { kind: 'post', roomId: 'r1', postId: 'p1' }, { kind: 'handoff', roomId: 'r1', mailId: 'm1', fromPostId: 'p1' },
    { kind: 'handoff_result', roomId: 'r1', mailId: 'm1' }, { kind: 'wake', roomId: 'r1', eventId: 'e1' },
  ]) {
    const row = { operationId: 'turn:old', ...base, trigger }
    assert.deepEqual(TurnRecordSchema.parse(row), row, trigger.kind)
  }
  const handoffFailed = { kind: 'handoff_failed', roomId: 'r1', mailId: 'turn:p1:alice:bob', targetName: 'Bob', outcome: 'cancelled', error: 'cancelled by user', attempts: 1, settledAt: 1_700 }
  const receiptTurn = TurnRecordSchema.parse({ operationId: 'turn:mail:turn:p1:alice:bob:failed:1:1700', ...base, trigger: handoffFailed })
  assert.deepEqual(receiptTurn.trigger, handoffFailed)
  assert.equal(toTurn(receiptTurn).trigger.kind, 'handoff_failed')
  const workerFailed = { kind: 'worker_failed', roomId: 'r1', dispatchId: 'disp_1', outcome: 'unknown' }
  assert.deepEqual(TurnRecordSchema.parse({ ...base, operationId: 'turn:dispatch:disp_1', trigger: workerFailed }).trigger, workerFailed)
  assert.deepEqual(TurnRecordSchema.parse({ ...base, operationId: 'o', trigger: { ...workerFailed, cardPostId: 'p_1' } }).trigger, { ...workerFailed, cardPostId: 'p_1' })
  assert.equal(TurnRecordSchema.safeParse({ ...base, operationId: 'o', trigger: { ...handoffFailed, outcome: 'unknown' } }).success, false)
  assert.equal(TurnRecordSchema.safeParse({ ...base, operationId: 'o', trigger: { kind: 'worker_failed', roomId: 'r1' } }).success, false)

  const post = { id: 'p1', roomId: 'r1', seq: 1, author: { kind: 'system' }, kind: 'system', text: 't', createdAt: 1 }
  const old = PostChunkRecordSchema.shape.posts.element.parse(post)
  assert.equal('notice' in old, false, 'a post written before any notice existed gets no key')
  for (const notice of [
    { kind: 'handoff-incomplete', turnOpId: 'turn_1' }, { kind: 'mail-failed', itemId: 'i1', eventId: 'evt_1' },
    { kind: 'turn-failed', turnOpId: 'turn:p1:b1' },
    { kind: 'turn-failed', turnOpId: 'turn:p1:b1', receipt: { botName: 'Alice', targetName: 'Bob', state: 'notified' } },
    { kind: 'turn-cancelled', turnOpId: 'turn:p1:b1', receipt: { botName: '', state: 'declined' } },
    { kind: 'worker-failed', dispatchId: 'disp_1', receipt: { botName: 'Ada', state: 'failed', detail: 'GlobalTurnQueueFull' } },
  ]) {
    const row = { ...post, ...(notice.kind === 'worker-failed' ? { dispatchId: 'disp_1' } : {}), notice }
    const parsed = PostChunkRecordSchema.shape.posts.element.parse(row)
    assert.deepEqual(parsed.notice, notice, notice.kind)
    assert.deepEqual(toPost(parsed).notice, notice, 'the record maps to the domain notice as written')
  }
  assert.equal(PostChunkRecordSchema.shape.posts.element.safeParse({ ...post, notice: { kind: 'worker-failed', dispatchId: 'disp_1' } }).success, false)
  assert.equal(PostChunkRecordSchema.shape.posts.element.safeParse({ ...post, notice: { kind: 'turn-cancelled', turnOpId: 't', receipt: { botName: 'A', state: 'existing' } } }).success, false)
})

test('design 010 · followUpOf: a dispatch row written before it parses without the key (no default, ADR-3); a follow-up round round-trips and maps to the domain; the rest of the record is unchanged', () => {
  const row = { id: 'd1', roomId: 'r1', botId: 'b1', repo: '/repo', task: 'do', branch: 'w', worktreePath: '/w', baseCommit: 'abc', state: 'running', worker: { pid: 42 }, startedAt: 1 }
  const first = DispatchRecordSchema.parse(row)
  assert.deepEqual(first, row, 'round 1 gets no invented key')
  assert.equal('followUpOf' in first, false)
  const mapped = toDispatch(first)
  assert.ok('followUpOf' in mapped, 'the domain carries the required-undefined key')
  assert.equal(mapped.followUpOf, undefined)

  const round2 = { ...row, id: 'd2', state: 'failed', settledAt: 2, reason: 'tests red', followUpOf: 'd1' }
  assert.deepEqual(DispatchRecordSchema.parse(round2), round2)
  assert.equal(toDispatch(DispatchRecordSchema.parse(round2)).followUpOf, 'd1')
  // The chain is the only thing the field says: repo / branch / worktreePath / baseCommit stay this round's own record fields.
  assert.deepEqual(DispatchRecordSchema.parse({ ...round2, extra: 'dropped' }), round2, 'unknown keys are still stripped (a rolled-back host reads the row and ignores the chain)')
  assert.equal(DispatchRecordSchema.safeParse({ ...round2, followUpOf: '' }).success, false, 'absent, never empty')
  assert.equal(DispatchRecordSchema.safeParse({ ...round2, followUpOf: 7 }).success, false)
  // `followUpOf` is the key the design added; the table list above (ten tables) is unchanged by it.
  assert.equal(Object.keys(DispatchRecordSchema.shape).at(-1), 'followUpOf')
})
test('I1 · agent bindings: a record written before claude-code / ccb-dev existed reads back byte for byte, the new kinds parse without any default, and nothing else does', () => {
  // Backward compatible (ADR-3, no version bump): the two old shapes get no default and no new key.
  const oldBuiltIn = { id: 'b0', name: 'Ada', avatarColor: '#123456', homeDir: '/tmp/home/b0', workingDirs: [], agent: { kind: 'dsh-agent' }, paused: false }
  assert.deepEqual(BotRecordSchema.parse(oldBuiltIn), oldBuiltIn)
  const oldAcp = { ...oldBuiltIn, agent: { kind: 'cli-acp', command: 'ws', args: ['acp'] } }
  assert.deepEqual(BotRecordSchema.parse(oldAcp), oldAcp)
  assert.deepEqual(BotRecordSchema.parse({ ...oldAcp, agent: { kind: 'cli-acp', command: 'ws', args: [] } }).agent, { kind: 'cli-acp', command: 'ws', args: [] })
  // External kinds keep their commands and arguments as written.
  for (const [kind, command] of [['claude-code', 'claude'], ['ccb-dev', 'ccb-dev'], ['codex', 'codex'], ['antigravity', 'agy']] as const) {
    const record = { ...oldBuiltIn, agent: { kind, command, args: ['--model=example'] } }
    assert.deepEqual(BotRecordSchema.parse(record), record)
    const mapped = toBot(BotRecordSchema.parse(record))
    assert.equal(mapped.agent.kind, kind)
    assert.deepEqual(mapped.agent, { kind, command, args: ['--model=example'] })
  }
  // No defaults are invented for a kind: args is required and the command must be non-empty.
  for (const kind of ['cli-acp', 'claude-code', 'ccb-dev', 'codex', 'antigravity'] as const) {
    assert.equal(BotRecordSchema.safeParse({ ...oldBuiltIn, agent: { kind, command: 'x' } }).success, false, `${kind}: a record without args does not parse (no default on the read side)`)
    assert.equal(BotRecordSchema.safeParse({ ...oldBuiltIn, agent: { kind, command: '', args: [] } }).success, false, `${kind}: blank command`)
    assert.equal(BotRecordSchema.safeParse({ ...oldBuiltIn, agent: { kind, args: [] } }).success, false, `${kind}: missing command`)
  }
  assert.equal(BotRecordSchema.safeParse({ ...oldBuiltIn, agent: { kind: 'unknown-cli', command: 'codex', args: [] } }).success, false, 'an unknown kind is refused, never read as another kind')
  assert.equal(BotRecordSchema.safeParse({ ...oldBuiltIn, agent: { kind: 'claude-code', command: 'claude', args: 'not-a-list' } }).success, false)
  // Session rows: the kind enum admits all five and nothing else; an old row (one session per bot, design 001) parses
  // unchanged except for the field design 003 added: its session list reads as empty, the old top-level id stays as written.
  for (const kind of ['dsh-agent', 'cli-acp', 'claude-code', 'ccb-dev', 'codex', 'antigravity'] as const) {
    assert.equal(BackendRecordSchema.safeParse({ botId: 'b1', kind, sessionId: 's1', workers: [] }).success, true, kind)
  }
  assert.deepEqual(BackendRecordSchema.parse({ botId: 'b1', kind: 'cli-acp', sessionId: 's1', pid: 7, workers: [] }), { botId: 'b1', kind: 'cli-acp', sessions: [], sessionId: 's1', pid: 7, workers: [] })
  // Design 003 N6: one session id per room; an entry without a room or an id is refused.
  const sessions = [{ roomId: 'room-1', sessionId: 'sess-1' }, { roomId: 'room-2', sessionId: 'sess-2' }]
  assert.deepEqual(BackendRecordSchema.parse({ botId: 'b1', kind: 'ccb-dev', sessions, workers: [] }).sessions, sessions)
  assert.equal(BackendRecordSchema.safeParse({ botId: 'b1', kind: 'ccb-dev', sessions: [{ roomId: '', sessionId: 's' }], workers: [] }).success, false)
  assert.equal(BackendRecordSchema.safeParse({ botId: 'b1', kind: 'ccb-dev', sessions: [{ roomId: 'room-1' }], workers: [] }).success, false)
  assert.equal(BackendRecordSchema.safeParse({ botId: 'b1', kind: 'unknown-cli', workers: [] }).success, false)
})

test('design 011 · sessions[].worktreePath is the only storage addition (§10-1): old entries parse without the key, an entry with a path round-trips, a path without an id is refused, and a turn record never carries a line', () => {
  const legacy = [{ roomId: 'room-1', sessionId: 'sess-1' }, { roomId: 'room-2', sessionId: 'sess-2' }]
  const parsedLegacy = BackendRecordSchema.parse({ botId: 'b1', kind: 'ccb-dev', sessions: legacy, workers: [] }).sessions
  assert.deepEqual(parsedLegacy, legacy, 'a row written before worktrees reads byte for byte')
  assert.equal(parsedLegacy.every((entry) => !('worktreePath' in entry)), true, 'no default is invented')
  // The id and the path are written in one update; the entry is only ever complete.
  const withPath = { roomId: 'room-1', sessionId: 'sess-1', worktreePath: '/repo/.agents/worktrees/bot-rooms-b1-0123456789ab' }
  assert.deepEqual(BackendRecordSchema.parse({ botId: 'b1', kind: 'dsh-agent', sessions: [withPath, legacy[1]!], workers: [] }).sessions, [withPath, legacy[1]])
  assert.equal(BackendRecordSchema.safeParse({ botId: 'b1', kind: 'dsh-agent', sessions: [{ roomId: 'room-1', worktreePath: '/w' }], workers: [] }).success, false, 'a path without a session id is not an entry (never a worktree the row knows but no session)')
  assert.equal(BackendRecordSchema.safeParse({ botId: 'b1', kind: 'dsh-agent', sessions: [{ ...withPath, worktreePath: '' }], workers: [] }).success, false, 'absent, never empty')
  assert.equal(BackendRecordSchema.safeParse({ botId: 'b1', kind: 'dsh-agent', sessions: [{ ...withPath, worktreePath: 7 }], workers: [] }).success, false)
  assert.equal(BackendRecordSchema.safeParse({ botId: 'b1', kind: 'dsh-agent', sessions: [{ ...withPath, sessionId: '' }], workers: [] }).success, false, 'the id stays required')
  assert.deepEqual(Object.keys(BackendRecordSchema.shape.sessions.removeDefault().element.shape), ['roomId', 'sessionId', 'worktreePath'], 'no other key was added to the entry')
  // The turn record is unchanged (F6): a `fork` key that reaches it is stripped — the line a turn ran on is host memory only.
  const turnRow = {
    operationId: 'turn:p1:b1', roomId: 'r1', botId: 'b1', trigger: { kind: 'post', roomId: 'r1', postId: 'p1' }, state: 'delivered', attempts: 1,
    contextVersion: 0, runningMs: 0, handoffEvaluated: false, handedTo: [], depth: 0, createdAt: 1, updatedAt: 1,
  }
  const parsedTurn = TurnRecordSchema.parse({ ...turnRow, fork: 2, queuedReason: 'lines-full' })
  assert.deepEqual(parsedTurn, turnRow, 'a line on the record is dropped on read, never persisted back')
  assert.equal('fork' in parsedTurn, false)
  assert.equal('fork' in TurnRecordSchema.shape, false, 'the schema has no such key')
})

test('record keys are path segments: chunk keys round-trip, operation ids lose their colons', () => {
  assert.equal(chunkKey('room_1', 3), 'room_1_3')
  assert.deepEqual(parseChunkKey('room_1_3'), { roomId: 'room_1', chunk: 3 })
  assert.equal(parseChunkKey('nocolon'), undefined)
  assert.equal(turnKey('turn:p1:b1'), 'turn__p1__b1')
  assert.equal(turnKey('turn:mail:m1'), 'turn__mail__m1')
  assert.equal(turnOperationIdOf('turn__p1__b1'), 'turn:p1:b1', 'the inverse, for the storage change that leaves the layer (#36)')
  assert.equal(turnOperationIdOf('turn__mail__m1'), 'turn:mail:m1')
  assert.equal(turnOperationIdOf('bot_1'), 'bot_1', 'not a turns key: unchanged')
  assert.throws(() => assertSafeKey('turns', 'turn:p1:b1'), /path-safe/)
  assert.equal(assertSafeKey('turns', 'turn__p1__b1'), 'turn__p1__b1')
})
