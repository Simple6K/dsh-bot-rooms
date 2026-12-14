/**
 * client/panel/remove: the confirm layer's command path (design 002) — a success toasts the name,
 * `BotInRoom` toasts the rooms the host named, any other refusal toasts its sentence and resolves
 * to false. The "already deleted" case is the store's (store-controller.test.ts) and reads as a success here.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { runRemove } from '../../client/panel/remove.ts'
import { refusalText } from '../../client/panel/refusal.ts'
import type { ClientStore } from '../../client/store/controller.ts'
import { TransportError } from '../../client/transport/http.ts'
import type { Toast } from '../../client/panel/toast.tsx'

const t = (key: string, params?: Record<string, unknown>): string => (params === undefined ? key : `${key} ${JSON.stringify(params)}`)

function fakeStore(fail: Error | undefined): { readonly store: ClientStore; readonly asked: string[] } {
  const asked: string[] = []
  const store = {
    removeRoom: async (roomId: string) => { asked.push(`room:${roomId}`); if (fail !== undefined) throw fail },
    removeBot: async (botId: string) => { asked.push(`bot:${botId}`); if (fail !== undefined) throw fail },
  } as unknown as ClientStore
  return { store, asked }
}

test('runRemove: a deleted room / bot toasts its name as a success', async () => {
  const { store, asked } = fakeStore(undefined)
  const toasts: Toast[] = []
  const notify = (text: string, kind?: 'info' | 'error' | 'success'): void => { toasts.push({ id: toasts.length, kind: kind ?? 'info', text }) }
  assert.equal(await runRemove(store, notify, { kind: 'room', id: 'r1', name: '开发组' }, t), true)
  assert.equal(await runRemove(store, notify, { kind: 'bot', id: 'b1', name: 'Ada' }, t), true)
  assert.deepEqual(asked, ['room:r1', 'bot:b1'])
  assert.deepEqual(toasts.map((toast) => [toast.kind, toast.text]), [['success', 'toast.roomRemoved {"name":"开发组"}'], ['success', 'toast.botRemoved {"name":"Ada"}']])
})

test('runRemove: a refusal toasts its sentence (BotInRoom names the rooms) and resolves to false', async () => {
  const warned: string[] = []
  const original = console.warn
  console.warn = (message: string) => { warned.push(message) }
  try {
    const { store } = fakeStore(new TransportError(409, 'BotInRoom', 'BotInRoom: b1: 开发组、闲聊'))
    const toasts: Toast[] = []
    const notify = (text: string, kind?: 'info' | 'error' | 'success'): void => { toasts.push({ id: toasts.length, kind: kind ?? 'info', text }) }
    assert.equal(await runRemove(store, notify, { kind: 'bot', id: 'b1', name: 'Ada' }, t), false)
    assert.deepEqual(toasts.map((toast) => [toast.kind, toast.text]), [['error', 'error.BotInRoom {"rooms":"开发组、闲聊"}']])
    assert.equal(warned.length, 1, 'the host text still reaches the console')
    const { store: down } = fakeStore(new TransportError(503, 'storageUnavailable'))
    toasts.length = 0
    assert.equal(await runRemove(down, notify, { kind: 'room', id: 'r1', name: 'R' }, t), false)
    assert.equal(toasts[0]?.text, refusalText(new TransportError(503, 'storageUnavailable'), t))
  } finally {
    console.warn = original
  }
})
