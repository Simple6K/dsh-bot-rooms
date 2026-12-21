/**
 * 「Bot 工单」overview (decision 6; prototype `itemHTML`): the right column only *shows* the room's
 * items — number, title, status badge, owner, 完成标准, links and the ask state. Creating items and
 * moving statuses happens in the message stream (bots through the `bot-rooms_item_*` tools, the
 * human through the question / approval cards), never from here: this view sends no `item.create`
 * or `item.transition`. The open-item badge is drawn here on purpose — `TabDescriptor.badge` is not
 * read by the native right column (C16). Rendered both by the main panel's third column and the
 * better-sidebar tab.
 */
import type { ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { ITEM_OPEN_STATUSES } from '../../shared/protocol/enums.ts'
import type { ItemLinkDto, ItemDto, QuestionCardDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsLocaleKey, BotRoomsTranslate } from '../locale.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { NO_POSTS } from '../store/state.ts'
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
export function linkLabel(link: ItemLinkDto, t: BotRoomsTranslate): string {
  switch (link.type) {
    case 'dispatch': return `${t('items.link.dispatch')} ${link.title ?? link.ref} · ${link.state}`
    case 'pr': return `${t('items.link.pr')} ${link.ref}`
    case 'url': return `${t('items.link.url')} ${link.ref}`
    case 'file': return `${t('items.link.file')} ${link.ref}`
  }
}

export function ItemsTab(props: { readonly ctx: Context; readonly t: BotRoomsTranslate }): ReactNode {
  const roomId = useClientState((state) => state.currentRoomId)
  const items = useClientState((state) => state.items)
  const room = useClientState((state) => state.room)
  const store = useClientStore()
  const { notify } = useToast()
  // Derived in render from the store's stable references (a selector must never build a new array).
  const roomItems = (roomId === undefined ? [] : items.get(roomId) ?? []).slice().sort((a, b) => b.updatedAt - a.updatedAt)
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
                {roomItems.map((item) => <ItemRow key={item.id} item={item} t={props.t} onAnswer={answerInStream} />)}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  )
}

function ItemRow(props: { readonly item: ItemDto; readonly t: BotRoomsTranslate; readonly onAnswer: (postId: string) => void }): ReactNode {
  const { item } = props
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
        {item.doneMeans === null ? null : <span className="br-dim">{props.t('items.doneMeans', { text: item.doneMeans })}</span>}
      </div>
      {item.links.length > 0 ? (
        <div className="br-item__links">
          {item.links.map((link, at) => <span key={`${link.type}-${String(at)}`} className={`br-lk br-lk--${link.type}`} title={link.ref}>{linkLabel(link, props.t)}</span>)}
        </div>
      ) : null}
      <AskLine item={item} card={card} t={props.t} onAnswer={props.onAnswer} />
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
