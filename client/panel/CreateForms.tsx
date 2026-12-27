/**
 * Left-rail creation forms: a bot (name + backend binding — never a model or a template, decisions
 * 4 / 5) and a room (name, member check boxes, reply mode; 「指定成员」 is chosen by hand, decision
 * 7). Both post one command through the store and surface refusals as toasts.
 */
import { useState, type FormEvent, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { RoomSummaryDto } from '../../shared/protocol/dto.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { AgentFields } from './AgentFields.tsx'
import { agentRefOf, BUILTIN_AGENT, type AgentDraft } from './agentDraft.ts'
import { refusalText } from './refusal.ts'
import { useToast } from './toast.tsx'
import { hasDirectoryPicker, pickDirectory } from '../tabs/registration.ts'

/**
 * One command through the store (F22: a failed command is dropped, never retried). A refusal toast
 * names the reason in the UI language (`refusalText`); the host's own text goes to the console.
 * Resolves to whether the host accepted the command.
 */
export async function runCommand(store: ReturnType<typeof useClientStore>, notify: ReturnType<typeof useToast>['notify'], command: Parameters<typeof store.send>[0], t: BotRoomsTranslate, done?: string): Promise<boolean> {
  try {
    await store.send(command)
    if (done !== undefined) notify(done, 'success')
    return true
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    notify(refusalText(error, t), 'error')
    console.warn(`bot-rooms.ui.reject: ${text}`)
    return false
  }
}

export function NewBotForm(props: { readonly t: BotRoomsTranslate; readonly onDone?: () => void }): ReactNode {
  const [name, setName] = useState('')
  const [agent, setAgent] = useState<AgentDraft>(BUILTIN_AGENT)
  const [open, setOpen] = useState(false)
  const store = useClientStore()
  const { notify } = useToast()
  const agentRef = agentRefOf(agent)
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = name.trim()
    if (trimmed === '' || agentRef === undefined) return
    // The form stays open with its input on a refusal (F22: the command is dropped, the person decides).
    const accepted = await runCommand(store, notify, { type: 'bot.create', name: trimmed, workingDirs: [], agent: agentRef }, props.t, props.t('toast.botCreated', { name: trimmed }))
    if (!accepted) return
    setName('')
    setAgent(BUILTIN_AGENT)
    setOpen(false)
    props.onDone?.()
  }
  if (!open) {
    return <button type="button" className="br-btn br-btn--ghost br-btn--sm" onClick={() => { setOpen(true) }}>{props.t('shell.newBot')}</button>
  }
  return (
    <form className="br-form" onSubmit={(event) => { void submit(event) }} data-bot-rooms-form="bot">
      <input className="br-input" value={name} autoFocus maxLength={64} placeholder={props.t('form.botName')} onChange={(event) => { setName(event.target.value) }} />
      <AgentFields draft={agent} onChange={setAgent} t={props.t} />
      <div className="br-form__row">
        <button type="submit" className="br-btn br-btn--primary br-btn--sm" disabled={name.trim() === '' || agentRef === undefined}>{props.t('form.create')}</button>
        <button type="button" className="br-btn br-btn--sm" onClick={() => { setOpen(false) }}>{props.t('form.cancel')}</button>
      </div>
    </form>
  )
}

/**
 * #5: the room's working directory can be chosen here instead of in 「设置」 afterwards — typed, or picked with dsh's
 * own directory picker (the same one 「设置」 uses; absent in a web profile → no button). It rides `room.create`'s
 * existing `defaultWorkingDir`; nothing new on the wire.
 */
