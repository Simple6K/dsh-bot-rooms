/**
 * Room header (design 4.3 "房间头「回复模式」标签"): name, member count, the three-way reply mode
 * and the one-shot toast when the host degraded the mode (decision 11, deduped by the system post
 * id). 「指定成员」 is always picked by hand (decision 7): the picker opens at any member count —
 * one member included — and nothing is sent until a name is chosen; closing the picker without a
 * choice says so instead of silently keeping an unchanged mode.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { RoomSummaryDto } from '../../shared/protocol/dto.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { NO_POSTS } from '../store/state.ts'
import { MODE_LABEL, runCommand } from './CreateForms.tsx'
import { useToast } from './toast.tsx'

const DEGRADE_MARK = '回复模式改为仅回应 @'

export function RoomHeader(props: { readonly roomId: string; readonly t: BotRoomsTranslate }): ReactNode {
  const roomId = props.roomId
  const summary = useClientState((state) => state.rooms.find((entry) => entry.id === roomId))
  const detail = useClientState((state) => (state.room?.id === roomId ? state.room : undefined))
  // The summary carries counts; the room DTO carries the member ids. Together they are the header's model.
  const room = summary === undefined || detail === undefined
    ? summary
    : { ...detail, memberCount: detail.memberIds.length, postCount: summary.postCount, unread: summary.unread, lastSeq: summary.lastSeq, lastAt: summary.lastAt }
  const bots = useClientState((state) => state.bots)
  const posts = useClientState((state) => state.posts.get(roomId) ?? NO_POSTS)
  const store = useClientStore()
  const { notify } = useToast()
  const [picking, setPicking] = useState(false)
  /** Whether the open picker ended in a choice; read on blur so a dismissed picker is announced, not ignored. */
  const picked = useRef(false)
  const seenDegraded = useRef<Set<string>>(new Set())

  // The degrade notice is a system post (removeMember writes it once); the header toasts it once per post.
  useEffect(() => {
    for (const post of posts) {
      if (post.kind !== 'system' || !post.text.includes(DEGRADE_MARK) || seenDegraded.current.has(post.id)) continue
      seenDegraded.current.add(post.id)
      notify(post.text, 'info')
    }
  }, [posts, notify])

  if (room === undefined) return null
  const members = (detail?.memberIds ?? []).map((botId) => ({ id: botId, name: bots.find((bot) => bot.id === botId)?.name ?? botId }))
  const setMode = async (mode: RoomSummaryDto['replyMode'], designatedBotId?: string): Promise<void> => {
    if (mode === room.replyMode && designatedBotId === room.designatedBotId) return
    await runCommand(store, notify, { type: 'room.setReplyMode', roomId, mode, designatedBotId }, props.t)
  }
  return (
    <header className="br-roomhd" data-bot-rooms-roomhd={roomId}>
      <span className="br-h1">{room.name}</span>
      <span className="br-meta">{props.t('shell.memberCount', { count: String(room.memberCount) })} · {props.t('shell.postCount', { count: String(room.postCount) })}</span>
      <div className="br-seg" title={props.t('shell.replyModeHint')} role="radiogroup" aria-label={props.t('shell.replyModeHint')}>
        {(['mentions', 'bot', 'all'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={room.replyMode === mode}
            className={room.replyMode === mode ? 'br-seg__opt br-seg__opt--on' : 'br-seg__opt'}
            onClick={() => {
              if (mode === 'bot') {
                if (room.replyMode === 'bot' && room.designatedBotId !== undefined) return
                // Decision 7: never the only member by default — the person picks, whatever the member count.
                picked.current = false
                setPicking(true)
                return
              }
              setPicking(false)
              void setMode(mode)
            }}
          >{props.t(MODE_LABEL[mode])}</button>
        ))}
      </div>
      {picking || (room.replyMode === 'bot' && room.designatedBotId === undefined) ? (
        <select
          className="br-input br-input--sm"
          autoFocus
          value=""
          data-bot-rooms-designated-picker=""
          onChange={(event) => { const id = event.target.value; picked.current = true; setPicking(false); if (id !== '') void setMode('bot', id) }}
          onBlur={() => { if (!picked.current) notify(props.t('form.pickDesignated'), 'error'); setPicking(false) }}
        >
          <option value="">{props.t('form.pickDesignated')}</option>
          {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
      ) : null}
      {room.replyMode === 'bot' && room.designatedBotId !== undefined ? (
        <span className="br-meta">{props.t('shell.designated', { name: members.find((member) => member.id === room.designatedBotId)?.name ?? room.designatedBotId })}</span>
      ) : null}
    </header>
  )
}
