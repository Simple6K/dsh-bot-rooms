/** Design 017 D12 & AM-18. Overview shows source groups as hand-off trees with stream jumps; only open automatic items can cancel. */
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import {
  buildGroupTree, cancelActionOf, groupItemsBySource, groupSummaryOf, resolveDispatchJump, resolveHandoffJump, resolveItemJump,
  type ItemGroup, type ItemTreeNode,
} from './itemGroups.ts'
import { runCommand } from '../panel/CreateForms.tsx'
import type { Context } from '@deepseek-ai/cordis'
import { ITEM_OPEN_STATUSES } from '../../shared/protocol/enums.ts'
import type { ItemLinkDto, ItemDto, PostDto, QuestionCardDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsLocaleKey, BotRoomsTranslate } from '../locale.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { NO_ITEMS, NO_POSTS } from '../store/state.ts'
import { useToast } from '../panel/toast.tsx'
import { scrollToPost } from '../stream/scroll.ts'

export const ITEMS_TAB_CLASS = 'br-tab br-tab--items'

const STATUS_LABEL: Record<ItemDto['status'], BotRoomsLocaleKey> = {
  planned: 'items.status.planned',
  working: 'items.status.working',
  waiting: 'items.status.waiting',
  needs_you: 'items.status.needs_you',
  done: 'items.status.done',
  canceled: 'items.status.canceled',
}

/** A link chip of the prototype's `.links` row: `派工 <title|id> · <state>`, `PR <ref>`, a path or a URL. */
export function linkLabel(link: ItemLinkDto, t: BotRoomsTranslate, nameOf: (id: string) => string = id => id): string {
  switch (link.type) {
    case 'dispatch': return `${t('items.link.dispatch')} ${link.title ?? link.ref} · ${link.state}`
    case 'pr': return `${t('items.link.pr')} ${link.ref}`
    case 'url': return `${t('items.link.url')} ${link.ref}`
    case 'handoff': return `${t('items.link.handoff')} → ${nameOf(link.toBotId)}`
    case 'file': return `${t('items.link.file')} ${link.ref}`
  }
}

function flashItemCard(itemId: string): void {
  const el = document.querySelector<HTMLElement>(`[data-bot-rooms-item="${itemId}"]`)
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  el.classList.add('br-flash')
  setTimeout(() => { el.classList.remove('br-flash') }, 1200)
}

