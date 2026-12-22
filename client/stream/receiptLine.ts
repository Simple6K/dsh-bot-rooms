/**
 * Design 009 K10 / DW11: the result line of a failure notice — what became of telling the direct dispatcher —
 * rendered from `receipt.state` alone, never from the prose (C-9). Both links share it: a hand-off failure post
 * (`turn-failed` / `turn-cancelled`) shows it under the notice text, and a worker's receipt line (`worker-failed`,
 * nested into its progress card) appends it to the line. Pure so the mapping is testable without a DOM.
 */
import type { ReceiptDto, SystemNoticeDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsLocaleKey } from '../locale.ts'

/** One sentence per receipt state (the dictionary keys), so a missing translation is a compile error. */
export type ReceiptLineKey = Extract<BotRoomsLocaleKey, `stream.receipt.${string}`>

export interface ReceiptLine {
  readonly key: ReceiptLineKey
  readonly params: Readonly<Record<string, string>>
}

/** The receipt a notice carries; `undefined` for the two command kinds and for a `turn-failed` that owed no receipt. */
export function noticeReceiptOf(notice: SystemNoticeDto | undefined): ReceiptDto | undefined {
  if (notice === undefined || notice.kind === 'handoff-incomplete' || notice.kind === 'mail-failed') return undefined
  return notice.receipt
}

/**
 * An empty `botName` is F18 (the hand-off mail is gone, so nothing names the asker): the line then omits the name and
 * the 「可直接 @A 告知」 tail. Only `failed` reaches that state — every other state is decided with the mail in hand
 * and carries the asker's name — so only it has a nameless sentence.
 */
export function receiptLineOf(receipt: ReceiptDto): ReceiptLine {
  const name = receipt.botName
  const target = receipt.targetName ?? ''
  const detail = receipt.detail ?? ''
  switch (receipt.state) {
    case 'notified': return { key: 'stream.receipt.notified', params: { name } }
    case 'absent': return { key: 'stream.receipt.absent', params: { name } }
    case 'declined': return { key: 'stream.receipt.declined', params: { name, target } }
    case 'failed':
      return name === ''
        ? { key: 'stream.receipt.failedUnnamed', params: { detail } }
        : { key: 'stream.receipt.failed', params: { name, detail } }
    case 'targetGone': return { key: 'stream.receipt.targetGone', params: { name, target } }
  }
}
