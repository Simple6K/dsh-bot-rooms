/**
 * client/shell/botLight: the one answer behind a bot row's light and the Bots tab's summary dot — the
 * priority order (waiting > workerRunning > thinking > error > idle), `error` following only the
 * bot's newest turn, and the summary taking the most urgent light over every bot.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { botLight, botsLight, LIGHT_STATE } from '../../client/shell/botLight.ts'
import { initialClientState, type ClientState } from '../../client/store/state.ts'
import type { BotDto, DispatchDto, PostDto, TurnBoardEntryDto } from '../../shared/protocol/dto.ts'

const bot = (id: string): BotDto => ({ id, name: id, avatarColor: '#000', homeDir: `/homes/${id}`, workingDirs: [], agent: { kind: 'dsh-agent' }, paused: false })
const turn = (botId: string, state: TurnBoardEntryDto['state'], updatedAt: number): TurnBoardEntryDto => ({ operationId: `op-${botId}-${String(updatedAt)}`, roomId: 'r1', botId, state, since: 1, updatedAt })
const dispatch = (botId: string, state: DispatchDto['state']): DispatchDto => ({ id: `d-${botId}`, roomId: 'r1', botId, repo: '/repo', task: 't', branch: 'b', worktreePath: '/w', baseCommit: '0123', state, worker: {}, startedAt: 1 })
const cardPost = (botId: string, card: PostDto['card']): PostDto => ({ id: `p-${botId}-${card?.type}-${card?.state}`, roomId: 'r1', seq: 1, author: { kind: 'bot', botId, name: botId }, kind: 'message', text: '', createdAt: 1, card })

function stateWith(partial: Partial<ClientState>): ClientState {
  return { ...initialClientState, ...partial }
}

test('an idle bot: no card, no dispatch, no turn', () => {
  assert.equal(botLight(stateWith({}), 'b1'), 'idle')
})

test('a pending approval or an open question of the bot waits, above every other light', () => {
  const approval = cardPost('b1', { type: 'approval', state: 'pending', toolName: 'sh' })
  const question = cardPost('b1', { type: 'question', state: 'open', title: 'q', questions: [{ prompt: '?', options: ['a'] }] })
  const running = stateWith({ turns: new Map([['t', turn('b1', 'delivered', 5)]]), dispatches: [dispatch('b1', 'running')] })
  assert.equal(botLight({ ...running, posts: new Map([['r1', [approval]]]) }, 'b1'), 'waiting')
  assert.equal(botLight({ ...running, posts: new Map([['r1', [question]]]) }, 'b1'), 'waiting')
  const otherBot = cardPost('b2', { type: 'approval', state: 'pending', toolName: 'sh' })
  assert.equal(botLight({ ...running, posts: new Map([['r1', [otherBot]]]) }, 'b1'), 'workerRunning', "another bot's card does not count")
})

test('a resolved card does not wait', () => {
  const allowed = cardPost('b1', { type: 'approval', state: 'allowed', toolName: 'sh' })
  const answered = cardPost('b1', { type: 'question', state: 'answered', title: 'q', questions: [{ prompt: '?', options: ['a'] }], answer: ['a'] })
  assert.equal(botLight(stateWith({ posts: new Map([['r1', [allowed, answered]]]) }), 'b1'), 'idle')
})

test('a running dispatch of the bot, then a reserved or delivered turn, then error, then idle — in that order', () => {
  const dispatches = [dispatch('b1', 'running')]
  assert.equal(botLight(stateWith({ dispatches, turns: new Map([['t', turn('b1', 'failed', 9)]]) }), 'b1'), 'workerRunning')
  assert.equal(botLight(stateWith({ dispatches: [dispatch('b1', 'succeeded')], turns: new Map([['t', turn('b1', 'reserved', 9)]]) }), 'b1'), 'thinking')
  assert.equal(botLight(stateWith({ turns: new Map([['t', turn('b1', 'unknown', 9)]]) }), 'b1'), 'error')
  assert.equal(botLight(stateWith({ turns: new Map([['t', turn('b2', 'failed', 9)]]) }), 'b1'), 'idle', "another bot's turn does not count")
})

test('error follows the newest turn only: a failure followed by an answer is idle; an answer followed by a failure is error', () => {
  const recovered = new Map([['a', turn('b1', 'failed', 1)], ['b', turn('b1', 'done', 2)]])
  assert.equal(botLight(stateWith({ turns: recovered }), 'b1'), 'idle')
  const failedLate = new Map([['a', turn('b1', 'done', 1)], ['b', turn('b1', 'failed', 2)]])
  assert.equal(botLight(stateWith({ turns: failedLate }), 'b1'), 'error')
})

test('botsLight: the most urgent light over every bot; idle without bots', () => {
  const bots = [bot('b1'), bot('b2'), bot('b3')]
  assert.equal(botsLight(stateWith({ bots })), 'idle')
  assert.equal(botsLight(stateWith({})), 'idle')
  const errorAndBusy = stateWith({ bots, turns: new Map([['a', turn('b1', 'failed', 1)], ['b', turn('b2', 'delivered', 1)]]) })
  assert.equal(botsLight(errorAndBusy), 'thinking')
  const waiting = { ...errorAndBusy, posts: new Map([['r1', [cardPost('b3', { type: 'approval', state: 'pending', toolName: 'sh' })]]]) }
  assert.equal(botsLight(waiting), 'waiting')
  assert.equal(botsLight({ ...errorAndBusy, dispatches: [dispatch('b3', 'running')] }), 'workerRunning')
})

test('LIGHT_STATE maps every light to its documented StateDot state', () => {
  assert.deepEqual({ ...LIGHT_STATE }, {
    waiting: 'warning',
    workerRunning: 'done',
    thinking: 'ongoing',
    error: 'error',
    idle: 'idle',
  })
})
