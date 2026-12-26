/**
 * Turn activity (design 008 §4.3, K10): what a bot is doing while its turn runs, and the one-line summary
 * left above its reply once the turn settled. Both read one board entry through the `selectTurnEntry`
 * selector, so only this component re-renders on a push (F20); the expansion state is local, so the summary
 * starts collapsed each time it mounts. Step lines are plain text, like the worker card's. Design 011 §4.5: a fork
 * turn's head carries the 「分叉 n」 badge from `entry.fork` (host memory; gone after a restart, not special-cased).
 * #27: a running row offers 「停止」 beside its head — a sibling of the toggle, never inside it (no button in a button).
 */
import { useEffect, useState, type ReactNode } from 'react'
import { TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TurnActivityDto, TurnBoardEntryDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { runCommand } from '../panel/CreateForms.tsx'
import { useToast } from '../panel/toast.tsx'
import { selectTurnEntry } from '../store/reducer.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { formatDuration, forkPartOf, hasStepList, runningElapsedMs, stopTurnCommandOf, summaryPartsOf } from './activityModel.ts'

const STOPWATCH_HZ_MS = 1_000

/** Design 011 §4.5: 「分叉 n」 on a fork turn's head (running and summary alike); a trunk turn renders nothing here. */
function ForkBadge(props: { readonly entry: Pick<TurnBoardEntryDto, 'fork'>; readonly t: BotRoomsTranslate }): ReactNode {
  const part = forkPartOf(props.entry)
  return part === undefined ? null : <span className="br-badge br-badge--fork" data-bot-rooms-fork={props.entry.fork}>{props.t(part.key, part.params)}</span>
}

/**
 * Tool lines, oldest first: 「更早的 N 步已省略」 when the ring dropped lines (F4). The running / done / failed
 * mark is drawn by CSS (`::before`) and the state is said in a visually hidden span, so it never relies on
 * colour alone.
 */
function StepList(props: { readonly activity: TurnActivityDto; readonly t: BotRoomsTranslate }): ReactNode {
  return (
    <ol className="br-steps br-activity__steps" aria-label={props.t('activity.stepsLabel')} data-bot-rooms-activity-steps>
      {props.activity.dropped > 0 ? <li className="br-steps__omitted br-dim">{props.t('activity.stepsOmitted', { count: props.activity.dropped })}</li> : null}
      {props.activity.steps.map((step, index) => (
        <li key={`${String(step.at)}-${String(index)}`} className={`br-steps__${step.state}`}>
          <span className="br-sr-only">{props.t(`activity.state.${step.state}`)}</span>{step.text}
        </li>
      ))}
    </ol>
  )
}

/**
 * #27: the 「停止」 of a running row (the activity block's head row and the 「思考中」 placeholder alike). One command,
 * `turn.cancel`; the host answers with the 「已取消」 notice — and, for a hand-off, the receipt to the asker (design 009)
 * — so the button rests after one acceptance like the retry buttons do. A refusal is toasted by `runCommand`.
 */
export function StopTurnButton(props: { readonly operationId: string; readonly state: TurnBoardEntryDto['state']; readonly t: BotRoomsTranslate }): ReactNode {
  const store = useClientStore()
  const { notify } = useToast()
  const [sent, setSent] = useState(false)
  const command = stopTurnCommandOf({ state: props.state, operationId: props.operationId })
  if (command === undefined) return null
  return (
    <button
      type="button"
      className="br-btn br-btn--ghost br-btn--sm br-activity__stop"
      data-bot-rooms-stop-turn={props.operationId}
      disabled={sent}
      onClick={() => { void runCommand(store, notify, command, props.t, props.t('toast.turnCancelled')).then((ok) => { if (ok) setSent(true) }) }}
    >
      {props.t('activity.stop')}
    </button>
  )
}

/**
 * The head line: a collapse toggle when there is a step list to open, otherwise plain text — a ring with no
 * tool line (a turn that only streamed text) has nothing to expand, so it gets no chevron and no toggle.
 */
function Head(props: { readonly expandable: boolean; readonly open: boolean; readonly operationId: string; readonly t: BotRoomsTranslate; readonly onToggle: () => void; readonly children: ReactNode }): ReactNode {
  if (!props.expandable) return <div className="br-activity__head br-activity__head--plain">{props.children}</div>
  return (
    <button
      type="button"
      className="br-activity__head"
      aria-expanded={props.open}
      title={props.t(props.open ? 'activity.collapse' : 'activity.expand')}
      data-bot-rooms-activity-toggle={props.operationId}
      onClick={props.onToggle}
    >
      {props.children}
      <span className="br-activity__chevron" aria-hidden="true">{props.open ? '▾' : '▸'}</span>
    </button>
  )
}

/**
 * The running block (replaces the 「思考中」 placeholder for a delivered turn that has a ring): 「● {name} 正在工作 ·
 * 第 N 步 · {duration}」 as a collapse toggle over the open list. The stopwatch is a local 1 Hz interval reading
 * `activity.startedAt`; a reserved entry (a retry still carrying the previous attempt's frozen ring) never
 * mounts it — the stream keeps the placeholder for those.
 */
export function TurnActivityRunning(props: { readonly operationId: string; readonly name: string; readonly t: BotRoomsTranslate }): ReactNode {
  const entry = useClientState((state) => selectTurnEntry(state, props.operationId))
  const [open, setOpen] = useState(true)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, STOPWATCH_HZ_MS)
    return () => { clearInterval(timer) }
  }, [])
  const activity = entry?.activity
  if (entry === undefined || activity === undefined || entry.state !== 'delivered') return null
  const title = [
    props.t('activity.working', { name: props.name }),
    ...(activity.toolCalls > 0 ? [props.t('activity.step', { count: activity.toolCalls })] : []),
    formatDuration(runningElapsedMs(entry, now), props.t),
  ].join(' · ')
  const expandable = hasStepList(activity)
  return (
    <div className="br-activity br-activity--running" data-bot-rooms-activity={props.operationId}>
      <div className="br-activity__row">
        <Head expandable={expandable} open={open} operationId={props.operationId} t={props.t} onToggle={() => { setOpen((was) => !was) }}>
          <ForkBadge entry={entry} t={props.t} />
          <span className="br-activity__dot" aria-hidden="true">●</span>
          <TextShimmer active>{title}</TextShimmer>
        </Head>
        <StopTurnButton operationId={props.operationId} state={entry.state} t={props.t} />
      </div>
      {open && expandable ? <StepList activity={activity} t={props.t} /> : null}
    </div>
  )
}

/**
 * The summary line above a reply or a turn notice: a button that toggles the step list (collapsed by default),
 * or plain text for a done turn without a tool line. Nothing renders for a turn without a ring or in a state
 * that has no summary (running, unknown, a failure with no tool call).
 */
export function TurnActivitySummary(props: { readonly operationId: string; readonly t: BotRoomsTranslate }): ReactNode {
  const entry = useClientState((state) => selectTurnEntry(state, props.operationId))
  const [open, setOpen] = useState(false)
  const activity = entry?.activity
  if (entry === undefined || activity === undefined) return null
  const parts = summaryPartsOf(entry.state, activity, props.t)
  if (parts.length === 0) return null
  const expandable = hasStepList(activity)
  return (
    <div className="br-activity br-activity--summary" data-bot-rooms-activity-summary={props.operationId}>
      <Head expandable={expandable} open={open} operationId={props.operationId} t={props.t} onToggle={() => { setOpen((was) => !was) }}>
        <ForkBadge entry={entry} t={props.t} />
        {parts.map((part) => props.t(part.key, part.params)).join(' · ')}
      </Head>
      {open && expandable ? <StepList activity={activity} t={props.t} /> : null}
    </div>
  )
}
