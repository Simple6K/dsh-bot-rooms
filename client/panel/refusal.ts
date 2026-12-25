/**
 * `bot-rooms.ui.reject` (S3 / F22): the toast for a refused command names the refusal in the UI
 * language instead of the host's `Code: detail` (known issue in REPORT §4). The host's text is still
 * logged by the caller. Codes with a sentence of their own never quote the detail; `invalidRequest`
 * and codes without a sentence do, with the `Code: ` prefix stripped.
 */
import { isErrorCode, type ErrorCode } from '../../shared/protocol/errors.ts'
import type { BotRoomsLocaleKey, BotRoomsTranslate } from '../locale.ts'
import { TransportError } from '../transport/http.ts'

/** Refusals a person can cause from this UI; a code missing here falls back to `error.host`. */
const SENTENCE = {
  MentionInvalid: 'error.MentionInvalid',
  MentionAmbiguous: 'error.MentionAmbiguous',
  GlobalTurnQueueFull: 'error.GlobalTurnQueueFull',
  RoomQueueFull: 'error.RoomQueueFull',
  NotMember: 'error.NotMember',
  RoomFull: 'error.RoomFull',
  NameTaken: 'error.NameTaken',
  RoomNameTaken: 'error.RoomNameTaken',
  TooManyBots: 'error.TooManyBots',
  TooManyRooms: 'error.TooManyRooms',
  ItemNotFound: 'error.ItemNotFound',
  AskClosed: 'error.AskClosed',
  UnknownApproval: 'error.UnknownApproval',
  AlreadyResolved: 'error.AlreadyResolved',
  AlreadyDecided: 'error.AlreadyDecided',
  TurnNotFound: 'error.TurnNotFound',
  // Design 002: a command aimed at a room / bot another client deleted meanwhile.
  RoomNotFound: 'error.RoomNotFound',
  BotNotFound: 'error.BotNotFound',
  storageUnavailable: 'error.storageUnavailable',
  BackendUnavailable: 'error.BackendUnavailable',
  // Design 010: the chain reached its round limit — the sentence names the way forward (「开一个新任务」), the detail's numbers do not matter.
  FollowUpLimit: 'error.FollowUpLimit',
} as const satisfies Partial<Record<ErrorCode, BotRoomsLocaleKey>>

const SENTENCE_KEYS: Partial<Record<ErrorCode, BotRoomsLocaleKey>> = SENTENCE

/** The host's detail: `BotRoomsError.message` is `Code: detail`; a body without the prefix is used as is. */
export function hostDetail(error: TransportError): string {
  const prefix = error.code === undefined ? '' : `${error.code}: `
  return prefix !== '' && error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message
}

/**
 * Design 002 B1: the host's `BotInRoom` detail is `<botId>: <房间名、房间名>` (host/bots remove).
 * The toast names the rooms only; a detail of another shape is shown as it is.
 */
export function inRoomNames(error: TransportError): string {
  const detail = hostDetail(error)
  const at = detail.indexOf(': ')
  return at > 0 ? detail.slice(at + 2) : detail
}

export function refusalText(error: unknown, t: BotRoomsTranslate): string {
  if (!(error instanceof TransportError) || error.code === undefined || !isErrorCode(error.code)) {
    return error instanceof Error ? error.message : String(error)
  }
  if (error.code === 'BotInRoom') return t('error.BotInRoom', { rooms: inRoomNames(error) })
  const key = SENTENCE_KEYS[error.code]
  if (key !== undefined) return t(key)
  const detail = hostDetail(error)
  return error.code === 'invalidRequest'
    ? t('error.invalidRequest', { detail })
    : t('error.host', { code: error.code, detail })
}
