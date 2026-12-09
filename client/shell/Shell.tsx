/**
 * Main panel: the prototype's three columns (dsh-bots-prototype.html L285-L320) over the client
 * store — left rail (rooms + bots), centre (room header, stream, composer), right column (the two
 * tab bodies, ADR-2). Message rendering, composer logic and cards arrive with client/stream,
 * client/panel and client/cards; this skeleton only wires the containers and the store-driven lists.
 */
import type { Context } from '@deepseek-ai/cordis'
import { useState, type ReactNode } from 'react'
import type { BotRoomsTranslate } from '../locale.ts'
import type { RoomSummaryDto } from '../../shared/protocol/dto.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { ItemsTab } from '../tabs/ItemsTab.tsx'
import { MembersTab } from '../tabs/MembersTab.tsx'

export type RightTab = 'items' | 'members'

const REPLY_MODE_LABEL: Record<RoomSummaryDto['replyMode'], 'shell.mode.mentions' | 'shell.mode.bot' | 'shell.mode.all'> = {
  mentions: 'shell.mode.mentions',
  bot: 'shell.mode.bot',
  all: 'shell.mode.all',
}

export function BotRoomsShell(props: { readonly ctx: Context; readonly t: BotRoomsTranslate }): ReactNode {
  const [rightTab, setRightTab] = useState<RightTab>('items')
  const connection = useClientState((state) => state.connection)
  const attempt = useClientState((state) => state.reconnectAttempt)
  const error = useClientState((state) => state.error)
  const store = useClientStore()
  return (
    <div className="br-root" data-bot-rooms-shell="">
      <ConnectionBanner connection={connection} attempt={attempt} error={error} t={props.t} onRetry={() => store.retryConnection()} />
      <div className="br-main">
        <LeftRail t={props.t} />
        <CenterColumn t={props.t} />
        <aside className="br-right">
          <div className="br-tabs" role="tablist">
            <TabButton on={rightTab === 'items'} onClick={() => setRightTab('items')} label={props.t('tab.items')} />
            <TabButton on={rightTab === 'members'} onClick={() => setRightTab('members')} label={props.t('tab.members')} />
          </div>
          <div className="br-pane">
            {rightTab === 'items' ? <ItemsTab ctx={props.ctx} t={props.t} /> : <MembersTab ctx={props.ctx} t={props.t} />}
          </div>
        </aside>
      </div>
    </div>
  )
}

/** F19: 「重连中」 while the loop retries, 「点击重连」 after 50 attempts (connection = failed). */
function ConnectionBanner(props: {
  readonly connection: string
  readonly attempt: number
  readonly error: string | undefined
  readonly t: BotRoomsTranslate
  readonly onRetry: () => void
}): ReactNode {
  const { connection, t } = props
  if (connection === 'open' || connection === 'idle') return null
  const text = connection === 'connecting' ? t('shell.connecting')
    : connection === 'reconnecting' ? t('shell.reconnecting', { attempt: String(props.attempt), max: String(LIMITS.sseReconnectMax) })
      : t('shell.failed')
  return (
    <div className={`br-banner br-banner--${connection}`} role="status" data-bot-rooms-connection={connection}>
      <span>{text}</span>
      {connection === 'reconnecting' || connection === 'failed' ? (
        <button type="button" className="br-btn br-btn--sm" onClick={props.onRetry}>{t('shell.reconnect')}</button>
      ) : null}
      {props.error !== undefined ? <span className="br-banner__error">{props.error}</span> : null}
    </div>
  )
}

function TabButton(props: { readonly on: boolean; readonly onClick: () => void; readonly label: string }): ReactNode {
  return (
    <button type="button" role="tab" aria-selected={props.on} className={props.on ? 'br-tabs__tab br-tabs__tab--on' : 'br-tabs__tab'} onClick={props.onClick}>
      {props.label}
    </button>
  )
}

