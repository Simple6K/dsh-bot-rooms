/**
 * 「成员」tab (decision 9, 12, 14): the room's default path on top (set / change / clear — writes
 * the `rooms` table only, I21), then one row per member with its own `workingDirs` — or 「用房间默认」,
 * which is display-only and never written into the bot. Clicking a path reveals it in the system
 * file manager through `revealPath` (F25). Members are added / removed here; removing the
 * designated member degrades the room's reply mode on the host (decision 11).
 */
import { useState, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { runCommand } from '../panel/CreateForms.tsx'
import { agentNameOf, isExternalAgentKind } from '../panel/agentDraft.ts'
import { useToast } from '../panel/toast.tsx'
import { MemberPermissionControl } from './MemberPermissionControl.tsx'
import { revealPath } from './registration.ts'

export const MEMBERS_TAB_CLASS = 'br-tab br-tab--members'

export function MembersTab(props: { readonly ctx: Context; readonly t: BotRoomsTranslate }): ReactNode {
  const roomId = useClientState((state) => state.currentRoomId)
  const room = useClientState((state) => state.room)
  const bots = useClientState((state) => state.bots)
  const store = useClientStore()
  const { notify } = useToast()
  const [defaultPath, setDefaultPath] = useState('')
  const roomDefault = room?.defaultWorkingDir
  const memberIds = room !== undefined && room.id === roomId ? room.memberIds : []
  const reveal = (path: string): void => {
    void revealPath(props.ctx, path).then((ok) => { if (!ok) notify(props.t('toast.revealFailed'), 'error') })
  }
  return (
    <section className={MEMBERS_TAB_CLASS} data-bot-rooms-tab="members">
      <header className="br-tab__head">
        <span className="br-tab__title">{props.t('tab.members')}</span>
        <span className="br-tab__count">{String(memberIds.length)}</span>
      </header>
      <div className="br-tab__body">
        {room === undefined || roomId === undefined ? <p className="br-empty">{props.t('shell.pickRoom')}</p> : (
          <>
            <div className="br-roomdefault">
              <span className="br-roomdefault__label">{props.t('shell.roomDefault')}</span>
              {roomDefault === undefined
                ? <span className="br-dim">{props.t('shell.noRoomDefault')}</span>
                : <button type="button" className="br-path" onClick={() => { reveal(roomDefault) }} title={roomDefault}>{roomDefault}</button>}
            </div>
            <form className="br-form" onSubmit={(event) => { event.preventDefault() }}>
              <input className="br-input br-input--sm" value={defaultPath} placeholder="/absolute/path" onChange={(event) => { setDefaultPath(event.target.value) }} />
              <div className="br-form__row">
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
                        {dirs.length === 0
                          ? (roomDefault === undefined
                            ? <span className="br-dim">{props.t('shell.noWorkingDir')}</span>
                            : <button type="button" className="br-path br-dim" onClick={() => { reveal(roomDefault) }} title={roomDefault}>{props.t('shell.useRoomDefault')}</button>)
                          : dirs.map((dir) => (
                            <button key={dir} type="button" className="br-path" title={dir} onClick={() => { reveal(dir) }}>{dir}</button>
                          ))}
                      </span>
                      <button
                        type="button"
                        className="br-btn br-btn--ghost br-btn--sm"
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
          </>
        )}
      </div>
    </section>
  )
}
