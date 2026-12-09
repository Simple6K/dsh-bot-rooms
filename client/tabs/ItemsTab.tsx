/**
 * 「Bot 工单」overview (decision 6: right column is an overview only; the cards live in the stream).
 * The open-item badge is drawn here on purpose — `TabDescriptor.badge` is not read by the native
 * right column (C16). Rendered both by the main panel's third column and the better-sidebar tab.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ReactNode } from 'react'
import { ITEM_OPEN_STATUSES } from '../../shared/protocol/enums.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientState } from '../store/react.tsx'

export const ITEMS_TAB_CLASS = 'br-tab br-tab--items'

export function ItemsTab(props: { readonly ctx: Context; readonly t: BotRoomsTranslate }): ReactNode {
  const roomId = useClientState((state) => state.currentRoomId)
  const items = useClientState((state) => state.items)
  const roomItems = (roomId === undefined ? [] : items.get(roomId) ?? []).slice().sort((a, b) => b.updatedAt - a.updatedAt)
  const open = roomItems.filter((item) => (ITEM_OPEN_STATUSES as readonly string[]).includes(item.status)).length
  return (
    <section className={ITEMS_TAB_CLASS} data-bot-rooms-tab="items">
      <header className="br-tab__head">
        <span className="br-tab__title">{props.t('tab.items')}</span>
        {open > 0 ? <span className="br-tab__badge" title={props.t('shell.openItems', { count: open })}>{open}</span> : null}
      </header>
      <div className="br-tab__body">
        {roomItems.length === 0 ? <p className="br-empty">{props.t('shell.noItems')}</p> : (
          <ul className="br-items">
            {roomItems.map((item) => (
              <li key={item.id} className="br-item">
                <span className="br-item__num">#{item.number}</span>
                <span className="br-item__title">{item.title}</span>
                <span className={`br-badge br-badge--${item.status}`}>{item.status}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
