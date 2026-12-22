/**
 * Design 009 DW5 / DW10: the worker-failure receipt post — the one place its text and notice are made — and the one-line
 * form of a `failed` receipt's detail (both links). The rooms executor appends the post after the receipt turn is
 * reserved, so `receipt.state` is already true when the post lands; the result line itself is rendered by the client
 * from `receipt` (C-9), never parsed from `text`.
 */
import { LIMITS } from '../protocol/limits.ts'
import { cutTailAtCodeUnits } from './catchUp.ts'
import type { Receipt, SystemNotice } from './types.ts'

export type WorkerFailedNotice = Extract<SystemNotice, { readonly kind: 'worker-failed' }>

export type WorkerReceiptOutcome = 'failed' | 'cancelled' | 'unknown'

const OUTCOME_WORD: Readonly<Record<WorkerReceiptOutcome, string>> = {
  failed: '失败',
  cancelled: '已取消',
  unknown: '状态未知（无回报）',
}

/**
 * What a `failed` receipt names its failure by on the card (`Receipt.detail`: one line): the caller passes the code of a
 * BotRoomsError or `String(error)`; a driver / zod message may be long and multi-line, and the post is persisted, so it is
 * whitespace-collapsed and cut to `handoffReceiptReasonMax`. The raw error is the log's.
 */
export function receiptDetailOf(text: string): string {
  return cutTailAtCodeUnits(text.replace(/\s+/gu, ' ').trim(), LIMITS.handoffReceiptReasonMax)
}

/** `dispatchId` rides on the notice (the client nests the post into the worker card of that dispatch); the task is cut to `itemTitleMax`, the reason to `handoffReceiptReasonMax`. */
export function workerReceiptPost(
  outcome: WorkerReceiptOutcome,
  task: string,
  reason: string,
  receipt: Receipt,
  dispatchId: string,
): { readonly text: string; readonly notice: WorkerFailedNotice } {
  return {
    text: `派工「${cutTailAtCodeUnits(task, LIMITS.itemTitleMax)}」${OUTCOME_WORD[outcome]}：${cutTailAtCodeUnits(reason, LIMITS.handoffReceiptReasonMax)}`,
    notice: { kind: 'worker-failed', dispatchId, receipt },
  }
}
