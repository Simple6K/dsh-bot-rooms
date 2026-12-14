/**
 * client/store: the selected room's dispatches (C, BotLight `workerRunning`) — the snapshot
 * replaces them, a `dispatch` change marks the record dirty and its `/resource` page upserts it
 * (another room's page only clears the mark), and `selectWorkerRunning` reads a `running` one.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { applyEvent, applyResource, applySnapshot, selectWorkerRunning } from '../../client/store/reducer.ts'
import { initialClientState, NO_DISPATCHES } from '../../client/store/state.ts'
import type { DispatchDto, StateDto } from '../../shared/protocol/dto.ts'
import type { SseEventDto } from '../../shared/protocol/events.ts'

const E = 'epoch-1'

const dispatch = (id: string, state: DispatchDto['state'], roomId = 'r1'): DispatchDto => ({
  id, roomId, botId: 'b1', repo: 'r', task: 't', branch: 'b', worktreePath: '/w', baseCommit: 'c', state, worker: {}, startedAt: 1,
})
// The selected room is in the room list, as a real `/state?roomId=` snapshot has it (design 002: a snapshot
// that lacks the selected room means the room was deleted, and clears the selection).
const snapshot = (overrides: Partial<StateDto> = {}): StateDto => ({
  epoch: E, atSeq: 2, bots: [], rooms: [{ id: 'r1', name: 'R1', memberCount: 0, replyMode: 'mentions', unread: 0, postCount: 0, lastSeq: 0 }], posts: [], items: [], turns: [], ...overrides,
})
const dispatchChanged = (seq: number, id: string): SseEventDto => ({ type: 'change', epoch: E, seq, kind: 'dispatch', id })

test('a fresh state holds one frozen empty dispatch list; a snapshot without a room leaves the list alone', () => {
  assert.equal(initialClientState.dispatches, NO_DISPATCHES)
  const withRoom = applySnapshot(initialClientState, snapshot({ dispatches: [dispatch('d1', 'running')] }), 'r1')
  assert.deepEqual(withRoom.dispatches.map((entry) => entry.id), ['d1'])
  assert.equal(selectWorkerRunning(withRoom, 'b1'), true)
  const global = applySnapshot(withRoom, snapshot(), undefined)
  assert.equal(global.dispatches, withRoom.dispatches, 'the global snapshot carries no dispatches: the list is kept')
})

test('a dispatch change marks the record dirty; its resource page upserts it for the selected room only', () => {
  let state = applySnapshot(initialClientState, snapshot({ dispatches: [dispatch('d1', 'running')] }), 'r1')
  state = applyEvent(state, dispatchChanged(3, 'd1'))
  assert.ok(state.dirty.has('dispatch:d1'))
  state = applyResource(state, { kind: 'dispatch', dispatch: dispatch('d1', 'succeeded') })
  assert.equal(state.dirty.has('dispatch:d1'), false)
  assert.equal(selectWorkerRunning(state, 'b1'), false, 'the finished worker no longer lights the bot')
  state = applyResource(state, { kind: 'dispatch', dispatch: dispatch('d2', 'running', 'r2') })
  assert.deepEqual(state.dispatches.map((entry) => entry.id), ['d1'], "another room's dispatch is not held")
  state = applyResource(state, { kind: 'dispatch', dispatch: dispatch('d3', 'running') })
  assert.deepEqual(state.dispatches.map((entry) => entry.id), ['d1', 'd3'])
  assert.equal(selectWorkerRunning(state, 'b1'), true)
})
