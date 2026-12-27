/**
 * Main panel: three columns over the client store — left rail (a 「房间 | Bots」 tab bar over one list,
 * with the creation form of the active tab), centre (room header, stream, composer), right column (the
 * two tab bodies, ADR-2, plus the bot editor). Both side panes are dragged by a separator between the
 * columns and collapse to an edge strip (`./widths.ts`). Toasts and the connection banner sit on top;
 * the delete confirm layer (design 002) and the clear-history one (design 004 K8) cover everything while open.
 */
import type { Context } from '@deepseek-ai/cordis'
import { ConnectionIndicator, StateDot, type ConnectionIndicatorState } from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { RoomSummaryDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { BotEditor } from '../editor/BotEditor.tsx'
import { runClearHistory, type ClearHistoryTarget } from '../panel/clearHistory.ts'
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
import { botsLight, botLight, LIGHT_STATE, type Light } from './botLight.ts'
import { browserStorage, clamp, columnWidth, DEFAULT_WIDTHS, KEY_STEP, dragPane, loadWidths, maxOf, minOf, saveWidths, solveWidths, type PaneSide, type PaneWidths } from './widths.ts'

export type RightTab = 'items' | 'members' | 'bot'

const TAB_LABEL: Record<RightTab, 'tab.items' | 'tab.members' | 'tab.bot'> = { items: 'tab.items', members: 'tab.members', bot: 'tab.bot' }

/** The left rail's two pages; the rail shows one list at a time, like the right column's tabs. */
type LeftTab = 'rooms' | 'bots'

const LEFT_LABEL: Record<LeftTab, 'shell.rooms' | 'shell.bots'> = { rooms: 'shell.rooms', bots: 'shell.bots' }

export function BotRoomsShell(props: { readonly ctx: Context; readonly t: BotRoomsTranslate }): ReactNode {
  return (
    <ToastProvider>
      <ShellBody ctx={props.ctx} t={props.t} />
    </ToastProvider>
  )
}

function ShellBody(props: { readonly ctx: Context; readonly t: BotRoomsTranslate }): ReactNode {
  const [leftTab, setLeftTab] = useState<LeftTab>('rooms')
  const [rightTab, setRightTab] = useState<RightTab>('items')
  const [editorBotId, setEditorBotId] = useState<string | undefined>(undefined)
  const [removeTarget, setRemoveTarget] = useState<RemoveTarget | undefined>(undefined)
  const [removeBusy, setRemoveBusy] = useState(false)
  // Design 004 K8: the second confirm layer (clear a room's chat history), next to the delete one.
  const [clearTarget, setClearTarget] = useState<ClearHistoryTarget | undefined>(undefined)
  const [clearBusy, setClearBusy] = useState(false)
  // The widths the person chose (0 = collapsed); they survive a reload and a narrow frame.
  const [widths, setWidths] = useState<PaneWidths>(() => loadWidths(browserStorage()))
  const [dragging, setDragging] = useState<PaneSide | undefined>(undefined)
  const [frameRef, frame] = useFrameWidth()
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
  useEffect(() => { saveWidths(widths, browserStorage()) }, [widths])
  // What this frame can show; the preferred widths above are not rewritten by it.
  const shown = solveWidths(widths, frame)
  /** What a collapsed pane reopens to: the width it had when it was folded (the defaults before that). */
  const lastOpen = useRef<PaneWidths>(DEFAULT_WIDTHS)
  /** The pane's width when the current drag began: a drag that ends in a fold reopens at this, not at the minimum it passed through. */
  const dragFrom = useRef<PaneWidths>(DEFAULT_WIDTHS)
  const setPane = (side: PaneSide, width: number): void => {
    setWidths((current) => current[side] === width ? current : side === 'rail' ? { rail: width, right: current.right } : { rail: current.rail, right: width })
  }
  const collapsePane = (side: PaneSide, from: number): void => {
    if (from > 0) lastOpen.current = { rail: side === 'rail' ? from : lastOpen.current.rail, right: side === 'right' ? from : lastOpen.current.right }
    setPane(side, 0)
  }
  const expandPane = (side: PaneSide): void => { setPane(side, clamp(lastOpen.current[side], 0, maxOf(shown, frame, side))) }
  const dragPaneTo = (side: PaneSide, width: number): void => {
    if (width > 0) setPane(side, width)
    else collapsePane(side, dragFrom.current[side])
  }
  const togglePane = (side: PaneSide): void => {
    if (shown[side] === 0) expandPane(side)
    else collapsePane(side, shown[side])
  }
  const target = removeTarget
  const targetGone = target === undefined ? false
    : target.kind === 'room' ? !rooms.some((room) => room.id === target.id) : !bots.some((bot) => bot.id === target.id)
  const editorBotGone = editorBotId !== undefined && !bots.some((bot) => bot.id === editorBotId)
  const clearTargetGone = clearTarget !== undefined && !rooms.some((room) => room.id === clearTarget.id)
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
    if (clearTargetGone) {
      setClearTarget(undefined)
      setClearBusy(false)
    }
  }, [editorBotGone, targetGone, clearTargetGone])
  const pickTab = (tab: RightTab): void => {
    setRightTab(tab)
    // A page of the right column is asked for while that column is folded away: it opens.
    if (shown.right === 0) expandPane('right')
  }
  const confirmRemove = (): void => {
    if (target === undefined) return
    const current = target
    setRemoveBusy(true)
    void runRemove(store, notify, current, props.t).finally(() => {
      setRemoveTarget(undefined)
      setRemoveBusy(false)
    })
  }
  const confirmClear = (): void => {
    if (clearTarget === undefined) return
    const current = clearTarget
    setClearBusy(true)
    void runClearHistory(store, notify, current, props.t).finally(() => {
      setClearTarget(undefined)
      setClearBusy(false)
    })
  }
  return (
    <div className={dragging === undefined ? 'br-root' : 'br-root br--dragging'} data-bot-rooms-shell="">
      <ConnectionBanner connection={connection} attempt={attempt} error={error} t={props.t} onRetry={() => store.retryConnection()} />
      <div className="br-main" ref={frameRef} style={{ gridTemplateColumns: `${columnWidth(shown.rail)}px minmax(0, 1fr) ${columnWidth(shown.right)}px` }}>
        {shown.rail === 0 ? (
          <Edge side="rail" label={props.t('shell.openRail')} onOpen={() => { expandPane('rail') }} />
        ) : (
          <LeftRail
            t={props.t}
            ctx={props.ctx}
            tab={leftTab}
            onPickTab={setLeftTab}
            onEditBot={(botId) => { setEditorBotId(botId); pickTab('bot') }}
            onRemoveRoom={(room) => { setRemoveTarget({ kind: 'room', id: room.id, name: room.name }) }}
          />
        )}
        <SplitHandle
          side="rail"
          value={shown.rail}
          max={maxOf(shown, frame, 'rail')}
          label={props.t('shell.resizeRail')}
          style={{ left: columnWidth(shown.rail) }}
          onDragStart={() => { setDragging('rail'); dragFrom.current = { ...shown } }}
          onDrag={(width) => { dragPaneTo('rail', width) }}
          onDragEnd={() => { setDragging(undefined) }}
          onToggle={() => { togglePane('rail') }}
          onReset={() => { setPane('rail', DEFAULT_WIDTHS.rail) }}
        />
        <CenterColumn t={props.t} roomId={roomId} />
        <SplitHandle
          side="right"
          value={shown.right}
          max={maxOf(shown, frame, 'right')}
          label={props.t('shell.resizeRight')}
          style={{ right: columnWidth(shown.right) }}
          onDragStart={() => { setDragging('right'); dragFrom.current = { ...shown } }}
          onDrag={(width) => { dragPaneTo('right', width) }}
          onDragEnd={() => { setDragging(undefined) }}
          onToggle={() => { togglePane('right') }}
          onReset={() => { setPane('right', DEFAULT_WIDTHS.right) }}
        />
        {shown.right === 0 ? (
          <Edge side="right" label={props.t('shell.openRight')} onOpen={() => { expandPane('right') }} />
        ) : (
          <aside className="br-right">
            <div className="br-tabs" role="tablist">
              <TabButton on={rightTab === 'items'} onClick={() => pickTab('items')} label={props.t(TAB_LABEL.items)} tabId="items" />
              <TabButton on={rightTab === 'members'} onClick={() => pickTab('members')} label={props.t(TAB_LABEL.members)} tabId="members" />
              {editorBotId !== undefined ? <TabButton on={rightTab === 'bot'} onClick={() => pickTab('bot')} label={props.t(TAB_LABEL.bot)} tabId="bot" /> : null}
            </div>
            <div className="br-pane">
              {rightTab === 'items' ? <ItemsTab ctx={props.ctx} t={props.t} /> : null}
              {rightTab === 'members' ? <MembersTab ctx={props.ctx} t={props.t} onClearHistory={(id, name) => { setClearTarget({ id, name }) }} /> : null}
              {rightTab === 'bot' && editorBotId !== undefined ? (
                <BotEditor
                  ctx={props.ctx}
                  botId={editorBotId}
                  t={props.t}
                  onRemove={(botId, botName) => { setRemoveTarget({ kind: 'bot', id: botId, name: botName }) }}
                />
              ) : null}
            </div>
          </aside>
        )}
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
      {/* Design 004 K8: the clear-history layer; 「取消」 has the focus (ConfirmDialog), so a reflexive Enter never clears. */}
      {clearTarget !== undefined ? (
        <ConfirmDialog
          title={props.t('confirm.clearHistoryTitle', { name: clearTarget.name })}
          body={props.t('confirm.clearHistoryBody')}
          confirmLabel={props.t('confirm.clear')}
          cancelLabel={props.t('form.cancel')}
          busy={clearBusy}
          onConfirm={confirmClear}
          onCancel={() => { setClearTarget(undefined) }}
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
  const state: ConnectionIndicatorState = connection === 'failed' ? 'disconnected' : 'connecting'
  const connectingLabel = connection === 'reconnecting'
    ? t('shell.reconnecting', { attempt: String(props.attempt), max: String(LIMITS.sseReconnectMax) })
    : t('shell.connecting')
  return (
    <div className="br-conn" role="status" data-bot-rooms-connection={connection}>
      <ConnectionIndicator
        state={state}
        disconnectedLabel={`${t('shell.failed')} · ${t('shell.reconnect')}`}
        connectingLabel={connectingLabel}
        recoveredLabel={t('shell.connected')}
        reconnectActionLabel={t('shell.reconnect')}
        restartActionLabel={t('shell.reconnect')}
        onReconnect={props.onRetry}
      />
      {props.error !== undefined ? <span className="br-conn__error">{props.error}</span> : null}
    </div>
  )
}

/**
 * The width of the frame the three columns share. Unbounded until the first measure, so nothing is
 * shrunk on the first render; a `resize` listener stands in where there is no ResizeObserver.
 */
function useFrameWidth(): readonly [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState(Number.POSITIVE_INFINITY)
  useEffect(() => {
    const element = ref.current
    if (element === null) return
    const measure = (): void => { setFrame(element.clientWidth) }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => { window.removeEventListener('resize', measure) }
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [])
  return [ref, frame]
}

/**
 * The draggable line between the chat and one side pane (pointer capture: the drag continues outside
 * the handle). Keyboard: arrows resize by `KEY_STEP` within the pane's range (an arrow toward the edge stops at the
 * minimum; a folded pane is only opened by an arrow away from the edge, Enter or the edge strip), Enter folds or
 * unfolds, double-click restores the default width.
 */
function SplitHandle(props: {
  readonly side: PaneSide
  /** The pane's shown width; 0 = collapsed. */
  readonly value: number
  readonly max: number
  readonly label: string
  readonly style: CSSProperties
  readonly onDragStart: () => void
  readonly onDrag: (width: number) => void
  readonly onDragEnd: () => void
  readonly onToggle: () => void
  readonly onReset: () => void
}): ReactNode {
  const drag = useRef<{ readonly x: number; readonly width: number } | undefined>(undefined)
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    drag.current = { x: event.clientX, width: props.value }
    event.currentTarget.setPointerCapture(event.pointerId)
    props.onDragStart()
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const start = drag.current
    if (start === undefined) return
    props.onDrag(dragPane(start.width, props.side === 'rail' ? event.clientX - start.x : start.x - event.clientX, props.side, props.max))
  }
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>): void => {
    if (drag.current === undefined) return
    drag.current = undefined
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    props.onDragEnd()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Enter') {
      props.onToggle()
      return
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const toward = (event.key === 'ArrowRight' ? 1 : -1) * (props.side === 'rail' ? 1 : -1)
    const next = props.value === 0
      ? toward > 0 ? minOf(props.side) : 0
      : clamp(props.value + toward * KEY_STEP, minOf(props.side), props.max)
    props.onDrag(next)
  }
  return (
    <div
      className={`br-handle br-handle--${props.side}`}
      style={props.style}
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      aria-valuenow={props.value}
      aria-valuemin={0}
      aria-valuemax={props.max}
      tabIndex={0}
      data-bot-rooms-handle={props.side}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      // #6: the browser may take a captured pointer back (an alert, a second touch, a system gesture); without
      // this the drag state and the `br--dragging` cursor would stay on until the next pointerup over the handle.
      onLostPointerCapture={onPointerEnd}
      onDoubleClick={props.onReset}
      onKeyDown={onKeyDown}
    />
  )
}

/** What a folded pane leaves: the strip the person clicks to open the pane again. */
function Edge(props: { readonly side: PaneSide; readonly label: string; readonly onOpen: () => void }): ReactNode {
  return (
    <button type="button" className={`br-edge br-edge--${props.side}`} aria-label={props.label} title={props.label} data-bot-rooms-edge={props.side} onClick={props.onOpen}>
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {props.side === 'rail' ? <path d="M6 3.5 10.5 8 6 12.5" /> : <path d="M10 3.5 5.5 8 10 12.5" />}
      </svg>
    </button>
  )
}

function TabButton(props: { readonly on: boolean; readonly onClick: () => void; readonly label: string; readonly tabId?: string | undefined; readonly badge?: string | undefined; readonly light?: Light | undefined }): ReactNode {
  return (
    <button type="button" role="tab" aria-selected={props.on} className={props.on ? 'br-tabs__tab br-tabs__tab--on' : 'br-tabs__tab'} onClick={props.onClick} data-tab={props.tabId}>
      {props.label}
      {props.badge !== undefined ? <span className="br-tabs__badge">{props.badge}</span> : null}
      {props.light !== undefined ? <LightDot light={props.light} /> : null}
    </button>
  )
}

function LightDot({ light }: { readonly light: Light }): ReactNode {
  return <span className="br-state" aria-label={light} data-bot-rooms-light={light}><StateDot state={LIGHT_STATE[light]} /></span>
}

/** Trash glyph of the room row's delete button; drawn inline so the rail needs no icon set. */
function TrashIcon(): ReactNode {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
      <path d="M2.5 4h11M6.5 4V2.5h3V4M4.2 4l.6 9.5h6.4L11.8 4M6.6 6.8v4.4M9.4 6.8v4.4" />
    </svg>
  )
}

