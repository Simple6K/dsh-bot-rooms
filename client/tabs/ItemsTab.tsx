/**
 * 「Bot 工单」overview (decision 6: right column is an overview only; the cards live in the stream).
 * The open-item badge is drawn here on purpose — `TabDescriptor.badge` is not read by the native
 * right column (C16). Rendered both by the main panel's third column and the better-sidebar tab.
 * A human creates items for a bot owner and moves statuses here; bot-side writes go through the
 * `bot-rooms_item_*` tools.
 */
import { useState, type FormEvent, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { ITEM_OPEN_STATUSES, ITEM_STATUSES } from '../../shared/protocol/enums.ts'
import type { ItemDto } from '../../shared/protocol/dto.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { runCommand } from '../panel/CreateForms.tsx'
import { useToast } from '../panel/toast.tsx'

export const ITEMS_TAB_CLASS = 'br-tab br-tab--items'

export function ItemsTab(props: { readonly ctx: Context; readonly t: BotRoomsTranslate }): ReactNode {
  const roomId = useClientState((state) => state.currentRoomId)
  const items = useClientState((state) => state.items)
  const room = useClientState((state) => state.room)
  const bots = useClientState((state) => state.bots)
  const store = useClientStore()
  const { notify } = useToast()
  const [title, setTitle] = useState('')
  const [owner, setOwner] = useState<string | undefined>(undefined)
  const roomItems = (roomId === undefined ? [] : items.get(roomId) ?? []).slice().sort((a, b) => b.updatedAt - a.updatedAt)
  const open = roomItems.filter((item) => (ITEM_OPEN_STATUSES as readonly string[]).includes(item.status)).length
  const members = (room !== undefined && room.id === roomId ? room.memberIds : []).map((botId) => ({ id: botId, name: bots.find((bot) => bot.id === botId)?.name ?? botId }))
  const create = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (roomId === undefined || owner === undefined || title.trim() === '') return
    await runCommand(store, notify, { type: 'item.create', roomId, ownerBotId: owner, title: title.trim() }, props.t('toast.itemCreated'))
    setTitle('')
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
            <form className="br-form" onSubmit={(event) => { void create(event) }} data-bot-rooms-form="item">
              <input className="br-input" value={title} maxLength={LIMITS.itemTitleMax} placeholder={props.t('items.title')} onChange={(event) => { setTitle(event.target.value) }} />
              <div className="br-form__row">
                <select className="br-input br-input--sm" value={owner ?? ''} onChange={(event) => { setOwner(event.target.value === '' ? undefined : event.target.value) }}>
                  <option value="">{props.t('items.owner')}</option>
                  {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
                </select>
                <button type="submit" className="br-btn br-btn--primary br-btn--sm" disabled={title.trim() === '' || owner === undefined}>{props.t('items.create')}</button>
              </div>
            </form>
            {roomItems.length === 0 ? <p className="br-empty">{props.t('shell.noItems')}</p> : (
              <ul className="br-items">
                {roomItems.map((item) => <ItemRow key={item.id} item={item} t={props.t} />)}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  )
}

function ItemRow(props: { readonly item: ItemDto; readonly t: BotRoomsTranslate }): ReactNode {
  const store = useClientStore()
  const { notify } = useToast()
  const { item } = props
  const closed = item.status === 'done' || item.status === 'canceled'
  return (
    <li className="br-item" data-bot-rooms-item={item.id}>
      <div className="br-item__line">
        <span className="br-item__num">#{String(item.number)}</span>
        <span className="br-item__title">{item.title}</span>
        <span className={`br-badge br-badge--${item.status}`}>{item.status}</span>
      </div>
      <div className="br-item__meta">
        <span className="br-dim">{item.ownerName}</span>
        <select
          className="br-input br-input--sm"
          value={item.status}
          onChange={(event) => {
            const to = event.target.value as ItemDto['status']
            void runCommand(store, notify, { type: 'item.transition', itemId: item.id, to, force: closed }, props.t('toast.itemMoved'))
          }}
        >
          {ITEM_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
        </select>
        {closed ? null : (
          <>
            <button type="button" className="br-btn br-btn--sm" onClick={() => { void runCommand(store, notify, { type: 'item.transition', itemId: item.id, to: 'done' }) }}>{props.t('items.markDone')}</button>
            <button type="button" className="br-btn br-btn--sm" onClick={() => { void runCommand(store, notify, { type: 'item.transition', itemId: item.id, to: 'canceled' }) }}>{props.t('items.cancel')}</button>
          </>
        )}
      </div>
    </li>
  )
}
