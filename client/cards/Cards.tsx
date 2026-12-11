/**
 * Cards in the stream (decision 6, design 4.5): approval (allow / reject, optional 「总是允许」),
 * question (one choice per question, multi → check boxes) and worker progress (steps). Every
 * decision is one command; the card's state changes arrive through the post's SSE invalidation.
 */
import { useState, type ReactNode } from 'react'
import type { PostDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientStore } from '../store/react.tsx'
import { runCommand } from '../panel/CreateForms.tsx'
import { useToast } from '../panel/toast.tsx'

export function ApprovalCard(props: { readonly post: PostDto; readonly t: BotRoomsTranslate }): ReactNode {
  const card = props.post.card
  const store = useClientStore()
  const { notify } = useToast()
  const [always, setAlways] = useState(false)
  if (card === undefined || card.type !== 'approval') return null
  const decide = async (decision: 'allow' | 'reject'): Promise<void> => {
    if (card.callId === undefined) return
    await runCommand(store, notify, { type: 'approval.decide', callId: card.callId, decision, alwaysAllow: decision === 'allow' ? always : undefined }, props.t('toast.decisionSent'))
  }
  const stateLabel: Record<string, string> = {
    pending: props.t('card.pending'), allowed: props.t('card.allowed'), rejected: props.t('card.rejected'),
    cancelled: props.t('card.cancelled'), unavailable: props.t('card.unavailable'),
  }
  return (
    <section className="br-card br-card--approval" data-bot-rooms-card="approval" data-state={card.state}>
      <header className="br-card__head"><b>{props.t('card.approvalTitle')}</b><span className={`br-badge br-badge--${card.state}`}>{stateLabel[card.state] ?? card.state}</span></header>
      <div className="br-card__tool">{card.toolName}</div>
      {card.reason !== undefined ? <div className="br-dim">{card.reason}</div> : null}
      {card.state === 'pending' && card.callId !== undefined ? (
        <div className="br-card__actions">
          <button type="button" className="br-btn br-btn--primary br-btn--sm" onClick={() => { void decide('allow') }}>{props.t('card.allow')}</button>
          <button type="button" className="br-btn br-btn--sm" onClick={() => { void decide('reject') }}>{props.t('card.reject')}</button>
          <label className="br-check"><input type="checkbox" checked={always} onChange={(event) => { setAlways(event.target.checked) }} /><span>{props.t('card.alwaysAllow')}</span></label>
        </div>
      ) : null}
    </section>
  )
}

export function QuestionCard(props: { readonly post: PostDto; readonly t: BotRoomsTranslate }): ReactNode {
  const card = props.post.card
  const store = useClientStore()
  const { notify } = useToast()
  const [choices, setChoices] = useState<readonly string[]>([])
  if (card === undefined || card.type !== 'question') return null
  const toggle = (label: string): void => {
    setChoices((current) => (current.includes(label) ? current.filter((entry) => entry !== label) : [...current, label]))
  }
  const submit = async (): Promise<void> => {
    if (props.post.itemId === undefined) return
    await runCommand(store, notify, { type: 'item.answer', itemId: props.post.itemId, answers: [...choices] }, props.t('toast.answerSent'))
  }
  return (
    <section className="br-card br-card--question" data-bot-rooms-card="question" data-state={card.state}>
      <header className="br-card__head"><b>{props.t('card.questionTitle')}</b><span className={`br-badge br-badge--${card.state}`}>{card.state}</span></header>
      {card.questions.map((question, index) => (
        <div key={`${String(index)}-${question.prompt}`} className="br-card__q">
          <div>{question.prompt}</div>
          {card.state === 'open' ? (
            <div className="br-checks">
              {question.options.map((option, at) => (
                <label key={option} className="br-check">
                  <input type={question.multi === true ? 'checkbox' : 'radio'} name={`br-q-${props.post.id}-${String(index)}`} checked={choices.includes(option)} onChange={() => { toggle(option) }} />
                  <span>{option}{question.recommended === at ? props.t('card.recommended') : ''}</span>
                </label>
              ))}
            </div>
          ) : (
            <div className="br-dim">{(card.answer ?? []).join('、') || props.t('card.noAnswer')}</div>
          )}
        </div>
      ))}
      {card.state === 'open' ? <button type="button" className="br-btn br-btn--primary br-btn--sm" disabled={choices.length === 0} onClick={() => { void submit() }}>{props.t('card.answer')}</button> : null}
    </section>
  )
}

export function WorkerCard(props: { readonly post: PostDto; readonly t: BotRoomsTranslate }): ReactNode {
  const card = props.post.card
  if (card === undefined || card.type !== 'worker') return null
  return (
    <section className="br-card br-card--worker" data-bot-rooms-card="worker" data-state={card.state}>
      <header className="br-card__head"><b>{props.t('card.workerTitle')}</b><span className={`br-badge br-badge--${card.state}`}>{card.state}</span></header>
      <div className="br-card__task">{card.task}</div>
      {card.branch !== undefined ? <div className="br-dim">{card.branch}</div> : null}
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
