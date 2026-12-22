/**
 * Cards in the stream (decision 6, design 4.5): approval (allow / reject, optional 「总是允许」),
 * question (choices are kept per question: a single-choice question holds exactly one — clicking
 * another option replaces it — a multi-choice question toggles, bounded by its own options; the
 * submit is one entry per question through `answerEntries`) and worker progress (steps). Every
 * decision is one command; the card's state changes arrive through the post's SSE invalidation.
 *
 * S2: a question card with a `callId` and no item belongs to a turn (a ccb-dev / claude-code
 * AskUserQuestion): it answers through `item.answer {postId, choices}` — the raw picks per question,
 * so the agent gets the labels unmunged — and it can be dismissed (`reject`), which denies the ask.
 * Option descriptions and the header are shown when the agent sent them; everything is text, never HTML.
 */
import { useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { answerEntries } from '../../shared/domain/index.ts'
import type { PostDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientStore } from '../store/react.tsx'
import { runCommand } from '../panel/CreateForms.tsx'
import { noticeReceiptOf, receiptLineOf } from '../stream/receiptLine.ts'
import { useToast } from '../panel/toast.tsx'

export function ApprovalCard(props: {
  readonly post: PostDto
  readonly t: BotRoomsTranslate
  /** `worker`: a worker's permission request, rendered inside that dispatch's progress card (same look, its own title). */
  readonly variant?: 'turn' | 'worker'
}): ReactNode {
  const card = props.post.card
  const store = useClientStore()
  const { notify } = useToast()
  const [always, setAlways] = useState(false)
  if (card === undefined || card.type !== 'approval') return null
  const worker = props.variant === 'worker'
  const decide = async (decision: 'allow' | 'reject'): Promise<void> => {
    if (card.callId === undefined) return
    await runCommand(store, notify, { type: 'approval.decide', callId: card.callId, decision, alwaysAllow: decision === 'allow' ? always : undefined }, props.t, props.t('toast.decisionSent'))
  }
  const stateLabel: Record<string, string> = {
    pending: props.t('card.pending'), allowed: props.t('card.allowed'), rejected: props.t('card.rejected'),
    cancelled: props.t('card.cancelled'), unavailable: props.t('card.unavailable'),
  }
  return (
    <section
      className={worker ? 'br-card br-card--approval br-card--approval-worker' : 'br-card br-card--approval'}
      data-bot-rooms-card="approval"
      data-state={card.state}
      data-bot-rooms-worker-approval={worker ? props.post.dispatchId ?? '' : undefined}
    >
      <header className="br-card__head"><b>{props.t(worker ? 'card.workerApprovalTitle' : 'card.approvalTitle')}</b><span className={`br-badge br-badge--${card.state}`}>{stateLabel[card.state] ?? card.state}</span></header>
      <div className="br-card__tool">{card.toolName}</div>
      {card.reason !== undefined ? <div className="br-dim">{card.reason}</div> : null}
      {card.state === 'pending' && card.callId !== undefined ? (
        <div className="br-card__actions">
          <Button variant="primary" size="sm" onClick={() => { void decide('allow') }}>{props.t('card.allow')}</Button>
          <Button variant="outline" size="sm" onClick={() => { void decide('reject') }}>{props.t('card.reject')}</Button>
          <label className="br-check"><input type="checkbox" checked={always} onChange={(event) => { setAlways(event.target.checked) }} /><span>{props.t('card.alwaysAllow')}</span></label>
        </div>
      ) : null}
    </section>
  )
}

/** Choices of the open question card, by question index; a question nothing was picked for has no entry. */
type ChoicesByQuestion = Readonly<Record<number, readonly string[]>>

export function QuestionCard(props: { readonly post: PostDto; readonly t: BotRoomsTranslate }): ReactNode {
  const card = props.post.card
  const store = useClientStore()
  const { notify } = useToast()
  const [choices, setChoices] = useState<ChoicesByQuestion>({})
  if (card === undefined || card.type !== 'question') return null
  // S2: a turn question card (a ccb-dev / claude-code AskUserQuestion) has a `callId` and no item; it can also be dismissed.
  const turnCard = props.post.itemId === undefined && card.callId !== undefined
  const toggle = (index: number, option: string): void => {
    const multi = card.questions[index]?.multi === true
    setChoices((current) => {
      const picked = current[index] ?? []
      if (!multi) return { ...current, [index]: picked.includes(option) ? [] : [option] }
      return { ...current, [index]: picked.includes(option) ? picked.filter((label) => label !== option) : [...picked, option] }
    })
  }
  // One entry per question, in question order; a question without a choice keeps the submit disabled.
  const answer = answerEntries(card.questions, card.questions.map((_, index) => choices[index]))
  const submit = async (): Promise<void> => {
    if (!answer.ok) return
    if (props.post.itemId !== undefined) {
      await runCommand(store, notify, { type: 'item.answer', itemId: props.post.itemId, answers: [...answer.entries] }, props.t, props.t('toast.answerSent'))
      return
    }
    if (turnCard) {
      await runCommand(store, notify, { type: 'item.answer', postId: props.post.id, answers: [...answer.entries], choices: card.questions.map((_, index) => [...(choices[index] ?? [])]) }, props.t, props.t('toast.answerSent'))
    }
  }
  const dismiss = async (): Promise<void> => {
    if (!turnCard) return
    await runCommand(store, notify, { type: 'item.answer', postId: props.post.id, answers: [], reject: true }, props.t, props.t('toast.answerSent'))
  }
  return (
    <section className="br-card br-card--question" data-bot-rooms-card="question" data-state={card.state} data-bot-rooms-question-kind={turnCard ? 'turn' : 'item'}>
      <header className="br-card__head"><b>{props.t('card.questionTitle')}</b>{turnCard && card.title.length > 0 ? <span className="br-dim">{card.title}</span> : null}<span className={`br-badge br-badge--${card.state}`}>{card.state}</span></header>
      {card.questions.map((question, index) => (
        <div key={`${String(index)}-${question.prompt}`} className="br-card__q" data-bot-rooms-question={index}>
          {question.header !== undefined && question.header.length > 0 ? <div className="br-card__qhead br-dim" data-bot-rooms-question-header={index}>{question.header}</div> : null}
          <div>{card.questions.length > 1 ? `${String(index + 1)}. ` : ''}{question.prompt}</div>
          {card.state === 'open' ? (
            <div className="br-checks">
              {question.options.map((option, at) => (
                <label key={option} className="br-check">
                  <input type={question.multi === true ? 'checkbox' : 'radio'} name={`br-q-${props.post.id}-${String(index)}`} checked={(choices[index] ?? []).includes(option)} onChange={() => { toggle(index, option) }} />
                  <span>{option}{question.recommended === at ? props.t('card.recommended') : ''}{question.descriptions?.[at] !== undefined && question.descriptions[at]!.length > 0 ? <span className="br-dim"> — {question.descriptions[at]}</span> : null}</span>
                </label>
              ))}
            </div>
          ) : (
            // Entries arrive one per question in order; the list is shown one entry per line.
            (card.answer ?? []).length === 0 ? <div className="br-dim">{props.t('card.noAnswer')}</div> : (card.answer ?? []).map((entry, at) => <div key={`${String(at)}-${entry}`} className="br-dim">{entry}</div>)
          )}
        </div>
      ))}
      {card.state === 'open' ? (
        <>
          {answer.ok ? null : <div className="br-hint br-hint--warn" data-bot-rooms-question-reason={answer.code}>{props.t('card.answerAll')}</div>}
          <div className="br-card__actions">
            <button type="button" className="br-btn br-btn--primary br-btn--sm" disabled={!answer.ok} onClick={() => { void submit() }}>{props.t('card.answer')}</button>
            {turnCard ? <button type="button" className="br-btn br-btn--sm" data-bot-rooms-question-dismiss onClick={() => { void dismiss() }}>{props.t('card.dismiss')}</button> : null}
          </div>
        </>
      ) : null}
    </section>
  )
}

export function WorkerCard(props: {
  readonly post: PostDto
  /** The worker's permission requests, hung on this card (`groupWorkerApprovals`); resolved ones stay as a record. */
  readonly approvals: readonly PostDto[] | undefined
  /**
   * Design 009 DW5: the worker-failed system post of this dispatch (`groupWorkerApprovals`), shown as the card's
   * outcome line — reason and whether the bot was told — because a settled card carries no reason of its own.
   */
  readonly receipt: PostDto | undefined
  readonly t: BotRoomsTranslate
}): ReactNode {
  const card = props.post.card
  const store = useClientStore()
  const { notify } = useToast()
  if (card === undefined || card.type !== 'worker') return null
  // A running worker can be ended by hand (one command): the dispatch settles failed with a terminated card, the child is cancelled.
  const dispatchId = props.post.dispatchId
  const cancel = async (): Promise<void> => {
    if (dispatchId === undefined) return
    await runCommand(store, notify, { type: 'dispatch.cancel', dispatchId, reason: 'cancelled from the worker card' }, props.t, props.t('toast.dispatchCancelled'))
  }
  // The badge is translated: a bot reading the room took the raw English "Done" for something else (real-machine round).
  const stateLabel = props.t(`card.worker.${card.state}`)
  const receipt = noticeReceiptOf(props.receipt?.notice)
  const line = receipt === undefined ? undefined : receiptLineOf(receipt)
  return (
    <section className="br-card br-card--worker" data-bot-rooms-card="worker" data-state={card.state}>
      <header className="br-card__head"><b>{props.t('card.workerTitle')}</b><span className={`br-badge br-badge--${card.state}`}>{stateLabel}</span></header>
      <div className="br-card__task">{card.task}</div>
      {card.branch !== undefined ? <div className="br-dim">{card.branch}</div> : null}
      {props.receipt === undefined ? null : (
        <div className="br-card__receipt br-dim" data-bot-rooms-worker-receipt={dispatchId ?? ''} data-state={receipt?.state}>
          {props.receipt.text}
          {line === undefined ? null : <> · {props.t(line.key, line.params)}</>}
        </div>
      )}
      {props.approvals !== undefined && props.approvals.length > 0 ? (
        <div className="br-card__approvals" data-bot-rooms-worker-approvals={dispatchId ?? ''}>
          {props.approvals.map((approval) => <ApprovalCard key={approval.id} post={approval} variant="worker" t={props.t} />)}
        </div>
      ) : null}
      {card.state === 'running' && dispatchId !== undefined ? (
        <div className="br-card__actions">
          <button type="button" className="br-btn br-btn--sm" onClick={() => { void cancel() }}>{props.t('card.cancelWorker')}</button>
        </div>
      ) : null}
      {card.steps !== undefined && card.steps.length > 0 ? (
        <ol className="br-steps">
          {card.steps.map((step, index) => (
            <li key={`${String(step.at)}-${String(index)}`} className={step.state === undefined ? '' : `br-steps__${step.state}`}>
              <span className="br-dim">{new Date(step.at).toLocaleTimeString()}</span> {step.text}
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  )
}
