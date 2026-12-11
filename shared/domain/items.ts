/**
 * Work items (design I6 / I7; Orca src/shared/bots/bot-items.ts, bot-items-tables.ts:165-336,
 * bot-item-close-guard.ts:191-218, bot-item-ask.ts:11-157, bot-item-owed-mail.ts). Pure rules only:
 * the items module owns the events and the pump.
 */
import { LIMITS } from '../protocol/limits.ts'
import type {
  AskValidation, BotItem, CloseGuardResult, ItemActor, ItemMail, ItemQuestion, ItemStatus, ItemTransitionResult, MailAttempt,
  OpenWork, WorkerDoneInput, WorkerDoneValidation
} from './types.ts'
import { ITEM_OPEN_STATUSES, ITEM_STATUSES } from './types.ts'

/** The four open statuses; the two closed ones are terminal until someone reopens the item. */
export function isOpenItem(status: ItemStatus): boolean {
  return (ITEM_OPEN_STATUSES as readonly ItemStatus[]).includes(status)
}

const REOPEN_STATUSES: readonly ItemStatus[] = ['planned', 'working']

/**
 * Who may move an item to `to`. Humans move freely. A bot moves only its own open item, and may
 * reopen a closed one only to planned / working, never one its human canceled (I7). Closing is
 * additionally gated by `closeGuard` at the caller.
 */
export function itemTransition(from: ItemStatus, to: ItemStatus, actor: ItemActor, item?: Pick<BotItem, 'ownerId' | 'closedBy'> | undefined): ItemTransitionResult {
  if (!(ITEM_STATUSES as readonly ItemStatus[]).includes(to)) {
    return { ok: false, code: 'InvalidTransition' }
  }
  if (actor.kind !== 'bot') {
    return { ok: true }
  }
  if (item === undefined || item.ownerId !== actor.botId) {
    return { ok: false, code: 'NotOwner' }
  }
  if (isOpenItem(from)) {
    return { ok: true }
  }
  if (!REOPEN_STATUSES.includes(to)) {
    return { ok: false, code: 'ItemClosed' }
  }
  if (from === 'canceled' && item.closedBy?.kind !== 'bot') {
    return { ok: false, code: 'ItemClosed' }
  }
  return { ok: true }
}

/**
 * Closing is refused while a worker may still be running (Orca item_has_open_work). Only the live
 * dispatch state counts; a link's cached state is not evidence. A human may force past it upstream.
 */
export function closeGuard(_item: Pick<BotItem, 'status' | 'links'>, openWork: OpenWork): CloseGuardResult {
  const blockers = openWork.workers.map((worker) => `dispatch:${worker.dispatchId} (${worker.state})`)
  return blockers.length === 0 ? { ok: true } : { ok: false, code: 'ItemHasOpenWork', blockers }
}

const WORKER_OUTCOMES = ['succeeded', 'failed'] as const

/**
 * `worker_done` payload (Orca legacy validation): an outcome, when given, must be exactly
 * succeeded or failed; when absent it is read off the subject.
 */
export function validateWorkerDone({ outcome, subject }: WorkerDoneInput): WorkerDoneValidation {
  if (outcome !== undefined) {
    return (WORKER_OUTCOMES as readonly string[]).includes(outcome) ? { ok: true, outcome: outcome as (typeof WORKER_OUTCOMES)[number] } : { ok: false, code: 'InvalidOutcome' }
  }
  const normalized = subject.trim()
  return { ok: true, outcome: normalized === 'Failed' || normalized.startsWith('Failed:') ? 'failed' : 'succeeded' }
}

/**
 * An ask (Orca BotItemAskSchema): 1–5 questions with distinct prompts, each ≤ 8 options with
 * distinct labels, and a recommended index that points at one of its options.
 */
