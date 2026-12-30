/**
 * Message stream (design 4.3 read path, S3): posts by `seq` (parallel replies interleave in
 * landing order, decision 10), bot replies with avatar + name, system notices dim, card posts
 * through `client/cards`, a 「思考中」 placeholder per bot with a reserved / delivered turn
 * (design "保留「思考中」占位"), a retry button on a failed turn (F1), and the two system notices
 * that carry a command of their own: 「重试交接」 (F31) and 「重发」 (F26 / F32). A worker's approval
 * card (an approval post carrying the dispatch id) is not a row of its own: it hangs on that dispatch's
 * progress card (`client/cards/workerApprovals.ts`), as does the worker-failed receipt line (design 009).
 * Design 009: a turn's failure notice offers 「重试」 and shows the receipt's result line (「已通知 …」)
 * from the notice's `receipt` (`./noticeAction.ts`, `./receiptLine.ts`). A bot reply offers 「引用」 (quote it in the
 * composer); a post that quotes one shows the quote block. Design 004: the posts at or below the room's
 * clear point fold into one row above a divider (`./fold.ts`); a jump to a folded post unfolds it first.
 * Design 008: a running turn with an activity ring shows `TurnActivityRunning` instead of the placeholder,
 * and a reply / turn notice carries the turn's summary line (`./TurnActivity.tsx`). Design 011 §4.5: a reserved turn
 * waiting behind a busy trunk says why (`queuedReason`, `./activityModel.ts` `placeholderKeyOf`); the 「分叉 n」 badge is the activity head's.
 */
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { HoverCard, TextShimmer, Tooltip, UserMessageBubble, UserTextRun, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PostDto, ReplyRefDto, TurnBoardEntryDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { selectRunningTurns } from '../store/reducer.ts'
import { itemCountIndexByPost } from '../tabs/itemGroups.ts'
import { NO_ITEMS, NO_POSTS } from '../store/state.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { ApprovalCard, QuestionCard, WorkerCard } from '../cards/Cards.tsx'
import { groupWorkerApprovals } from '../cards/workerApprovals.ts'
import { lineageIndexOf, type LineageIndex } from '../cards/workerLineage.ts'
import { agentNameOf } from '../panel/agentDraft.ts'
import { runCommand } from '../panel/CreateForms.tsx'
import { useToast } from '../panel/toast.tsx'
import { createFailedTurnsIndex, NO_TURNS, placeholderKeyOf } from './activityModel.ts'
import { foldPosts } from './fold.ts'
import { quoteTargetOf, type QuoteTarget } from './quoteTarget.ts'
import { noticeActionOf, noticeRetryableOf } from './noticeAction.ts'
import { noticeReceiptOf, receiptLineOf } from './receiptLine.ts'
import { RoomMarkdown, RoomMarkdownProvider, roomMarkdownLabels } from './RoomMarkdown.tsx'
import { scrollToPost } from './scroll.ts'
import { StopTurnButton, TurnActivityRunning, TurnActivitySummary } from './TurnActivity.tsx'

export function Stream(props: { readonly roomId: string; readonly t: BotRoomsTranslate }): ReactNode {
  const roomId = props.roomId
  const items = useClientState(state => state.items.get(roomId) ?? NO_ITEMS)
  const itemCountByPost = useMemo(() => itemCountIndexByPost(items), [items])
  const posts = useClientState((state) => state.posts.get(roomId) ?? NO_POSTS)
  const turns = useClientState((state) => state.turns)
  const bots = useClientState((state) => state.bots)
  const store = useClientStore()
  const { notify } = useToast()
  const state = useClientState((snapshot) => snapshot)
  const running = selectRunningTurns(state, roomId)
  const bottom = useRef<HTMLDivElement>(null)
  const count = useRef(0)
  // Design 004 K6 / K7: the room's clear point folds the stream. `state.room` is undefined on the frame
  // `selectRoom` resets it and until `/state` lands; the per-room cache (the entry reference changes only
  // on a new clear point, an unfold or `dropRoom`) folds by its seq meanwhile. It carries no `at`, so the
  // divider's time is read from `state.room` only.
  const cachedClear = useClientState((snapshot) => snapshot.expandedClears.get(roomId))
  const clearPoint = state.room?.clearPoint ?? cachedClear
  const expanded = cachedClear?.expanded ?? false
  const clearSeq = clearPoint?.seq
  const fold = useMemo(() => foldPosts(posts, clearSeq === undefined ? undefined : { seq: clearSeq }, expanded), [posts, clearSeq, expanded])
  // A worker's approval cards render inside that dispatch's progress card; the groups only change with what is rendered
  // (design 004 §4.5: a progress card in the fold takes its approvals with it instead of leaving them as rows).
  const groups = useMemo(() => groupWorkerApprovals(fold.visible), [fold.visible])
  // Design 010: round / previous round of every worker card come from the room's dispatch records; the index is
  // recomputed only when a dispatch write replaces the array, so `memo(Message)` keeps holding across activity pushes.
  const dispatches = useClientState((state) => state.dispatches)
  const lineage = useMemo(() => lineageIndexOf(dispatches), [dispatches])
  const markdownLabels = useMemo(() => roomMarkdownLabels(props.t), [props.t])
  useEffect(() => {
    // Only follow the stream when something new landed, not on every re-render.
    if (posts.length === count.current) return
    count.current = posts.length
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [posts.length])

  // A failed turn has no reply post (F1), so its retry hangs on the post that caused it: the board
  // entry carries that post id (`host/api/dto.ts` `boardEntryOf`). Design 008 §4.3: the index hands out the
  // same array while its entries are the same references, so an activity push (a new `turns` map) does not
  // re-render every bot post with a failed turn through `memo(Message)`.
  const [failedTurnsIndexOf] = useState(createFailedTurnsIndex)
  const failedByPost = useMemo(() => failedTurnsIndexOf(turns), [failedTurnsIndexOf, turns])
  const nameOf = useMemo(() => {
    const names = new Map(bots.map((bot) => [bot.id, bot.name]))
    return (botId: string): string => names.get(botId) ?? botId
  }, [bots])
  const older = async (): Promise<void> => {
    const first = posts[0]?.seq
    if (first === undefined || first <= 1) return
    await store.loadOlder(roomId, first)
  }
  // The fold row (design 004 §4.5): N is `clearPoint.seq` (I1 leaves no gaps, so exactly N posts precede the
  // divider whether or not they are loaded); fewer loaded than N → unfolding still needs the older page.
  const foldedUp = fold.folded.length > 0 && !expanded
  // The divider sits before the first visible post after the clear point — right under the fold row while folded,
  // at the cut once unfolded; a room whose every loaded post is folded ends with it.
  const cut = fold.folded.length === 0 ? -1
    : fold.visible.findIndex((post) => clearSeq !== undefined && post.seq > clearSeq)
  const dividerAt = cut === -1 && fold.folded.length > 0 ? fold.visible.length : cut
  const dividerTime = state.room?.clearPoint?.at
  // While unfolded, the divider carries 「收起」 — the one way back into the fold (user feedback: without it the history stayed open).
  const divider = (
    <li className="br-divider" data-bot-rooms-clear-divider={clearSeq} aria-label={props.t('stream.cleared')}>
      <span>{dividerTime === undefined ? props.t('stream.cleared') : props.t('stream.clearedAt', { time: new Date(dividerTime).toLocaleString() })}</span>
      {expanded && fold.folded.length > 0 ? (
        <button type="button" className="br-btn br-btn--ghost br-btn--sm" data-bot-rooms-collapse={clearSeq} onClick={() => { store.collapseClear(roomId) }}>{props.t('stream.collapse')}</button>
      ) : null}
    </li>
  )
  const rows = (list: readonly PostDto[]): ReactNode => list.map((post) => {
    // Rendered inside its worker card (`groupWorkerApprovals`): an approval, or the dispatch's worker-failed receipt line (design 009).
    if (groups.nested.has(post.id)) return null
    const dispatchId = post.card?.type === 'worker' ? post.dispatchId : undefined
    const approvals = dispatchId === undefined ? undefined : groups.approvalsOf.get(dispatchId)
    const receipt = dispatchId === undefined ? undefined : groups.receiptOf.get(dispatchId)
    return <Message key={post.id} itemCount={itemCountByPost.get(post.id) ?? 0} post={post} approvals={approvals} receipt={receipt} lineage={lineage} failedTurns={failedByPost.get(post.id) ?? NO_TURNS} clearSeq={clearSeq} t={props.t} notify={notify} store={store} nameOf={nameOf} labels={markdownLabels} />
  })

  return (
    <div className="br-stream" data-bot-rooms-stream={roomId}>
      {posts.length === 0 ? <p className="br-empty">{props.t('shell.noMessages')}</p> : null}
      {/* While folded the fold row is the only way up (design 004 §4.5 「加载更早」); the button returns once unfolded. */}
      {posts.length > 0 && (posts[0]!.seq > 1) && !foldedUp ? <button type="button" className="br-btn br-btn--ghost br-btn--sm" onClick={() => { void older() }}>{props.t('stream.loadOlder')}</button> : null}
      <RoomMarkdownProvider>
      <ol className="br-msgs">
        {foldedUp && clearSeq !== undefined ? (
          <li className="br-fold">
            <button type="button" className="br-btn br-btn--ghost br-btn--sm" data-bot-rooms-fold={clearSeq} onClick={() => { store.expandClear(roomId) }}>
              {fold.pending.length > 0 ? props.t('stream.foldPending', { count: clearSeq, pending: fold.pending.length }) : props.t('stream.fold', { count: clearSeq })}
              {fold.folded.length < clearSeq ? props.t('stream.foldMore') : null}
            </button>
          </li>
        ) : null}
        {dividerAt < 0 ? rows(fold.visible) : (
          <>
            {rows(fold.visible.slice(0, dividerAt))}
            {divider}
            {rows(fold.visible.slice(dividerAt))}
          </>
        )}
      </ol>
      </RoomMarkdownProvider>
      {/* Design 008 §4.3: a delivered turn with a ring shows the activity block; a reserved turn (a retry still carrying the previous attempt's frozen ring) and a turn whose backend sends no signal (F1) keep the placeholder — which a reserved turn behind a busy trunk gets with its `queuedReason` (design 011 §4.5). #27: every running row offers 「停止」. */}
      {running.map((entry) => (entry.state === 'delivered' && entry.activity !== undefined
        ? <TurnActivityRunning key={entry.operationId} operationId={entry.operationId} name={nameOf(entry.botId)} t={props.t} />
        : (
          <div key={entry.operationId} className="br-thinking" data-bot-rooms-thinking={entry.botId}>
            <span className="br-ava br-ava--sm" style={{ background: bots.find((bot) => bot.id === entry.botId)?.avatarColor }}>{nameOf(entry.botId).slice(0, 1)}</span>
            <TextShimmer active className="br-dim" data-bot-rooms-queued-reason={entry.queuedReason}>{props.t(placeholderKeyOf(entry), { name: nameOf(entry.botId) })}</TextShimmer>
            <StopTurnButton operationId={entry.operationId} state={entry.state} t={props.t} />
          </div>
        )))}
      <div ref={bottom} />
    </div>
  )
}

/**
 * `memo` (design 008 §4.3): every prop is reference-stable across an activity push — `post` and `approvals`
 * come from the memoized fold, `failedTurns` from the stable index, `lineage` from the memoized dispatch index (design 010),
 * `nameOf` / `labels` from `useMemo`, and
 * `retryable` is derived here from `clearSeq` — so a bot post's Markdown (itself unmemoized) does not re-render
 * once per second per running turn.
 */
const Message = memo(function Message(props: {
  readonly itemCount: number
  readonly post: PostDto
  /** For a worker card: the approval posts hung on it; `undefined` for every other post. */
  readonly approvals: readonly PostDto[] | undefined
  /** For a worker card: the worker-failed system post nested into it (design 009 DW5); `undefined` otherwise. */
  readonly receipt: PostDto | undefined
  /** For a worker card: the room's follow-up lineage index (design 010), the same reference for every card until a dispatch write. */
  readonly lineage: LineageIndex
  /** Turns this post caused that ended `failed` / `unknown` (one retry each). */
  readonly failedTurns: readonly TurnBoardEntryDto[]
  /** The room's clear point seq (design 004 F13: a post at or below it gets no retry / retry-hand-off button — the host refuses those). */
  readonly clearSeq: number | undefined
  readonly t: BotRoomsTranslate
  readonly notify: ReturnType<typeof useToast>['notify']
  readonly store: ReturnType<typeof useClientStore>
  readonly nameOf: (botId: string) => string
  readonly labels: MarkdownLabels
}): ReactNode {
  const { post, failedTurns, t } = props
  // F13: a turn triggered before the clear point is not retried (the host refuses too); the post keeps its failure badge.
  // This gate is the post's own seq for the reply's failed turns (the post IS their trigger post); a system notice
  // gates on the trigger post's seq the host sends (`noticeRetryableOf`, #2).
  const retryable = props.clearSeq === undefined || post.seq > props.clearSeq
  if (post.kind === 'system') {
    return <SystemPost post={post} retryable={noticeRetryableOf(post, props.clearSeq)} store={props.store} notify={props.notify} t={t} />
  }
  const bot = post.author.kind === 'bot' ? post.author : undefined
  const botInfo = bot === undefined ? undefined : props.store.getSnapshot().bots.find((entry) => entry.id === bot.botId)
  const failed = failedTurns.length > 0
  if (post.kind === 'card' && post.card !== undefined) {
    const target = quoteTargetOf(post, props.store.getSnapshot().turns, props.store.getSnapshot().bots)
    return (
      <li className="br-msg br-msg--card" data-bot-rooms-post={post.id}>
        {post.card.type === 'approval' ? <ApprovalCard post={post} t={t} /> : null}
        {post.card.type === 'question' ? <QuestionCard post={post} t={t} /> : null}
        {post.card.type === 'worker' ? <WorkerCard post={post} approvals={props.approvals} receipt={props.receipt} lineage={props.lineage} t={t} /> : null}
        {/* A card is the bot's speech too (2026-12-18): a terminated worker card can be quoted like a reply. */}
        <QuoteRow target={target} roomId={post.roomId} store={props.store} t={t} />
      </li>
    )
  }
  const body = (
    <>
      {/* Design 008 §4.3 mount ①: the turn's summary line sits above the reply (over the quote block and the meta line). */}
      {post.turnOpId === undefined || bot === undefined ? null : <TurnActivitySummary operationId={post.turnOpId} t={t} />}
      {post.replyTo === undefined ? null : <QuoteBlock replyTo={post.replyTo} roomId={post.roomId} store={props.store} t={t} notify={props.notify} />}
      <div className="br-msg__meta">
        <b>{bot === undefined ? t('stream.you') : bot.name}</b>
        <span className="br-dim">{new Date(post.createdAt).toLocaleTimeString()}</span>
        {failed ? <span className="br-badge br-badge--failed">{t('stream.failed')}</span> : null}
      </div>
      {bot === undefined && props.itemCount > 0 ? (
        <span className="br-badge br-badge--items" data-bot-rooms-post-items={post.id} title={t('stream.workItemsNote')}>
          {t('stream.workItems', { count: props.itemCount })}
        </span>
      ) : null}
      {bot === undefined ? <UserTextRun text={post.text} /> : <RoomMarkdown text={post.text} labels={props.labels} />}
      {post.turnOpId === undefined || bot === undefined ? null : (
        <div className="br-turnchips">
          <CatchUpChip operationId={post.turnOpId} botName={bot.name} store={props.store} t={t} />
          <SentBodyChip operationId={post.turnOpId} store={props.store} t={t} />
        </div>
      )}
      {/* F13: the badge above stays as the record of the failure; the buttons go for a pre-clear post. */}
      {!retryable ? null : failedTurns.map((failedTurn) => (
        <button
          key={failedTurn.operationId}
          type="button"
          className="br-btn br-btn--sm"
          data-bot-rooms-retry={failedTurn.operationId}
          onClick={() => { void runCommand(props.store, props.notify, { type: 'turn.retry', operationId: failedTurn.operationId }, t, t('toast.retrySent')) }}
        >{t('stream.retry')}{failedTurns.length > 1 ? ` · ${props.nameOf(failedTurn.botId)}` : ''}</button>
      ))}
      {/* 「引用」 sits under the message (user request 2026-12-18), not in the meta line above it; the human's own words too. */}
      <QuoteRow target={quoteTargetOf(post, props.store.getSnapshot().turns, props.store.getSnapshot().bots)} roomId={post.roomId} store={props.store} t={t} />
    </>
  )
  return (
    <li className={bot === undefined ? 'br-msg br-msg--human' : 'br-msg br-msg--bot'} data-bot-rooms-post={post.id}>
      {bot !== undefined ? (
        <HoverCard
          anchor={<span className="br-ava" style={{ background: botInfo?.avatarColor }}>{(bot.name || props.nameOf(bot.botId)).slice(0, 1)}</span>}
          content={(
            <div className="br-botcard">
              <b>{bot.name || props.nameOf(bot.botId)}</b>
              {botInfo !== undefined ? <span className="br-botcard__kind">{agentNameOf(botInfo.agent, t)}</span> : null}
              {botInfo !== undefined && botInfo.workingDirs.length > 0
                ? botInfo.workingDirs.map((dir) => <span key={dir} className="br-botcard__dir">{dir}</span>)
                : botInfo !== undefined ? <span className="br-botcard__kind">{t('shell.noWorkingDir')}</span> : null}
              {botInfo?.paused === true ? <span className="br-botcard__kind">{t('members.paused')}</span> : null}
            </div>
          )}
          openDelayMs={400}
        />
      ) : null}
      {bot === undefined
        ? <UserMessageBubble className="br-msg__human">{body}</UserMessageBubble>
        : <div className="br-msg__body">{body}</div>}
    </li>
  )
})

/**
 * The 「引用」 button of a post, when there is something to quote; under a message or a card (a row of
 * its own, right-aligned, shown on hover), inline on a system line. Nothing renders without a target.
 */
function QuoteRow(props: { readonly target: QuoteTarget | undefined; readonly roomId: string; readonly store: ReturnType<typeof useClientStore>; readonly t: BotRoomsTranslate; readonly inline?: boolean }): ReactNode {
  const target = props.target
  if (target === undefined) return null
  const quote = (): void => { props.store.setQuote(props.roomId, { postId: target.postId, botId: target.botId, name: target.name, excerpt: target.excerpt }) }
  return (
    <div className={props.inline === true ? 'br-msg__foot br-msg__foot--inline' : 'br-msg__foot'}>
      <Tooltip label={target.name === '' ? props.t('stream.quoteOwn') : props.t('stream.quoteOf', { name: target.name })} side="bottom" portal>
        <button type="button" className="br-btn br-btn--ghost br-btn--sm br-msg__quote" data-bot-rooms-quote-button={target.postId} onClick={quote}>{props.t('stream.quote')}</button>
      </Tooltip>
    </div>
  )
}

/**
 * 「引用」 block on a post that quotes a bot reply: who, and a one-line excerpt (a snapshot on the
 * post, so it renders without the quoted one). A click scrolls back to the quoted message and
 * flashes it — the same `scrollToPost` the items tab uses. A quoted message in the fold is unfolded
 * first (design 004 §4.5 「跳转配合」): the lookup's 50 × 20 ms rounds wait for that re-render.
 */
function QuoteBlock(props: {
  readonly replyTo: ReplyRefDto
  readonly roomId: string
  readonly store: ReturnType<typeof useClientStore>
  readonly t: BotRoomsTranslate
  readonly notify: ReturnType<typeof useToast>['notify']
}): ReactNode {
  const jump = async (): Promise<void> => {
    props.store.expandClearPost(props.roomId, props.replyTo.postId)
    if (!(await scrollToPost(props.replyTo.postId))) props.notify(props.t('stream.quoteMissing'), 'info')
  }
  return (
    <button type="button" className="br-quote" data-bot-rooms-quote={props.replyTo.postId} title={props.t('stream.quoteJump')} onClick={() => { void jump() }}>
      <span aria-hidden="true">❝</span>
      <b>{props.replyTo.botId === undefined ? props.t('stream.you') : props.replyTo.name}</b>
      <span className="br-quote__excerpt">{props.replyTo.excerpt}</span>
    </button>
  )
}

/**
 * #1 「查看发送内容」: the full body the bot's turn was actually sent — room rules, the catch-up and the
 * instruction exactly as `buildTurnBody` produced them at delivery (kept on the turn record, user's choice A).
 * Read on first click through the same `readTurn` the catch-up chip uses; a turn from before the field has none.
 */
function SentBodyChip(props: { readonly operationId: string; readonly store: ReturnType<typeof useClientStore>; readonly t: BotRoomsTranslate }): ReactNode {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState<string | undefined>(undefined)
  const toggle = (): void => {
    setOpen((was) => !was)
    if (text === undefined) {
      void props.store.readTurn(props.operationId)
        .then((turn) => { setText(turn?.body ?? '') })
        .catch(() => { setText('') })
    }
  }
  return (
    <div className="br-catchup">
      <button type="button" className="br-badge br-badge--catchup" data-bot-rooms-sent-body={props.operationId} title={props.t('stream.sentBodyNote')} onClick={toggle}>{props.t('stream.sentBody')}</button>
      {open ? (
        <pre className="br-catchup__text" data-bot-rooms-sent-body-text={props.operationId}>{text === undefined ? '…' : text === '' ? props.t('stream.sentBodyNone') : text}</pre>
      ) : null}
    </div>
  )
}

/**
 * 「补课」 chip under a bot reply (prototype S-CATCHUP-01): the frozen room history the turn read,
 * as quoted data. The size comes from the turn board; the text is read on first click.
 */
function CatchUpChip(props: {
  readonly operationId: string
  readonly botName: string
  readonly store: ReturnType<typeof useClientStore>
  readonly t: BotRoomsTranslate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState<string | undefined>(undefined)
  const bytes = useClientState((state) => state.turns.get(props.operationId)?.catchUpBytes)
  const toggle = (): void => {
    setOpen((was) => !was)
    if (text === undefined) {
      void props.store.readTurn(props.operationId)
        .then((turn) => { setText(turn?.catchUp ?? '') })
        .catch(() => { setText('') })
    }
  }
  return (
    <div className="br-catchup">
      <button
        type="button"
        className="br-badge br-badge--catchup"
        data-bot-rooms-catchup={props.operationId}
        title={props.t('stream.catchUpNote', { name: props.botName })}
        onClick={toggle}
      >{props.t('stream.catchUp')}{bytes === undefined ? '' : ` · ${String(bytes)}`}</button>
      {open ? (
        <pre className="br-catchup__text">{text === undefined ? '…' : text === '' ? props.t('stream.catchUpNone') : text}</pre>
      ) : null}
    </div>
  )
}

/**
 * A system notice is plain text, except that its `notice` may name the command a person can click and the
 * result line under it: 「重试交接」 (`handoff.retry`, F31), 「重发」 (`item.resend`, F26 / F32) and — design 009 —
 * 「重试」 (`turn.retry`) on a failed turn's notice plus 「已通知 …」, what became of telling the dispatcher.
 * Both come from the notice (`./noticeAction.ts`, `./receiptLine.ts`), never from the prose. The host
 * answers an accepted click with a new post (「已交接给 …」 or the next notice), so the button
 * rests after one acceptance; a refusal leaves it clickable and is toasted. A notice whose turn was triggered at
 * or below the room's clear point offers no 「重试交接」 / 「重试」 (design 004 F13: the host refuses them; #2: the
 * gate is the notice's `triggerSeq`, the trigger post's seq, not the notice post's own seq); 「重发」 is not a
 * turn retry and stays.
 */
function SystemPost(props: {
  readonly post: PostDto
  /** Design 004 F13 / #2: false when the turn was triggered at or below the clear point — no 「重试交接」 / 「重试」 button. */
  readonly retryable: boolean
  readonly store: ReturnType<typeof useClientStore>
  readonly notify: ReturnType<typeof useToast>['notify']
  readonly t: BotRoomsTranslate
}): ReactNode {
  const { post } = props
  const notice = post.notice
  const [sent, setSent] = useState(false)
  const action = noticeActionOf(notice, props.retryable)
  const act = async (): Promise<void> => {
    if (action === undefined) return
    if (await runCommand(props.store, props.notify, action.command, props.t, props.t(action.doneKey))) setSent(true)
  }
  const target = quoteTargetOf(post, props.store.getSnapshot().turns, props.store.getSnapshot().bots)
  const receipt = noticeReceiptOf(notice)
  const line = receipt === undefined ? undefined : receiptLineOf(receipt)
  return (
    <li className="br-sys" data-bot-rooms-post={post.id} data-bot-rooms-notice={notice?.kind}>
      {/* Design 008 §4.3 mount ②: a failed / cancelled / timed-out turn has no reply post, so its summary hangs on the notice. */}
      {post.turnOpId === undefined ? null : <TurnActivitySummary operationId={post.turnOpId} t={props.t} />}
      <span>{post.text}</span>
      {/* Design 009 K10: the result line rides after the notice text, joined like the activity parts (「 · 」). */}
      {line === undefined || receipt === undefined ? null : <span className="br-sys__receipt" data-state={receipt.state} data-bot-rooms-receipt={receipt.state}> · {props.t(line.key, line.params)}</span>}
      {action === undefined || notice === undefined ? null : (
        <button
          type="button"
          className="br-btn br-btn--ghost br-btn--sm"
          data-bot-rooms-notice-action={notice.kind}
          disabled={sent}
          onClick={() => { void act() }}
        >{props.t(action.labelKey)}</button>
      )}
      {/* A turn notice is quoted to the bot whose turn it was (2026-12-18): 「为什么失败」 reaches it. */}
      <QuoteRow target={target} roomId={post.roomId} store={props.store} t={props.t} inline />
    </li>
  )
}
