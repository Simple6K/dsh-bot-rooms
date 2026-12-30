/** Design 016 D12. This overview can only cancel open automatic items. Everything else stays read-only. */
import { useMemo, useState, type ReactNode } from 'react'
import { cancelActionOf, groupItemsBySource, type ItemGroup } from './itemGroups.ts'
import { runCommand } from '../panel/CreateForms.tsx'
import type { Context } from '@deepseek-ai/cordis'
import { ITEM_OPEN_STATUSES } from '../../shared/protocol/enums.ts'
import type { ItemLinkDto, ItemDto, QuestionCardDto } from '../../shared/protocol/dto.ts'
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
                  <Group key={group.sourcePostId ?? group.items[0]!.id} group={group} t={props.t} nameOf={nameOf} onAnswer={answerInStream} />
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
  readonly onAnswer: (postId: string) => void
  readonly nameOf: (botId: string) => string
}

function Group({ group, ...actions }: RowActions & { group: ItemGroup }): ReactNode {
  const [collapsed, setCollapsed] = useState(false)
  const { sourcePostId, seq, items } = group
  const rows = items.map(item => <ItemRow key={item.id} item={item} seq={seq} {...actions} />)
  if (sourcePostId === undefined) return rows
  const { t } = actions
  return (
    <li className="br-item-group" data-bot-rooms-item-source={sourcePostId}>
      <div className="br-item-group__head">
        <button type="button" className="br-link" aria-expanded={!collapsed} aria-label={t(collapsed ? 'items.expand' : 'items.collapse')}
          onClick={() => setCollapsed(!collapsed)}>{collapsed ? '▸' : '▾'}</button>
        <button type="button" className="br-link br-item-group__count" onClick={() => actions.onAnswer(sourcePostId)}>
          {seq === undefined ? t('items.fromPostUnloaded') : t('items.fromPostGroup', { n: seq, count: items.length })}
        </button>
      </div>
      {!collapsed && <ul className="br-items">{rows}</ul>}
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

function ItemRow(props: RowActions & { item: ItemDto; seq: number | undefined }): ReactNode {
  const { item, seq } = props
  const source = item.sourcePostId
  // Whether the ask was answered lives on the question card in the stream, not on the item; the card is the truth.
  const posts = useClientState((state) => state.posts.get(item.roomId) ?? NO_POSTS)
  const questionPost = item.questionPostId === undefined ? undefined : posts.find((post) => post.id === item.questionPostId)
  const card: QuestionCardDto | undefined = questionPost?.card?.type === 'question' ? questionPost.card : undefined
  return (
    <li className="br-item" data-bot-rooms-item={item.id} data-bot-rooms-item-status={item.status}>
      <div className="br-item__line">
        <span className="br-item__num">#{String(item.number)}</span>
        <span className="br-item__title">{item.title}</span>
        <span className={`br-badge br-badge--${item.status}`}>{props.t(STATUS_LABEL[item.status])}</span>
      </div>
      <div className="br-item__meta">
        <span className="br-dim">{item.ownerName}</span>
        {source !== undefined && (
          <button type="button" className="br-link" data-bot-rooms-item-source={source} onClick={() => props.onAnswer(source)}>
            {seq === undefined ? props.t('items.fromPostUnloaded') : props.t('items.fromPost', { n: seq })}
          </button>
        )}
        {item.doneMeans === null ? null : <span className="br-dim">{props.t('items.doneMeans', { text: item.doneMeans })}</span>}
      </div>
      {item.links.length > 0 ? (
        <div className="br-item__links">
          {item.links.map((link, at) => <span key={`${link.type}-${String(at)}`} className={`br-lk br-lk--${link.type}`} title={link.ref}>{linkLabel(link, props.t, props.nameOf)}</span>)}
        </div>
      ) : null}
      <AskLine item={item} card={card} t={props.t} onAnswer={props.onAnswer} />
      <Cancel key={item.status} item={item} t={props.t} />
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
