/**
 * Design 009 K6 / K10: the command a system post's button sends and the button's text, chosen by `notice.kind` —
 * never by the prose (C-9). Pure so the choice is testable without a DOM (Node loads no `.tsx` here, and the
 * primitives need `window`); `Stream.tsx` `SystemPost` only runs what this decides.
 */
import type { PostDto, SystemNoticeDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsLocaleKey } from '../locale.ts'
import type { CommandInput } from '../store/controller.ts'

/** The button text (dictionary keys); the three kinds that carry a command. */
export type NoticeLabelKey = Extract<BotRoomsLocaleKey, 'stream.retryHandoff' | 'stream.resend' | 'stream.retry'>

export interface NoticeAction {
  readonly command: CommandInput
  readonly labelKey: NoticeLabelKey
  /** The toast once the host accepted the command. */
  readonly doneKey: 'toast.handoffRetrySent' | 'toast.resendSent' | 'toast.retrySent'
}

/** `undefined` for the receipt-only kinds and for a post without a notice (nothing to click). */
export function noticeLabelKeyOf(notice: SystemNoticeDto | undefined): NoticeLabelKey | undefined {
  switch (notice?.kind) {
    case 'handoff-incomplete': return 'stream.retryHandoff'
    case 'mail-failed': return 'stream.resend'
    case 'turn-failed': return 'stream.retry'
    default: return undefined
  }
}

/**
 * `undefined` = no button. `retryable` is the clear-point gate (design 004 F13): the host refuses `turn.retry` and
 * `handoff.retry` for a pre-clear post, so those buttons go; 「重发」 is not a turn retry and stays. A `targetGone`
 * receipt means the failed turn's bot is deleted, so `turn.retry` must be refused (BotNotFound): no button either.
 */
export function noticeActionOf(notice: SystemNoticeDto | undefined, retryable: boolean): NoticeAction | undefined {
  if (notice === undefined) return undefined
  switch (notice.kind) {
    case 'handoff-incomplete':
      return retryable
        ? { command: { type: 'handoff.retry', turnOpId: notice.turnOpId }, labelKey: 'stream.retryHandoff', doneKey: 'toast.handoffRetrySent' }
        : undefined
    case 'mail-failed':
      return { command: { type: 'item.resend', itemId: notice.itemId, eventId: notice.eventId }, labelKey: 'stream.resend', doneKey: 'toast.resendSent' }
    case 'turn-failed':
      return retryable && notice.receipt?.state !== 'targetGone'
        ? { command: { type: 'turn.retry', operationId: notice.turnOpId }, labelKey: 'stream.retry', doneKey: 'toast.retrySent' }
        : undefined
    default:
      return undefined
  }
}

/**
 * Design 004 F13 / #2: the clear-point gate of a system post's notice buttons. The host refuses a retry at or under
 * the current clear point by the seq of the post the turn was triggered through (`triggerSeqOf`), never by the
 * notice post's own seq — the notice always lands after the point. `triggerSeq` is that anchor, computed by the
 * host on the wire; absent (a wake, a card-less dispatch, an older host) falls back to the notice's own seq, the
 * gate before #2. Absent clear point: nothing is gated.
 */
export function noticeRetryableOf(post: Pick<PostDto, 'seq' | 'notice'>, clearSeq: number | undefined): boolean {
  if (clearSeq === undefined) return true
  const notice = post.notice
  const triggerSeq = notice?.kind === 'handoff-incomplete' || notice?.kind === 'turn-failed' ? notice.triggerSeq : undefined
  return (triggerSeq ?? post.seq) > clearSeq
}
