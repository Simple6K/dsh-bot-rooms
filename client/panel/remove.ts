/**
 * Deleting a room or a bot (design 002 §5 客户端, §6 失败路径): the confirm layer calls this once the
 * person pressed the red button. The store swallows "already deleted" (RoomNotFound / BotNotFound)
 * and drops the record itself; every other refusal becomes a toast (`refusalText` — `BotInRoom`
 * names the rooms). Never retried (F22, the same as every command).
 */
import type { BotRoomsTranslate } from '../locale.ts'
import { describe, type ClientStore } from '../store/controller.ts'
import { refusalText } from './refusal.ts'
import type { ToastApi } from './toast.tsx'

export type RemoveTarget =
  | { readonly kind: 'room'; readonly id: string; readonly name: string }
  | { readonly kind: 'bot'; readonly id: string; readonly name: string }

/** Sends the removal and toasts the outcome; resolves to whether the record is gone (deleted now or already). */
export async function runRemove(store: ClientStore, notify: ToastApi['notify'], target: RemoveTarget, t: BotRoomsTranslate): Promise<boolean> {
  try {
    if (target.kind === 'room') await store.removeRoom(target.id)
    else await store.removeBot(target.id)
    notify(target.kind === 'room' ? t('toast.roomRemoved', { name: target.name }) : t('toast.botRemoved', { name: target.name }), 'success')
    return true
  } catch (error) {
    notify(refusalText(error, t), 'error')
    console.warn(`bot-rooms.ui.reject: ${describe(error)}`)
    return false
  }
}
