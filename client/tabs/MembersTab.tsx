/**
 * 「成员」tab (decision 9, 12, 14): the room's default path on top, then one row per member with
 * its own `workingDirs` — or 「用房间默认」, which is display-only and never written into the bot
 * (I21). Clicking a path reveals it in the system file manager through `revealPath` (F25).
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ReactNode } from 'react'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientState } from '../store/react.tsx'
import { revealPath } from './registration.ts'

export const MEMBERS_TAB_CLASS = 'br-tab br-tab--members'

export function MembersTab(props: { readonly ctx: Context; readonly t: BotRoomsTranslate }): ReactNode {
  const roomId = useClientState((state) => state.currentRoomId)
  const room = useClientState((state) => state.room)
  const bots = useClientState((state) => state.bots)
  const roomDefault = room?.defaultWorkingDir
  const memberIds = room?.memberIds ?? []
  const reveal = (path: string): void => { void revealPath(props.ctx, path) }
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
                : <button type="button" className="br-path" onClick={() => reveal(roomDefault)} title={roomDefault}>{roomDefault}</button>}
            </div>
            <ul className="br-members">
              {memberIds.map((botId) => {
                const bot = bots.find((entry) => entry.id === botId)
                const dirs = bot?.workingDirs ?? []
                return (
                  <li key={botId} className="br-member">
                    <span className="br-ava" style={{ background: bot?.avatarColor }}>{(bot?.name ?? botId).slice(0, 1)}</span>
                    <span className="br-member__name">{bot?.name ?? botId}</span>
                    <span className="br-member__dirs">
                      {dirs.length === 0
                        ? (roomDefault === undefined
                          ? <span className="br-dim">{props.t('shell.noWorkingDir')}</span>
                          : <button type="button" className="br-path br-dim" onClick={() => reveal(roomDefault)}>{props.t('shell.useRoomDefault')}</button>)
                        : dirs.map((dir) => (
                          <button key={dir} type="button" className="br-path" title={dir} onClick={() => reveal(dir)}>{dir}</button>
                        ))}
                    </span>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </div>
    </section>
  )
}