function LeftRail(props: { readonly t: BotRoomsTranslate }): ReactNode {
  const rooms = useClientState((state) => state.rooms)
  const bots = useClientState((state) => state.bots)
  const currentRoomId = useClientState((state) => state.currentRoomId)
  const store = useClientStore()
  return (
    <aside className="br-rail">
      <div className="br-railhead">
        <h1 className="br-h1">{props.t('panel')}</h1>
        <button type="button" className="br-btn br-btn--sm" disabled title={props.t('shell.todo')}>{props.t('shell.newRoom')}</button>
      </div>
      <div className="br-roomlist">
        {rooms.length === 0 ? <p className="br-empty">{props.t('shell.noRooms')}</p> : rooms.map((room) => (
          <button
            key={room.id}
            type="button"
            className={room.id === currentRoomId ? 'br-room br-room--on' : 'br-room'}
            onClick={() => { void store.selectRoom(room.id) }}
          >
            <b>{room.name}</b>
            <small>{props.t('shell.memberCount', { count: String(room.memberCount) })}</small>
            {room.unread > 0 ? <i className="br-dot" aria-label={String(room.unread)} /> : null}
          </button>
        ))}
      </div>
      <div className="br-sec">
        <h4>
          <span>{props.t('shell.bots')}</span>
          <button type="button" className="br-btn br-btn--ghost br-btn--sm" disabled title={props.t('shell.todo')}>{props.t('shell.newBot')}</button>
        </h4>
      </div>
      <div className="br-botlist">
        {bots.length === 0 ? <p className="br-empty">{props.t('shell.noBots')}</p> : bots.map((bot) => (
          <button key={bot.id} type="button" className="br-bot" disabled title={props.t('shell.todo')}>
            <span className="br-ava" style={{ background: bot.avatarColor }}>{bot.name.slice(0, 1)}</span>
            <span>{bot.name}</span>
            <BotLight botId={bot.id} />
          </button>
        ))}
      </div>
    </aside>
  )
}

/** BotLight (design 4.3), derived here from the turn board alone; the full mapping lands with the panel slice. */
function BotLight(props: { readonly botId: string }): ReactNode {
  const turns = useClientState((state) => state.turns)
  const state = [...turns.values()].some((entry) => entry.botId === props.botId && (entry.state === 'reserved' || entry.state === 'delivered'))
    ? 'busy'
    : 'idle'
  return <i className={state === 'busy' ? 'br-st br-st--busy' : 'br-st'} aria-label={state} />
}

function CenterColumn(props: { readonly t: BotRoomsTranslate }): ReactNode {
  const roomId = useClientState((state) => state.currentRoomId)
  const rooms = useClientState((state) => state.rooms)
  const posts = useClientState((state) => state.posts)
  const room = rooms.find((entry) => entry.id === roomId)
  const roomPosts = roomId === undefined ? [] : posts.get(roomId) ?? []
  return (
    <section className="br-center">
      {room === undefined || roomId === undefined ? (
        <div className="br-placeholder">{props.t('shell.pickRoom')}</div>
      ) : (
          <>
            <header className="br-roomhd">
              <span className="br-h1">{room.name}</span>
              <span className="br-meta">{props.t('shell.memberCount', { count: String(room.memberCount) })} · {room.postCount}</span>
              <div className="br-seg" title={props.t('shell.replyModeHint')}>
                {(['mentions', 'bot', 'all'] as const).map((mode) => (
                  <span key={mode} className={room.replyMode === mode ? 'br-seg__opt br-seg__opt--on' : 'br-seg__opt'}>{props.t(REPLY_MODE_LABEL[mode])}</span>
                ))}
              </div>
            </header>
            <div className="br-stream" data-bot-rooms-stream="">
              {roomPosts.length === 0 ? <p className="br-empty">{props.t('shell.noMessages')}</p> : (
                <p className="br-empty">{props.t('shell.streamTodo', { count: String(roomPosts.length) })}</p>
              )}
            </div>
            <form className="br-composer" onSubmit={(event) => event.preventDefault()}>
              <div className="br-box">
                <textarea rows={1} disabled placeholder={props.t('shell.composerPlaceholder')} />
                <button type="submit" className="br-btn br-btn--primary" disabled>{props.t('shell.send')}</button>
              </div>
              <div className="br-hint"><span>{props.t('shell.composerHint')}</span></div>
            </form>
          </>
        )}
    </section>
  )
}
