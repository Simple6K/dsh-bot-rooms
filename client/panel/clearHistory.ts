/**
 * Clearing a room's chat history (design 004 K2 / K8): the confirm layer calls this once the person pressed
 * the red 「清空」. Nothing is patched here — the clear point arrives with the `kind='room'` refetch the
 * rooms-row write dirtied (C5 → C6). "Already deleted elsewhere" (RoomNotFound, F1) is the store's: it drops
 * the room silently (`controller.clearHistory`), and this runner then says nothing either — there is no
 * room left whose history was cleared. Every other refusal (503, F9 / F10) becomes a toast (`refusalText`).
 * Never retried (F22, the same as every command).
 */
import type { BotRoomsTranslate } from '../locale.ts'
import { describe, type ClientStore } from '../store/controller.ts'
import { refusalText } from './refusal.ts'
import type { ToastApi } from './toast.tsx'

export interface ClearHistoryTarget {
  readonly id: string
  readonly name: string
}

/** Sends `room.clearHistory` and toasts the outcome; resolves to whether the command went through (now, or the room was already gone). */
export async function runClearHistory(store: ClientStore, notify: ToastApi['notify'], target: ClearHistoryTarget, t: BotRoomsTranslate): Promise<boolean> {
  try {
    await store.clearHistory(target.id)
    // The store dropped the room (RoomNotFound): the clear has nothing to report.
    if (!store.getSnapshot().rooms.some((room) => room.id === target.id)) return true
    notify(t('toast.historyCleared', { name: target.name }), 'success')
    return true
  } catch (error) {
    notify(refusalText(error, t), 'error')
    console.warn(`bot-rooms.ui.reject: ${describe(error)}`)
    return false
  }
}
