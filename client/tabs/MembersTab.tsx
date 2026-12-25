/**
 * 「设置」 tab (decision 9, 12, 14; design 003): the room's working directory on top — set / change / clear,
 * chosen with dsh's own directory picker where the client has one (writes the `rooms` table only, I21) —
 * then the members, one row each with the directory it works in: the room's when the room has one
 * (「跟随房间目录」, display-only, never written into the bot), else the member's own `workingDirs`.
 * Clicking a path reveals it in the system file manager through `revealPath` (F25). Members are added /
 * removed here; removing the designated member degrades the room's reply mode on the host (decision 11).
 * Design 004: the last section clears the room's chat history (a clear point, nothing deleted) behind the
 * confirm layer the Shell owns; the body only asks for it.
 */
import { useEffect, useState, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { runClearHistory, type ClearHistoryTarget } from '../panel/clearHistory.ts'
import { ConfirmDialog } from '../panel/ConfirmDialog.tsx'
import { runCommand } from '../panel/CreateForms.tsx'
import { agentNameOf, isExternalAgentKind } from '../panel/agentDraft.ts'
import { useToast } from '../panel/toast.tsx'
import { MemberPermissionControl } from './MemberPermissionControl.tsx'
import { hasDirectoryPicker, pickDirectory, revealPath } from './registration.ts'

export const MEMBERS_TAB_CLASS = 'br-tab br-tab--members'

export function MembersTab(props: {
  readonly ctx: Context
  readonly t: BotRoomsTranslate
  /**
   * Design 004 K8: the main panel's Shell owns the confirm layer (it covers the whole panel). The better-sidebar
   * tab has no Shell; without a handler the body asks through a layer of its own (`.br-tab` is its positioning context).
   */
  readonly onClearHistory?: ((roomId: string, name: string) => void) | undefined
}): ReactNode {
  const roomId = useClientState((state) => state.currentRoomId)
  const room = useClientState((state) => state.room)
  const bots = useClientState((state) => state.bots)
  const rooms = useClientState((state) => state.rooms)
  const store = useClientStore()
  const { notify } = useToast()
  const [defaultPath, setDefaultPath] = useState('')
  const [ownClear, setOwnClear] = useState<ClearHistoryTarget | undefined>(undefined)
  const [clearBusy, setClearBusy] = useState(false)
  // The layer of the sidebar variant closes with its room (deleted elsewhere meanwhile, design 002's rule).
  const ownClearGone = ownClear !== undefined && !rooms.some((entry) => entry.id === ownClear.id)
  useEffect(() => {
    if (ownClearGone) {
      setOwnClear(undefined)
      setClearBusy(false)
    }
  }, [ownClearGone])
  const askClear = (id: string, name: string): void => {
    if (props.onClearHistory !== undefined) props.onClearHistory(id, name)
    else setOwnClear({ id, name })
  }
  const confirmOwnClear = (): void => {
    if (ownClear === undefined) return
    const current = ownClear
    setClearBusy(true)
    void runClearHistory(store, notify, current, props.t).finally(() => {
      setOwnClear(undefined)
      setClearBusy(false)
    })
  }
  const roomDefault = room?.defaultWorkingDir
  const memberIds = room !== undefined && room.id === roomId ? room.memberIds : []
  const canPick = hasDirectoryPicker(props.ctx)
  const reveal = (path: string): void => {
    void revealPath(props.ctx, path).then((ok) => { if (!ok) notify(props.t('toast.revealFailed'), 'error') })
  }
  // The chosen path lands in the input; 「设为默认」 is still the step that writes it, so the path is read before it is saved.
  const chooseDirectory = async (): Promise<void> => {
    const picked = await pickDirectory(props.ctx)
    if (picked === undefined) {
      notify(props.t('toast.pickDirectoryFailed'), 'error')
      return
    }
    if (picked !== null) setDefaultPath(picked)
  }
  return (
    <section className={MEMBERS_TAB_CLASS} data-bot-rooms-tab="members">
      <header className="br-tab__head">
        <span className="br-tab__title">{props.t('tab.members')}</span>
      </header>
      <div className="br-tab__body">
        {room === undefined || roomId === undefined ? <p className="br-empty">{props.t('shell.pickRoom')}</p> : (
          <>
            <div className="br-set" data-bot-rooms-setting="workingDir">
              <div className="br-set__title">{props.t('settings.workingDir')}</div>
              <div className="br-roomdefault">
                <span className="br-roomdefault__label">{props.t('shell.roomDefault')}</span>
                {roomDefault === undefined
                  ? <span className="br-dim">{props.t('shell.noRoomDefault')}</span>
                  : <button type="button" className="br-path" onClick={() => { reveal(roomDefault) }} title={roomDefault}>{roomDefault}</button>}
              </div>
              <form className="br-form" onSubmit={(event) => { event.preventDefault() }}>
                <input className="br-input br-input--sm" value={defaultPath} placeholder="/absolute/path" onChange={(event) => { setDefaultPath(event.target.value) }} />
                <div className="br-form__row">
                  {canPick ? <button type="button" className="br-btn br-btn--sm" data-bot-rooms-pick-directory="" onClick={() => { void chooseDirectory() }}>{props.t('settings.pickDirectory')}</button> : null}
                  <button
                    type="button"
                    className="br-btn br-btn--sm"
                    disabled={!defaultPath.startsWith('/')}
                    onClick={() => { void runCommand(store, notify, { type: 'room.setDefaultWorkingDir', roomId, path: defaultPath.trim() }, props.t, props.t('toast.roomDefaultSaved')).then((accepted) => { if (accepted) setDefaultPath('') }) }}
                  >{props.t('members.setDefault')}</button>
                  {roomDefault !== undefined ? (
                    <button type="button" className="br-btn br-btn--sm" onClick={() => { void runCommand(store, notify, { type: 'room.setDefaultWorkingDir', roomId }, props.t, props.t('toast.roomDefaultCleared')) }}>{props.t('members.clearDefault')}</button>
                  ) : null}
                </div>
                <div className="br-dim">{props.t('members.defaultHint')}</div>
              </form>
            </div>
            <div className="br-set" data-bot-rooms-setting="members">
              <div className="br-set__title">{props.t('settings.members')}<span className="br-tab__count">{String(memberIds.length)}</span></div>
              <ul className="br-members">
                {memberIds.map((botId) => {
                  const bot = bots.find((entry) => entry.id === botId)
                  const dirs = bot?.workingDirs ?? []
                  return (
                    <li key={botId} className="br-member" data-bot-rooms-member={botId}>
                      {/* The head is its own packed grid; the permission control below it spans the whole row, not just the packed tracks. */}
                      <div className="br-member__head">
                        <span className="br-ava" style={{ background: bot?.avatarColor }}>{(bot?.name ?? botId).slice(0, 1)}</span>
                        <span className="br-member__name">{bot?.name ?? botId}{bot?.paused === true ? <i className="br-dim"> ({props.t('members.paused')})</i> : null}{bot !== undefined && isExternalAgentKind(bot.agent.kind) ? <i className="br-dim" data-bot-rooms-member-agent={bot.agent.kind}> · {agentNameOf(bot.agent, props.t)}</i> : null}</span>
                        <span className="br-member__dirs">
                          {/* Design 003 N1: a room directory is what every member works in here; the member's own directories only count in a room without one. Design 011 F3: in a repository the bot works in a worktree copy of it, which the label says (the button still reveals the room directory). */}
                          {roomDefault !== undefined
                            ? <button type="button" className="br-path br-dim" onClick={() => { reveal(roomDefault) }} title={roomDefault} data-bot-rooms-member-dir="room">{props.t('members.followRoom')}</button>
                            : dirs.length === 0
                              ? <span className="br-dim">{props.t('shell.noWorkingDir')}</span>
                              : dirs.map((dir) => (
                                <button key={dir} type="button" className="br-path" title={dir} onClick={() => { reveal(dir) }}>{dir}</button>
                              ))}
                        </span>
                        <button
                          type="button"
                          className="br-btn br-btn--sm br-member__remove"
                          title={props.t('members.removeHint')}
                          onClick={() => { void runCommand(store, notify, { type: 'room.removeMember', roomId, botId }, props.t, props.t('toast.memberRemoved')) }}
                        >{props.t('members.remove')}</button>
                      </div>
                      {/* Room level of the permission rule (room → bot → nothing sent); one control per member, keyed by member so its open editor follows the row. */}
                      {bot !== undefined ? (
                        <MemberPermissionControl key={botId} roomId={roomId} bot={bot} stored={room.memberPermissions?.[botId]} t={props.t} />
                      ) : null}
                    </li>
                  )
                })}
              </ul>
              {memberIds.length < LIMITS.membersPerRoomMax ? (
                <div className="br-form__row">
                  <select className="br-input br-input--sm" value="" onChange={(event) => { if (event.target.value !== '') void runCommand(store, notify, { type: 'room.addMember', roomId, botId: event.target.value }, props.t, props.t('toast.memberAdded')) }}>
                    <option value="">{props.t('members.add')}</option>
                    {bots.filter((bot) => !memberIds.includes(bot.id)).map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
                  </select>
                </div>
              ) : <div className="br-dim">{props.t('members.full')}</div>}
            </div>
            {/* Design 004 §4.5 「入口」: the last section; the red button only opens the confirm layer. */}
            <div className="br-set" data-bot-rooms-setting="history">
              <div className="br-set__title">{props.t('settings.history')}</div>
              <div className="br-form__row">
                <button
                  type="button"
                  className="br-btn br-btn--sm br-btn--danger"
                  data-bot-rooms-clear-history={roomId}
                  onClick={() => { askClear(roomId, room.name) }}
                >{props.t('settings.clearHistory')}</button>
              </div>
              <div className="br-dim">{props.t('members.clearHistoryHint')}</div>
            </div>
          </>
        )}
      </div>
      {ownClear !== undefined ? (
        <ConfirmDialog
          title={props.t('confirm.clearHistoryTitle', { name: ownClear.name })}
          body={props.t('confirm.clearHistoryBody')}
          confirmLabel={props.t('confirm.clear')}
          cancelLabel={props.t('form.cancel')}
          busy={clearBusy}
          onConfirm={confirmOwnClear}
          onCancel={() => { setOwnClear(undefined) }}
        />
      ) : null}
    </section>
  )
}