function LeftRail(props: {
  readonly t: BotRoomsTranslate
  readonly ctx: Pick<Context, 'get'>
  readonly tab: LeftTab
  readonly onPickTab: (tab: LeftTab) => void
  readonly onEditBot: (botId: string) => void
  readonly onRemoveRoom: (room: RoomSummaryDto) => void
}): ReactNode {
  const rooms = useClientState((state) => state.rooms)
  const bots = useClientState((state) => state.bots)
  const currentRoomId = useClientState((state) => state.currentRoomId)
  const unread = useClientState((state) => state.rooms.reduce((sum, room) => sum + room.unread, 0))
  const light = useClientState(botsLight)
  const store = useClientStore()
  return (
    <aside className="br-rail">
      {/* The same tab bar as the right column; the active tab's creation form sits at its end and wraps under it when open. */}
      <div className="br-tabs br-tabs--rail" role="tablist">
        <TabButton on={props.tab === 'rooms'} onClick={() => { props.onPickTab('rooms') }} label={props.t(LEFT_LABEL.rooms)} tabId="rooms" badge={props.tab === 'rooms' || unread === 0 ? undefined : String(unread)} />
        <TabButton on={props.tab === 'bots'} onClick={() => { props.onPickTab('bots') }} label={props.t(LEFT_LABEL.bots)} tabId="bots" light={props.tab === 'bots' || light === 'idle' ? undefined : light} />
        {props.tab === 'rooms' ? <NewRoomForm t={props.t} ctx={props.ctx} /> : <NewBotForm t={props.t} />}
      </div>
      <div className="br-raillist">
        {props.tab === 'bots' ? (
          bots.length === 0 ? <p className="br-empty">{props.t('shell.noBots')}</p> : (
            <div className="br-botlist">
              {bots.map((bot) => (
                <button key={bot.id} type="button" className="br-bot" onClick={() => { props.onEditBot(bot.id) }} title={props.t('editor.openHint')}>
                  <span className="br-ava" style={{ background: bot.avatarColor }}>{bot.name.slice(0, 1)}</span>
                  <span>{bot.name}</span>
                  {/* Only external kinds are tagged: the default binding needs no label, Claude Code and CCB Dev must read apart. */}
                  {isExternalAgentKind(bot.agent.kind) ? <small className="br-bot__agent br-dim" data-bot-rooms-bot-agent={bot.agent.kind}>{agentNameOf(bot.agent, props.t)}</small> : null}
                  <BotLight botId={bot.id} />
                </button>
              ))}
            </div>
          )
        ) : rooms.length === 0 ? <p className="br-empty">{props.t('shell.noRooms')}</p> : (
          <div className="br-roomlist">
            {rooms.map((room) => (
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
        )}
      </div>
    </aside>
  )
}

/** The dot of one bot row (`./botLight.ts` for the order of the lights). */
function BotLight(props: { readonly botId: string }): ReactNode {
  const botId = props.botId
  const light = useClientState((state) => botLight(state, botId))
  return <LightDot light={light} />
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