export function validateAsk(questions: readonly ItemQuestion[]): AskValidation {
  if (questions.length < 1 || questions.length > LIMITS.askQuestionsMax) {
    return { ok: false, code: 'InvalidAsk', message: `An ask takes 1 to ${LIMITS.askQuestionsMax} questions.` }
  }
  const prompts = questions.map((question) => question.prompt.trim())
  if (new Set(prompts).size !== prompts.length || prompts.some((prompt) => prompt.length === 0)) {
    return { ok: false, code: 'InvalidAsk', message: 'Each question needs its own non-empty prompt.' }
  }
  for (const question of questions) {
    if (question.options.length > LIMITS.askOptionsMax) {
      return { ok: false, code: 'InvalidAsk', message: `A question takes up to ${LIMITS.askOptionsMax} options.` }
    }
    const labels = question.options.map((option) => option.trim())
    if (new Set(labels).size !== labels.length || labels.some((label) => label.length === 0)) {
      return { ok: false, code: 'InvalidAsk', message: 'Each option of a question needs its own non-empty label.' }
    }
    const recommended = question.recommended
    if (recommended !== undefined && (!Number.isInteger(recommended) || recommended < 0 || recommended >= question.options.length)) {
      return { ok: false, code: 'InvalidAsk', message: 'The recommended option is not one of its options.' }
    }
  }
  return { ok: true }
}

/** The ask as the question card's text (Orca botItemAskText): context, then each question and its options. */
export function askText(context: string | undefined, questions: readonly ItemQuestion[]): string {
  const decisions = questions.map((question, index) => {
    const head = questions.length > 1 ? `${index + 1}. ${question.prompt}` : question.prompt
    const options = question.options.map((option, at) => `   - ${option}${question.recommended === at ? ' (recommended)' : ''}`)
    return [head, ...options].join('\n')
  })
  return [context?.trim(), ...decisions].filter(Boolean).join('\n\n')
}

/** What a quick reply posts (Orca botItemQuickReplyText): the label, or with several questions which one it answers. */
export function quickReplyText(questions: readonly ItemQuestion[], questionIndex: number, label: string): string {
  const question = questions[questionIndex]
  if (question === undefined) {
    throw new Error(`quickReplyText: no question ${questionIndex}`)
  }
  return questions.length > 1 ? `${question.prompt.split('\n').find((line) => line.trim().length > 0) ?? question.prompt} → ${label}` : label
}

export type AnswerEntriesResult =
  | { readonly ok: true; readonly entries: readonly string[] }
  | { readonly ok: false; readonly code: 'MissingChoice' | 'UnknownOption'; readonly questionIndex: number }

/**
 * What the question card submits as `item.answer.answers`: exactly one entry per question, in
 * question order (the protocol's bound is the question bound). Choices are kept in option order; a
 * single-choice question yields its label, a multi-choice question its labels joined by 「、」, and
 * with several questions `quickReplyText` names the question (C: one flat list used to blur which
 * answer belonged to which question). Every question needs a choice — an unanswered one is a
 * `MissingChoice` the card shows before anything is sent, never an empty entry on the wire.
 */
export function answerEntries(
  questions: readonly Pick<ItemQuestion, 'prompt' | 'options'>[],
  choices: readonly (readonly string[] | undefined)[],
): AnswerEntriesResult {
  for (let index = 0; index < questions.length; index += 1) {
    const picked = choices[index]
    if (picked === undefined || picked.length === 0) return { ok: false, code: 'MissingChoice', questionIndex: index }
    if (picked.some((label) => !questions[index]!.options.includes(label))) return { ok: false, code: 'UnknownOption', questionIndex: index }
  }
  const entries = questions.map((question, index) => {
    const picked = choices[index] ?? []
    const labels = question.options.filter((option) => picked.includes(option)).join('、')
    return questions.length > 1 ? `${question.prompt.split('\n').find((line) => line.trim().length > 0) ?? question.prompt} → ${labels}` : labels
  })
  return { ok: true, entries }
}

/** The mail mark of an event that should wake the item's owner (design 4.1 工单唤醒链). */
export function owedMail(now: number): ItemMail {
  return { state: 'owed', attempts: 0, nextAt: now }
}

/**
 * After a failed enqueue or a failed `reserve`: stay owed with the next backoff slot (30 / 60 /
 * 120 s, then 120 s again) until the cap, then give up (F26 / F32).
 */
export function nextMailAttempt(prev: ItemMail, now: number): MailAttempt {
  const attempts = prev.attempts + 1
  if (attempts >= LIMITS.mailRetryMax) {
    return { state: 'failed', attempts, nextAt: undefined }
  }
  const delay = LIMITS.mailBackoffMs[Math.min(attempts - 1, LIMITS.mailBackoffMs.length - 1)]
  if (delay === undefined) {
    throw new Error('LIMITS.mailBackoffMs must hold at least one delay')
  }
  return { state: 'owed', attempts, nextAt: now + delay }
}