export function ItemsTab(props: { readonly ctx: Context; readonly t: BotRoomsTranslate }): ReactNode {
  const roomId = useClientState((state) => state.currentRoomId)
  const items = useClientState((state) => state.items)
  const room = useClientState((state) => state.room)
  const store = useClientStore()
  const { notify } = useToast()
  const posts = useClientState(state => roomId === undefined ? NO_POSTS : state.posts.get(roomId) ?? NO_POSTS)
  const bots = useClientState(state => state.bots)
  const names = useMemo(() => new Map(bots.map(bot => [bot.id, bot.name])), [bots])
  const nameOf = (id: string) => names.get(id) ?? id
  const roomItems = roomId === undefined ? NO_ITEMS : items.get(roomId) ?? NO_ITEMS
  const groups = useMemo(() => groupItemsBySource(roomItems, posts), [roomItems, posts])
  const open = roomItems.filter((item) => (ITEM_OPEN_STATUSES as readonly string[]).includes(item.status)).length
  const answerInStream = async (postId: string): Promise<void> => {
    // Design 004 §4.5 「跳转配合」: a question card folded above the clear point is unfolded first; the scroll's rounds wait for it.
    if (roomId !== undefined) store.expandClearPost(roomId, postId)
    if (!(await scrollToPost(postId))) notify(props.t('items.postNotLoaded'), 'info')
  }
  return (
    <section className={ITEMS_TAB_CLASS} data-bot-rooms-tab="items">
      <header className="br-tab__head">
        <span className="br-tab__title">{props.t('tab.items')}</span>
        {open > 0 ? <span className="br-tab__badge" title={props.t('shell.openItems', { count: open })}>{open}</span> : null}
      </header>
      <div className="br-tab__body">
        {room === undefined || roomId === undefined ? <p className="br-empty">{props.t('shell.pickRoom')}</p> : (
          <>
            <p className="br-dim br-items__hint">{props.t('items.overviewHint')}</p>
            {roomItems.length === 0 ? <p className="br-empty">{props.t('shell.noItems')}</p> : (
              <ul className="br-items">
                {groups.map(group => (
                  <Group key={group.sourcePostId ?? group.items[0]!.id} group={group} posts={posts} t={props.t} nameOf={nameOf} onAnswer={answerInStream} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  )
}

interface RowActions {
  readonly t: BotRoomsTranslate
  readonly posts: readonly PostDto[]
  readonly onAnswer: (postId: string) => void
  readonly nameOf: (botId: string) => string
}

function Group({ group, ...actions }: RowActions & { group: ItemGroup }): ReactNode {
  const [collapsed, setCollapsed] = useState(false)
  const { sourcePostId, seq, items } = group
  const tree = useMemo(() => buildGroupTree(items), [items])
  const siblingByOwner = useMemo(() => new Map(items.map(i => [i.ownerId, i.id])), [items])
  const rows = tree.map(node => (
    <ItemRow key={node.item.id} node={node} seq={seq} grouped={sourcePostId !== undefined} siblingByOwner={siblingByOwner} {...actions} />
  ))
  if (sourcePostId === undefined) return rows
  const { t } = actions
  const summary = groupSummaryOf(group)
  const progressText = summary.allClosed && summary.done > 0
    ? t('items.groupDone')
    : t('items.groupProgress', { done: summary.done, total: summary.total })
  return (
    <li className="br-item-group" data-bot-rooms-item-source={sourcePostId}>
      <div className="br-item-group__head">
        <button type="button" className="br-link" aria-expanded={!collapsed} aria-label={t(collapsed ? 'items.expand' : 'items.collapse')}
          onClick={() => setCollapsed(!collapsed)}>{collapsed ? '▸' : '▾'}</button>
        <button type="button" className="br-link br-item-group__count" data-bot-rooms-item-source={sourcePostId} onClick={() => actions.onAnswer(sourcePostId)}>
          {seq === undefined ? t('items.fromPostUnloaded') : t('items.fromPostGroup', { n: seq, count: items.length })}
        </button>
        <span className={`br-badge br-item-group__progress ${summary.allClosed && summary.done > 0 ? 'br-badge--done' : ''}`}>
          {progressText}
        </span>
      </div>
      {summary.title ? (
        <div className="br-item-group__title" title={summary.title}>{summary.title}</div>
      ) : null}
      {!collapsed && <ul className="br-items br-items--tree">{rows}</ul>}
    </li>
  )
}

function Cancel({ item, t }: { item: ItemDto; t: BotRoomsTranslate }): ReactNode {
  const store = useClientStore()
  const { notify } = useToast()
  const [pending, setPending] = useState(false)
  const action = cancelActionOf(item)
  if (!action) return null
  const cancel = async () => {
    setPending(true)
    if (!await runCommand(store, notify, action, t, t('toast.itemCanceled'))) setPending(false)
  }
  return (
    <div className="br-item__actions">
      <button type="button" data-bot-rooms-item-cancel={item.id} className="br-link" title={t('items.cancelNote')}
        disabled={pending} onClick={() => void cancel()}>{t('items.cancel')}</button>
    </div>
  )
}

function LinkChip(props: {
  readonly link: ItemLinkDto
  readonly posts: readonly PostDto[]
  readonly t: BotRoomsTranslate
  readonly nameOf: (id: string) => string
  readonly siblingByOwner: ReadonlyMap<string, string>
  readonly onAnswer: (postId: string) => void
}): ReactNode {
  const { link, posts, t, nameOf, siblingByOwner, onAnswer } = props
  const label = linkLabel(link, t, nameOf)
  if (link.type === 'handoff') {
    const jump = resolveHandoffJump(link, posts)
    const siblingItemId = siblingByOwner.get(link.toBotId)
    const title = t('items.jumpHandoff', { name: nameOf(link.toBotId) })
    if (jump || siblingItemId) {
      return (
        <button
          type="button"
          className="br-lk br-lk--handoff br-lk--clickable"
          data-bot-rooms-link-jump={jump?.postId ?? siblingItemId}
          title={title}
          onClick={() => {
            if (siblingItemId) flashItemCard(siblingItemId)
            if (jump) onAnswer(jump.postId)
          }}
        >
          {label}
        </button>
      )
    }
    return <span className="br-lk br-lk--handoff" title={title}>{label}</span>
  }
  if (link.type === 'dispatch') {
    const jump = resolveDispatchJump(link.ref, posts)
    if (jump) {
      return (
        <button
          type="button"
          className="br-lk br-lk--dispatch br-lk--clickable"
          data-bot-rooms-link-jump={jump.postId}
          title={t('items.jumpDispatch')}
          onClick={() => onAnswer(jump.postId)}
        >
          {label}
        </button>
      )
    }
  }
  return <span className={`br-lk br-lk--${link.type}`} title={link.ref}>{label}</span>
}

function ItemRow(props: RowActions & {
  readonly node: ItemTreeNode
  readonly seq: number | undefined
  readonly grouped: boolean
  readonly siblingByOwner: ReadonlyMap<string, string>
}): ReactNode {
  const { node, seq, grouped, siblingByOwner, posts, t, nameOf, onAnswer } = props
  const { item, depth, fromBotId, sameTitleAsParent } = node
  const questionPost = item.questionPostId === undefined ? undefined : posts.find((post) => post.id === item.questionPostId)
  const card: QuestionCardDto | undefined = questionPost?.card?.type === 'question' ? questionPost.card : undefined
  const jump = resolveItemJump(item, posts)
  const compactChild = depth > 0 && sameTitleAsParent
  const style = depth > 0 ? ({ '--br-depth': String(Math.min(depth, 3)) } as CSSProperties) : undefined
  return (
    <li
      className={depth > 0 ? 'br-item br-item--nested' : 'br-item'}
      style={style}
      data-bot-rooms-item={item.id}
      data-bot-rooms-item-status={item.status}
      data-bot-rooms-item-depth={depth}
    >
      <div className="br-item__line">
        {depth > 0 ? <span className="br-item__branch" aria-hidden="true">↳</span> : null}
        <span className="br-item__num">#{String(item.number)}</span>
        <span className="br-item__title" title={compactChild ? item.ownerName : item.title}>
          {compactChild ? item.ownerName : item.title}
        </span>
        <span className={`br-badge br-badge--${item.status}`}>{t(STATUS_LABEL[item.status])}</span>
      </div>
      <div className="br-item__meta">
        {!compactChild ? <span className="br-dim">{item.ownerName}</span> : null}
        {fromBotId !== undefined ? (
          <span className="br-dim br-item__from">{t('items.handedFrom', { name: nameOf(fromBotId) })}</span>
        ) : null}
        {jump !== undefined && (jump.kind === 'reply' || !grouped) ? (
          <button type="button" className="br-link" data-bot-rooms-item-jump={jump.postId} onClick={() => onAnswer(jump.postId)}>
            {jump.kind === 'reply' && jump.seq !== undefined
              ? t('items.viewReply', { n: jump.seq })
              : (seq === undefined ? t('items.fromPostUnloaded') : t('items.fromPost', { n: seq }))}
          </button>
        ) : null}
        {item.doneMeans === null ? null : <span className="br-dim">{t('items.doneMeans', { text: item.doneMeans })}</span>}
      </div>
      {item.links.length > 0 ? (
        <div className="br-item__links">
          {item.links.map((link, at) => (
            <LinkChip key={`${link.type}-${String(at)}`} link={link} posts={posts} t={t} nameOf={nameOf} siblingByOwner={siblingByOwner} onAnswer={onAnswer} />
          ))}
        </div>
      ) : null}
      <AskLine item={item} card={card} t={t} onAnswer={onAnswer} />
      <Cancel key={item.status} item={item} t={t} />
    </li>
  )
}

/** Prototype ask row: 「🙋 在消息流作答」 while the question is open, 「✓ 已答：…」 once the card is answered. */
function AskLine(props: {
  readonly item: ItemDto
  readonly card: QuestionCardDto | undefined
  readonly t: BotRoomsTranslate
  readonly onAnswer: (postId: string) => void
}): ReactNode {
  const { item, card } = props
  if (card !== undefined && card.state === 'answered') {
    return <div className="br-item__ask" data-bot-rooms-item-ask="answered">{props.t('items.answered', { text: (card.answer ?? []).join('；') })}</div>
  }
  if ((card !== undefined && (card.state === 'expired' || card.state === 'cancelled')) || item.ask?.state !== 'open' || item.questionPostId === undefined) return null
  return (
    <div className="br-item__ask br-item__ask--open" data-bot-rooms-item-ask="open">
      <button type="button" className="br-link" data-bot-rooms-item-goto={item.questionPostId} onClick={() => { props.onAnswer(item.questionPostId as string) }}>{props.t('items.answerInStream')}</button>
    </div>
  )
}
