/**
 * Message stream (design 4.3 read path, S3): posts by `seq` (parallel replies interleave in
 * landing order, decision 10), bot replies with avatar + name, system notices dim, card posts
 * through `client/cards`, a 「思考中」 placeholder per bot with a reserved / delivered turn
 * (design "保留「思考中」占位"), a retry button on a failed turn (F1), and the two system notices
 * that carry a command of their own: 「重试交接」 (F31) and 「重发」 (F26 / F32). A worker's approval
 * card (an approval post carrying the dispatch id) is not a row of its own: it hangs on that dispatch's
 * progress card (`client/cards/workerApprovals.ts`). A bot reply offers 「引用」 (quote it in the
 * composer); a post that quotes one shows the quote block.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { quoteExcerpt } from '../../shared/domain/index.ts'
import type { PostDto, ReplyRefDto, TurnBoardEntryDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { selectThinkingBots } from '../store/reducer.ts'
import { NO_POSTS } from '../store/state.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { ApprovalCard, QuestionCard, WorkerCard } from '../cards/Cards.tsx'
import { groupWorkerApprovals } from '../cards/workerApprovals.ts'
import { runCommand } from '../panel/CreateForms.tsx'
import { useToast } from '../panel/toast.tsx'
import { scrollToPost } from './scroll.ts'

/** Fenced and inline code become `<pre>` / `<code>`; everything else is plain text with line breaks. */
export function renderRich(text: string): ReactNode {
  const parts = text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/u)
  return parts.map((part, index) => {
    if (part.startsWith('```')) {
      const body = part.replace(/^```[a-zA-Z0-9_-]*\n?/u, '').replace(/```$/u, '')
      return <pre key={index} className="br-code">{body}</pre>
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) return <code key={index} className="br-inline">{part.slice(1, -1)}</code>
    return part.split('\n').map((line, at, lines) => (
      // Text nodes are keyed by their position inside the part so React keeps the line breaks.
      <span key={`${String(index)}-${String(at)}`}>{line}{at < lines.length - 1 ? <br /> : null}</span>
    ))
  })
}

