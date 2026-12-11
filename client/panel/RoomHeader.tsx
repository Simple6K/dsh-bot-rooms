/**
 * Room header (design 4.3 "房间头「回复模式」标签"): name, member count, the three-way reply mode
 * (a click is `room.setReplyMode`; 「指定成员」 needs a member chosen here — decision 7, no implicit
 * fallback) and the one-shot toast when the host degraded the mode (decision 11, deduped by the
 * system post id).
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
    await runCommand(store, notify, { type: 'room.setReplyMode', roomId, mode, designatedBotId })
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
                if (members.length === 1) { void setMode('bot', members[0]!.id); return }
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
          onChange={(event) => { const id = event.target.value; setPicking(false); if (id !== '') void setMode('bot', id) }}
          onBlur={() => { setPicking(false) }}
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
