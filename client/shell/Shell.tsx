/**
 * Main panel: the prototype's three columns (dsh-bots-prototype.html L285-L320) over the client
 * store — left rail (rooms + bots, creation forms), centre (room header, stream, composer), right
 * column (the two tab bodies, ADR-2, plus the bot editor). Toasts and the connection banner sit on top;
 * the delete confirm layer (design 002) covers everything while it is open.
 */
import type { Context } from '@deepseek-ai/cordis'
import { useEffect, useState, type ReactNode } from 'react'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { RoomSummaryDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { selectWorkerRunning } from '../store/reducer.ts'
import { BotEditor } from '../editor/BotEditor.tsx'
import { agentNameOf, isExternalAgentKind } from '../panel/agentDraft.ts'
import { Composer } from '../panel/Composer.tsx'
import { ConfirmDialog } from '../panel/ConfirmDialog.tsx'
import { NewBotForm, NewRoomForm } from '../panel/CreateForms.tsx'
import { runRemove, type RemoveTarget } from '../panel/remove.ts'
import { RoomHeader } from '../panel/RoomHeader.tsx'
import { ToastProvider, useToast } from '../panel/toast.tsx'
import { Stream } from '../stream/Stream.tsx'
import { ItemsTab } from '../tabs/ItemsTab.tsx'
import { MembersTab } from '../tabs/MembersTab.tsx'

export type RightTab = 'items' | 'members' | 'bot'

const TAB_LABEL: Record<RightTab, 'tab.items' | 'tab.members' | 'tab.bot'> = { items: 'tab.items', members: 'tab.members', bot: 'tab.bot' }

export function BotRoomsShell(props: { readonly ctx: Context; readonly t: BotRoomsTranslate }): ReactNode {
  return (
    <ToastProvider>
      <ShellBody ctx={props.ctx} t={props.t} />
    </ToastProvider>
  )
}

function ShellBody(props: { readonly ctx: Context; readonly t: BotRoomsTranslate }): ReactNode {
  const [rightTab, setRightTab] = useState<RightTab>('items')
  const [editorBotId, setEditorBotId] = useState<string | undefined>(undefined)
  const [removeTarget, setRemoveTarget] = useState<RemoveTarget | undefined>(undefined)
  const [removeBusy, setRemoveBusy] = useState(false)
  const connection = useClientState((state) => state.connection)
  const attempt = useClientState((state) => state.reconnectAttempt)
  const error = useClientState((state) => state.error)
  const roomId = useClientState((state) => state.currentRoomId)
  const rooms = useClientState((state) => state.rooms)
  const bots = useClientState((state) => state.bots)
  const store = useClientStore()
  const { notify } = useToast()
  useEffect(() => {
    // A storage outage on the host reaches the browser as failing reads; say so once (F16).
    if (error !== undefined && error.includes('storageUnavailable')) notify(props.t('shell.storageUnavailable'), 'error')
  }, [error, notify, props.t])
  const target = removeTarget
  const targetGone = target === undefined ? false
    : target.kind === 'room' ? !rooms.some((room) => room.id === target.id) : !bots.some((bot) => bot.id === target.id)
  const editorBotGone = editorBotId !== undefined && !bots.some((bot) => bot.id === editorBotId)
  useEffect(() => {
    // Design 002: the `removed` event (or an "already deleted" answer) drops the record from the store;
    // the pages that showed it — the bot editor tab, an open confirm layer — close with it.
    if (editorBotGone) {
      setEditorBotId(undefined)
      setRightTab('items')
    }
    if (targetGone) {
      setRemoveTarget(undefined)
      setRemoveBusy(false)
    }
  }, [editorBotGone, targetGone])
  const pickTab = (tab: RightTab): void => { setRightTab(tab) }
  const confirmRemove = (): void => {
    if (target === undefined) return
    const current = target
    setRemoveBusy(true)
    void runRemove(store, notify, current, props.t).finally(() => {
      setRemoveTarget(undefined)
      setRemoveBusy(false)
    })
  }
  return (
    <div className="br-root" data-bot-rooms-shell="">
      <ConnectionBanner connection={connection} attempt={attempt} error={error} t={props.t} onRetry={() => store.retryConnection()} />
      <div className="br-main">
        <LeftRail t={props.t} onEditBot={(botId) => { setEditorBotId(botId); pickTab('bot') }} onRemoveRoom={(room) => { setRemoveTarget({ kind: 'room', id: room.id, name: room.name }) }} />
        <CenterColumn t={props.t} roomId={roomId} />
        <aside className="br-right">
          <div className="br-tabs" role="tablist">
            <TabButton on={rightTab === 'items'} onClick={() => pickTab('items')} label={props.t(TAB_LABEL.items)} />
            <TabButton on={rightTab === 'members'} onClick={() => pickTab('members')} label={props.t(TAB_LABEL.members)} />
            {editorBotId !== undefined ? <TabButton on={rightTab === 'bot'} onClick={() => pickTab('bot')} label={props.t(TAB_LABEL.bot)} /> : null}
          </div>
          <div className="br-pane">
            {rightTab === 'items' ? <ItemsTab ctx={props.ctx} t={props.t} /> : null}
            {rightTab === 'members' ? <MembersTab ctx={props.ctx} t={props.t} /> : null}
            {rightTab === 'bot' && editorBotId !== undefined ? (
              <BotEditor
                botId={editorBotId}
                t={props.t}
                onRemove={(botId, botName) => { setRemoveTarget({ kind: 'bot', id: botId, name: botName }) }}
              />
            ) : null}
          </div>
        </aside>
      </div>
      {target !== undefined ? (
        <ConfirmDialog
          title={target.kind === 'room' ? props.t('confirm.deleteRoomTitle', { name: target.name }) : props.t('confirm.deleteBotTitle', { name: target.name })}
          body={target.kind === 'room' ? props.t('confirm.deleteRoomBody') : props.t('confirm.deleteBotBody')}
          confirmLabel={props.t('confirm.delete')}
          cancelLabel={props.t('form.cancel')}
          busy={removeBusy}
          onConfirm={confirmRemove}
          onCancel={() => { setRemoveTarget(undefined) }}
        />
      ) : null}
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

/** Trash glyph of the room row's delete button; drawn inline so the rail needs no icon set. */
function TrashIcon(): ReactNode {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
      <path d="M2.5 4h11M6.5 4V2.5h3V4M4.2 4l.6 9.5h6.4L11.8 4M6.6 6.8v4.4M9.4 6.8v4.4" />
    </svg>
  )
}

function LeftRail(props: { readonly t: BotRoomsTranslate; readonly onEditBot: (botId: string) => void; readonly onRemoveRoom: (room: RoomSummaryDto) => void }): ReactNode {
  const rooms = useClientState((state) => state.rooms)
  const bots = useClientState((state) => state.bots)
  const currentRoomId = useClientState((state) => state.currentRoomId)
  const turns = useClientState((state) => state.turns)
  const store = useClientStore()
  return (
    <aside className="br-rail">
      <div className="br-railhead">
        <h1 className="br-h1">{props.t('panel')}</h1>
        <NewRoomForm t={props.t} />
      </div>
      <div className="br-roomlist">
        {rooms.length === 0 ? <p className="br-empty">{props.t('shell.noRooms')}</p> : rooms.map((room) => (
          // A button cannot hold a button: the row is a wrapper, the delete button its sibling (design 002 §0 "悬停出「删除」").
          <div key={room.id} className={room.id === currentRoomId ? 'br-roomrow br-roomrow--on' : 'br-roomrow'}>
            <button
              type="button"
              className="br-room"
              onClick={() => { void store.selectRoom(room.id).then(() => { void store.send({ type: 'room.markRead', roomId: room.id }).catch(() => undefined) }) }}
            >
              <b>{room.name}</b>
              <small>{props.t('shell.memberCount', { count: String(room.memberCount) })}</small>
              {room.unread > 0 ? <i className="br-dot" aria-label={String(room.unread)} /> : null}
            </button>
            <button
              type="button"
              className="br-btn br-btn--ghost br-btn--sm br-room__del"
              data-bot-rooms-remove-room={room.id}
              title={props.t('shell.deleteRoom')}
              aria-label={props.t('confirm.deleteRoomTitle', { name: room.name })}
              onClick={() => { props.onRemoveRoom(room) }}
            >
              <TrashIcon />
            </button>
          </div>
        ))}
      </div>
      <div className="br-sec">
        <h4>
          <span>{props.t('shell.bots')}</span>
          <NewBotForm t={props.t} />
        </h4>
      </div>
      <div className="br-botlist">
        {bots.length === 0 ? <p className="br-empty">{props.t('shell.noBots')}</p> : bots.map((bot) => (
          <button key={bot.id} type="button" className="br-bot" onClick={() => { props.onEditBot(bot.id) }} title={props.t('editor.openHint')}>
            <span className="br-ava" style={{ background: bot.avatarColor }}>{bot.name.slice(0, 1)}</span>
            <span>{bot.name}</span>
            {/* Only external kinds are tagged: the default binding needs no label, Claude Code and CCB Dev must read apart. */}
            {isExternalAgentKind(bot.agent.kind) ? <small className="br-bot__agent br-dim" data-bot-rooms-bot-agent={bot.agent.kind}>{agentNameOf(bot.agent, props.t)}</small> : null}
            <BotLight botId={bot.id} turns={turns} />
          </button>
        ))}
      </div>
    </aside>
  )
}

/**
 * BotLight (design 4.3 "BotLight 映射", priority left to right): waiting (an approval or question
 * card of this bot waits for a person) > workerRunning (a dispatch of this bot is `running`, by the
 * selected room) > thinking (a reserved / delivered turn) > error > idle. Each selector returns a
 * boolean, so `useSyncExternalStore` reads a stable value.
 */
function BotLight(props: { readonly botId: string; readonly turns: ReadonlyMap<string, { readonly botId: string; readonly state: string; readonly updatedAt: number }> }): ReactNode {
  const botId = props.botId
  const waiting = useClientState((state) => [...state.posts.values()].some((posts) => posts.some((post) => post.author.kind === 'bot' && post.author.botId === botId && post.card !== undefined && ((post.card.type === 'approval' && post.card.state === 'pending') || (post.card.type === 'question' && post.card.state === 'open')))))
  const workerRunning = useClientState((state) => selectWorkerRunning(state, botId))
  const own = [...props.turns.values()].filter((entry) => entry.botId === botId)
  // `error` is the bot's newest turn, not any earlier one: a bot that failed once and then
  // answered is not in error (seen in acceptance: the light stayed red after a recovery). `since`
  // cannot order them (every entry of a snapshot carries the same clock); `updatedAt` can.
  const latest = own.reduce<typeof own[number] | undefined>((newest, entry) => newest === undefined || entry.updatedAt > newest.updatedAt ? entry : newest, undefined)
  const light = waiting ? 'waiting'
    : workerRunning ? 'workerRunning'
      : own.some((entry) => entry.state === 'reserved' || entry.state === 'delivered') ? 'thinking'
        : latest !== undefined && (latest.state === 'failed' || latest.state === 'unknown') ? 'error' : 'idle'
  return <i className={`br-st br-st--${light}`} aria-label={light} data-bot-rooms-light={light} />
}

function CenterColumn(props: { readonly t: BotRoomsTranslate; readonly roomId: string | undefined }): ReactNode {
  const roomId = props.roomId
  const rooms = useClientState((state) => state.rooms)
  const room = rooms.find((entry) => entry.id === roomId)
  return (
    <section className="br-center">
      {room === undefined || roomId === undefined ? (
        <div className="br-placeholder">{props.t('shell.pickRoom')}</div>
      ) : (
        <>
          <RoomHeader roomId={roomId} t={props.t} />
          <Stream roomId={roomId} t={props.t} />
          <Composer roomId={roomId} t={props.t} />
        </>
      )}
    </section>
  )
}
