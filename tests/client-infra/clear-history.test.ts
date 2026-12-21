/**
 * client/panel/clearHistory: the confirm layer's command path (design 004 K2 / K8) — a cleared room toasts
 * its name, a room the store dropped meanwhile (RoomNotFound, F1 — "already gone", the store's business)
 * toasts nothing, any other refusal toasts its sentence and resolves to false. Mirrors remove.test.ts.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { runClearHistory } from '../../client/panel/clearHistory.ts'
import { refusalText } from '../../client/panel/refusal.ts'
import type { ClientStore } from '../../client/store/controller.ts'
import type { RoomSummaryDto } from '../../shared/protocol/dto.ts'
import { initialClientState } from '../../client/store/state.ts'
import { TransportError } from '../../client/transport/http.ts'
import type { Toast } from '../../client/panel/toast.tsx'

const t = (key: string, params?: Record<string, unknown>): string => (params === undefined ? key : `${key} ${JSON.stringify(params)}`)

const summary = (id: string): { readonly id: string; readonly name: string; readonly memberCount: number; readonly replyMode: 'all'; readonly unread: number; readonly postCount: number; readonly lastSeq: number } =>
  ({ id, name: id.toUpperCase(), memberCount: 1, replyMode: 'all', unread: 0, postCount: 0, lastSeq: 0 })

/** A store whose `clearHistory` succeeds; `rooms` is what its snapshot lists afterwards (the 404 path drops the room). */
function fakeStore(rooms: readonly RoomSummaryDto[], fail?: Error | undefined): { readonly store: ClientStore; readonly asked: string[] } {
  const asked: string[] = []
  const state = { ...initialClientState, rooms }
  const store = {
    clearHistory: async (roomId: string) => { asked.push(`clear:${roomId}`); if (fail !== undefined) throw fail },
    getSnapshot: () => state,
  } as unknown as ClientStore
  return { store, asked }
}

test('runClearHistory: a cleared room toasts its name as a success and resolves to true', async () => {
  const { store, asked } = fakeStore([summary('r1')])
  const toasts: Toast[] = []
  const notify = (text: string, kind?: 'info' | 'error' | 'success'): void => { toasts.push({ id: toasts.length, kind: kind ?? 'info', text }) }
  assert.equal(await runClearHistory(store, notify, { id: 'r1', name: '开发组' }, t), true)
  assert.deepEqual(asked, ['clear:r1'])
  assert.deepEqual(toasts.map((toast) => [toast.kind, toast.text]), [['success', 'toast.historyCleared {"name":"开发组"}']])
})

test('runClearHistory: a room the store dropped (RoomNotFound, F1 — deleted elsewhere) toasts nothing and resolves to true', async () => {
  const { store, asked } = fakeStore([summary('r2')])
  const toasts: Toast[] = []
  const notify = (text: string, kind?: 'info' | 'error' | 'success'): void => { toasts.push({ id: toasts.length, kind: kind ?? 'info', text }) }
  assert.equal(await runClearHistory(store, notify, { id: 'r1', name: '开发组' }, t), true)
  assert.deepEqual(asked, ['clear:r1'], 'the command was sent; the store swallowed the 404 and dropped the room')
  assert.deepEqual(toasts, [], 'nothing to report: there is no room whose history was cleared')
})

test('runClearHistory: a refusal toasts its sentence and resolves to false; the host text still reaches the console', async () => {
  const warned: string[] = []
  const original = console.warn
  console.warn = (message: string) => { warned.push(message) }
  try {
    const toasts: Toast[] = []
    const notify = (text: string, kind?: 'info' | 'error' | 'success'): void => { toasts.push({ id: toasts.length, kind: kind ?? 'info', text }) }
    const { store } = fakeStore([summary('r1')], new TransportError(503, 'storageUnavailable'))
    assert.equal(await runClearHistory(store, notify, { id: 'r1', name: 'R' }, t), false)
    assert.equal(toasts[0]?.text, refusalText(new TransportError(503, 'storageUnavailable'), t))
    assert.equal(toasts[0]?.kind, 'error')
    assert.equal(warned.length, 1)
    assert.match(warned[0] ?? '', /bot-rooms\.ui\.reject/u)
  } finally {
    console.warn = original
  }
})