export function NewRoomForm(props: { readonly t: BotRoomsTranslate; readonly ctx?: Pick<Context, 'get'> | undefined; readonly onDone?: (roomId: string) => void }): ReactNode {
  const [name, setName] = useState('')
  const [workingDir, setWorkingDir] = useState('')
  const [members, setMembers] = useState<readonly string[]>([])
  const [mode, setMode] = useState<RoomSummaryDto['replyMode']>('mentions')
  const [designated, setDesignated] = useState<string | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const bots = useClientState((state) => state.bots)
  const store = useClientStore()
  const { notify } = useToast()
  const canPick = props.ctx !== undefined && hasDirectoryPicker(props.ctx)
  // The picked path lands in the input; 「创建」 is still the step that sends it.
  const chooseDirectory = async (): Promise<void> => {
    if (props.ctx === undefined) return
    const picked = await pickDirectory(props.ctx)
    if (picked === undefined) {
      notify(props.t('toast.pickDirectoryFailed'), 'error')
      return
    }
    if (picked !== null) setWorkingDir(picked)
  }
  const toggle = (botId: string): void => {
    const next = members.includes(botId) ? members.filter((id) => id !== botId) : [...members, botId]
    if (next.length > LIMITS.membersPerRoomMax) return
    setMembers(next)
    if (!next.includes(designated ?? '')) setDesignated(undefined)
  }
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (name.trim() === '') return
    if (mode === 'bot' && designated === undefined) {
      notify(props.t('form.pickDesignated'), 'error')
      return
    }
    try {
      const response = await store.send({ type: 'room.create', name: name.trim(), memberIds: [...members], replyMode: mode, designatedBotId: designated, ...(workingDir.trim() === '' ? {} : { defaultWorkingDir: workingDir.trim() }) })
      const roomId = response.result.type === 'room' ? response.result.id : undefined
      if (response.result.type === 'room' && response.result.degraded === undefined && roomId !== undefined) {
        notify(props.t('toast.roomCreated', { name: name.trim() }), 'success')
        await store.selectRoom(roomId)
        props.onDone?.(roomId)
      }
      setName('')
      setWorkingDir('')
      setMembers([])
      setMode('mentions')
      setDesignated(undefined)
      setOpen(false)
    } catch (error) {
      notify(refusalText(error, props.t), 'error')
      console.warn(`bot-rooms.ui.reject: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const refusal = name.trim() === ''
    ? { key: 'form.needName' as const }
    : members.length === 0
      ? { key: 'form.needMembers' as const }
      : mode === 'bot' && designated === undefined ? { key: 'form.pickDesignated' as const } : undefined
  if (!open) {
    return <button type="button" className="br-btn br-btn--ghost br-btn--sm" onClick={() => { setOpen(true) }}>{props.t('shell.newRoom')}</button>
  }
  return (
    <form className="br-form" onSubmit={(event) => { void submit(event) }} data-bot-rooms-form="room">
      <input className="br-input" value={name} autoFocus maxLength={64} placeholder={props.t('form.roomName')} onChange={(event) => { setName(event.target.value) }} />
      <div className="br-form__label">{props.t('form.members')}</div>
      <div className="br-checks">
        {bots.length === 0 ? <span className="br-dim">{props.t('shell.noBots')}</span> : bots.map((bot) => (
          <label key={bot.id} className="br-check">
            <input type="checkbox" checked={members.includes(bot.id)} onChange={() => { toggle(bot.id) }} />
            <span className="br-ava" style={{ background: bot.avatarColor }}>{bot.name.slice(0, 1)}</span>
            <span>{bot.name}</span>
          </label>
        ))}
      </div>
      <div className="br-form__label">{props.t('shell.replyModeHint')}</div>
      <div className="br-seg br-seg--input">
        {(['mentions', 'bot', 'all'] as const).map((option) => (
          <label key={option} className={mode === option ? 'br-seg__opt br-seg__opt--on' : 'br-seg__opt'}>
            {/* Prototype decision 7: the designated member is picked by hand, never defaulted to the first one. */}
            <input type="radio" name="br-reply-mode" checked={mode === option} onChange={() => { setMode(option); setDesignated(undefined) }} />
            <span>{props.t(MODE_LABEL[option])}</span>
          </label>
        ))}
      </div>
      {mode === 'bot' ? (
        <select className="br-input" value={designated ?? ''} onChange={(event) => { setDesignated(event.target.value === '' ? undefined : event.target.value) }}>
          <option value="">{props.t('form.pickDesignated')}</option>
          {members.map((botId) => <option key={botId} value={botId}>{bots.find((bot) => bot.id === botId)?.name ?? botId}</option>)}
        </select>
      ) : null}
      <div className="br-form__label">{props.t('form.workingDir')}</div>
      <div className="br-form__row" data-bot-rooms-room-directory="">
        <input className="br-input" value={workingDir} placeholder="/absolute/path" onChange={(event) => { setWorkingDir(event.target.value) }} />
        {canPick ? <button type="button" className="br-btn br-btn--sm" data-bot-rooms-pick-directory="" onClick={() => { void chooseDirectory() }}>{props.t('settings.pickDirectory')}</button> : null}
      </div>
      {/* Decision 7: the first unmet requirement shows as an orange reason before the click, not as a toast after it. */}
      {refusal !== undefined ? <div className="br-hint br-hint--warn" data-bot-rooms-form-reason={refusal.key}>{props.t(refusal.key)}</div> : null}
      <div className="br-form__row">
        <button type="submit" className="br-btn br-btn--primary br-btn--sm" disabled={refusal !== undefined}>{props.t('form.create')}</button>
        <button type="button" className="br-btn br-btn--sm" onClick={() => { setOpen(false) }}>{props.t('form.cancel')}</button>
      </div>
    </form>
  )
}

export const MODE_LABEL: Record<RoomSummaryDto['replyMode'], 'shell.mode.mentions' | 'shell.mode.bot' | 'shell.mode.all'> = {
  mentions: 'shell.mode.mentions',
  bot: 'shell.mode.bot',
  all: 'shell.mode.all',
}