export function Stream(props: { readonly roomId: string; readonly t: BotRoomsTranslate }): ReactNode {
  const roomId = props.roomId
  const posts = useClientState((state) => state.posts.get(roomId) ?? NO_POSTS)
  const turns = useClientState((state) => state.turns)
  const bots = useClientState((state) => state.bots)
  const store = useClientStore()
  const { notify } = useToast()
  const state = useClientState((snapshot) => snapshot)
  const thinking = selectThinkingBots(state, roomId)
  const bottom = useRef<HTMLDivElement>(null)
  const count = useRef(0)
  // A worker's approval cards render inside that dispatch's progress card; the groups only change with the list.
  const groups = useMemo(() => groupWorkerApprovals(posts), [posts])
  useEffect(() => {
    // Only follow the stream when something new landed, not on every re-render.
    if (posts.length === count.current) return
    count.current = posts.length
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [posts.length])

  // A failed turn has no reply post (F1), so its retry hangs on the post that caused it: the board
  // entry carries that post id (`host/api/dto.ts` `boardEntryOf`).
  const failedTurnsOf = (post: PostDto): readonly TurnBoardEntryDto[] => [...turns.values()].filter((entry) => entry.postId === post.id && (entry.state === 'failed' || entry.state === 'unknown'))
  const nameOf = (botId: string): string => bots.find((bot) => bot.id === botId)?.name ?? botId
  const older = async (): Promise<void> => {
    const first = posts[0]?.seq
    if (first === undefined || first <= 1) return
    await store.loadOlder(roomId, first)
  }

  return (
    <div className="br-stream" data-bot-rooms-stream={roomId}>
      {posts.length === 0 ? <p className="br-empty">{props.t('shell.noMessages')}</p> : null}
      {posts.length > 0 && (posts[0]!.seq > 1) ? <button type="button" className="br-btn br-btn--ghost br-btn--sm" onClick={() => { void older() }}>{props.t('stream.loadOlder')}</button> : null}
      <ol className="br-msgs">
        {posts.map((post) => {
          // Rendered inside its worker card (`groupWorkerApprovals`), not as a row of its own.
          if (groups.nested.has(post.id)) return null
          const approvals = post.card?.type === 'worker' && post.dispatchId !== undefined ? groups.approvalsOf.get(post.dispatchId) : undefined
          return <Message key={post.id} post={post} approvals={approvals} failedTurns={failedTurnsOf(post)} t={props.t} notify={notify} store={store} nameOf={nameOf} />
        })}
      </ol>
      {thinking.map((botId) => (
        <div key={botId} className="br-thinking" data-bot-rooms-thinking={botId}>
          <span className="br-ava br-ava--sm" style={{ background: bots.find((bot) => bot.id === botId)?.avatarColor }}>{nameOf(botId).slice(0, 1)}</span>
          <span className="br-dim">{props.t('stream.thinking', { name: nameOf(botId) })}</span>
          <span className="br-ellipsis" aria-hidden="true" />
        </div>
      ))}
      <div ref={bottom} />
    </div>
  )
}

function Message(props: {
  readonly post: PostDto
  /** For a worker card: the approval posts hung on it; `undefined` for every other post. */
  readonly approvals: readonly PostDto[] | undefined
  /** Turns this post caused that ended `failed` / `unknown` (one retry each). */
  readonly failedTurns: readonly TurnBoardEntryDto[]
  readonly t: BotRoomsTranslate
  readonly notify: ReturnType<typeof useToast>['notify']
  readonly store: ReturnType<typeof useClientStore>
  readonly nameOf: (botId: string) => string
}): ReactNode {
  const { post, failedTurns, t } = props
  if (post.kind === 'system') {
    return <SystemPost post={post} store={props.store} notify={props.notify} t={t} />
  }
  const bot = post.author.kind === 'bot' ? post.author : undefined
  const failed = failedTurns.length > 0
  if (post.kind === 'card' && post.card !== undefined) {
    return (
      <li className="br-msg br-msg--card" data-bot-rooms-post={post.id}>
        {post.card.type === 'approval' ? <ApprovalCard post={post} t={t} /> : null}
        {post.card.type === 'question' ? <QuestionCard post={post} t={t} /> : null}
        {post.card.type === 'worker' ? <WorkerCard post={post} approvals={props.approvals} t={t} /> : null}
      </li>
    )
  }
  return (
    <li className={bot === undefined ? 'br-msg br-msg--human' : 'br-msg br-msg--bot'} data-bot-rooms-post={post.id}>
      {bot !== undefined ? (
        <span className="br-ava" style={{ background: props.store.getSnapshot().bots.find((entry) => entry.id === bot.botId)?.avatarColor }}>{(bot.name || props.nameOf(bot.botId)).slice(0, 1)}</span>
      ) : null}
      <div className="br-msg__body">
        {post.replyTo === undefined ? null : <QuoteBlock replyTo={post.replyTo} t={t} notify={props.notify} />}
        <div className="br-msg__meta">
          <b>{bot === undefined ? t('stream.you') : bot.name}</b>
          <span className="br-dim">{new Date(post.createdAt).toLocaleTimeString()}</span>
          {failed ? <span className="br-badge br-badge--failed">{t('stream.failed')}</span> : null}
          {bot !== undefined ? (
            <button
              type="button"
              className="br-btn br-btn--ghost br-btn--sm br-msg__quote"
              data-bot-rooms-quote-button={post.id}
              title={t('stream.quoteOf', { name: bot.name })}
              onClick={() => { props.store.setQuote(post.roomId, { postId: post.id, botId: bot.botId, name: bot.name, excerpt: quoteExcerpt(post.text) }) }}
            >{t('stream.quote')}</button>
          ) : null}
        </div>
        <div className="br-msg__text">{renderRich(post.text)}</div>
        {post.turnOpId === undefined || bot === undefined ? null : (
          <CatchUpChip operationId={post.turnOpId} botName={bot.name} store={props.store} t={t} />
        )}
        {failedTurns.map((failedTurn) => (
          <button
            key={failedTurn.operationId}
            type="button"
            className="br-btn br-btn--sm"
            data-bot-rooms-retry={failedTurn.operationId}
            onClick={() => { void runCommand(props.store, props.notify, { type: 'turn.retry', operationId: failedTurn.operationId }, t, t('toast.retrySent')) }}
          >{t('stream.retry')}{failedTurns.length > 1 ? ` · ${props.nameOf(failedTurn.botId)}` : ''}</button>
        ))}
      </div>
    </li>
  )
}

/**
 * 「引用」 block on a post that quotes a bot reply: who, and a one-line excerpt (a snapshot on the
 * post, so it renders without the quoted one). A click scrolls back to the quoted message and
 * flashes it — the same `scrollToPost` the items tab uses.
 */
function QuoteBlock(props: {
  readonly replyTo: ReplyRefDto
  readonly t: BotRoomsTranslate
  readonly notify: ReturnType<typeof useToast>['notify']
}): ReactNode {
  const jump = async (): Promise<void> => {
    if (!(await scrollToPost(props.replyTo.postId))) props.notify(props.t('stream.quoteMissing'), 'info')
  }
  return (
    <button type="button" className="br-quote" data-bot-rooms-quote={props.replyTo.postId} title={props.t('stream.quoteJump')} onClick={() => { void jump() }}>
      <span aria-hidden="true">❝</span>
      <b>{props.replyTo.name}</b>
      <span className="br-quote__excerpt">{props.replyTo.excerpt}</span>
    </button>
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
 * A system notice is plain text, except the two whose `notice` names the command a person can
 * click: `handoff-incomplete` → 「重试交接」 (`handoff.retry`, F31) and `mail-failed` → 「重发」
 * (`item.resend`, F26 / F32). The kind on the post selects the button, never the prose. The host
 * answers an accepted click with a new post (「已交接给 …」 or the next notice), so the button
 * rests after one acceptance; a refusal leaves it clickable and is toasted.
 */
function SystemPost(props: {
  readonly post: PostDto
  readonly store: ReturnType<typeof useClientStore>
  readonly notify: ReturnType<typeof useToast>['notify']
  readonly t: BotRoomsTranslate
}): ReactNode {
  const { post } = props
  const notice = post.notice
  const [sent, setSent] = useState(false)
  const act = async (): Promise<void> => {
    if (notice === undefined) return
    const accepted = notice.kind === 'handoff-incomplete'
      ? await runCommand(props.store, props.notify, { type: 'handoff.retry', turnOpId: notice.turnOpId }, props.t, props.t('toast.handoffRetrySent'))
      : await runCommand(props.store, props.notify, { type: 'item.resend', itemId: notice.itemId, eventId: notice.eventId }, props.t, props.t('toast.resendSent'))
    if (accepted) setSent(true)
  }
  return (
    <li className="br-sys" data-bot-rooms-post={post.id} data-bot-rooms-notice={notice?.kind}>
      <span>{post.text}</span>
      {notice !== undefined ? (
        <button
          type="button"
          className="br-btn br-btn--ghost br-btn--sm"
          data-bot-rooms-notice-action={notice.kind}
          disabled={sent}
          onClick={() => { void act() }}
        >{props.t(notice.kind === 'handoff-incomplete' ? 'stream.retryHandoff' : 'stream.resend')}</button>
      ) : null}
    </li>
  )
}

