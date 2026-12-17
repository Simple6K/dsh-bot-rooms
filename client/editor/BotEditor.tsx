/**
 * Bot editor (design 2.2 client/editor, decisions 4 / 9 / 12 / 13): name, pause, working
 * directories (one per line, authoritative — the room default never lands here, I21), the backend
 * binding (the built-in dsh agent or an external CLI kind: Claude Code, CCB Dev, an ACP CLI — never
 * a model), the bot-level permission setting (`client/panel/PermissionFields.tsx`: unset by default
 * = nothing sent; mode / allow rules are sent to a Claude Code–family CLI only), SOUL.md
 * (≤ 8 000 code units, rejected above), MEMORY.md (read; an import replaces it as a whole) and a
 * skill import, and the delete entry (design 002: the red button at the bottom opens the confirm
 * layer in the shell; the home directory stays). Rendered in the right column of the main panel.
 */
import { useEffect, useState, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { AgentFields } from '../panel/AgentFields.tsx'
import { agentDraftOf, agentRefOf, sameAgent, type AgentDraft } from '../panel/agentDraft.ts'
import { runCommand } from '../panel/CreateForms.tsx'
import { PermissionFields } from '../panel/PermissionFields.tsx'
import { permissionDraftOf, type PermissionDraft } from '../panel/permissionDraft.ts'
import { useToast } from '../panel/toast.tsx'
import { hasDirectoryPicker, pickDirectory } from '../tabs/registration.ts'

export function BotEditor(props: {
  readonly ctx: Context
  readonly botId: string
  readonly t: BotRoomsTranslate
  /** Design 002: opens the confirm layer for this bot (the command itself is sent from there). */
  readonly onRemove: (botId: string, botName: string) => void
}): ReactNode {
  const botId = props.botId
  const bot = useClientState((state) => state.bots.find((entry) => entry.id === botId))
  const store = useClientStore()
  const { notify } = useToast()
  const [name, setName] = useState('')
  const [dirs, setDirs] = useState('')
  const [agent, setAgent] = useState<AgentDraft>(agentDraftOf({ kind: 'dsh-agent' }))
  const [permission, setPermission] = useState<PermissionDraft>(permissionDraftOf(undefined))
  const [soul, setSoul] = useState('')
  const [memory, setMemory] = useState('')
  const [skillName, setSkillName] = useState('')
  const [skillText, setSkillText] = useState('')
  const botName = bot?.name
  const botDirs = bot?.workingDirs.join('\n')
  const botAgentKey = bot === undefined ? undefined : JSON.stringify(bot.agent)
  const botPermissionKey = bot === undefined ? undefined : JSON.stringify(bot.permission)

  useEffect(() => {
    if (bot === undefined) return
    setName(bot.name)
    setDirs(bot.workingDirs.join('\n'))
    setAgent(agentDraftOf(bot.agent))
    setPermission(permissionDraftOf(bot.permission))
    void store.readBotFiles(botId).then((files) => { setSoul(files.soul); setMemory(files.memory) }, () => undefined)
    // Reload on identity / rename / directory / backend / permission change only; the SSE-driven bots list re-renders far more often.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId, botName, botDirs, botAgentKey, botPermissionKey])

  if (bot === undefined) return <p className="br-empty">{props.t('shell.noBots')}</p>
  const dirtyName = name.trim() !== '' && name.trim() !== bot.name
  const nextDirs = dirs.split('\n').map((line) => line.trim()).filter((line) => line !== '')
  const dirtyDirs = nextDirs.join('\n') !== bot.workingDirs.join('\n')
  // `patch.agent` goes out only for a complete draft that differs from the stored binding.
  const nextAgent = agentRefOf(agent)
  const dirtyAgent = nextAgent !== undefined && !sameAgent(bot.agent, nextAgent)
  const soulTooLong = soul.length > LIMITS.soulMax
  const canPick = hasDirectoryPicker(props.ctx)
  // Design 003: the chosen directory becomes one more line of the list (saved with the profile, like a typed one).
  const addDirectory = async (): Promise<void> => {
    const picked = await pickDirectory(props.ctx)
    if (picked === undefined) {
      notify(props.t('toast.pickDirectoryFailed'), 'error')
      return
    }
    if (picked === null) return
    setDirs((current) => (current.trim() === '' ? picked : `${current.replace(/\n+$/, '')}\n${picked}`))
  }
  return (
    <section className="br-editor" data-bot-rooms-editor={botId}>
      <header className="br-tab__head">
        <span className="br-ava" style={{ background: bot.avatarColor }}>{bot.name.slice(0, 1)}</span>
        <input className="br-input br-input--sm" value={name} maxLength={64} onChange={(event) => { setName(event.target.value) }} />
        <label className="br-check"><input type="checkbox" checked={bot.paused} onChange={(event) => { void runCommand(store, notify, { type: 'bot.update', botId, patch: { paused: event.target.checked } }, props.t) }} /><span>{props.t('editor.paused')}</span></label>
      </header>
      <div className="br-tab__body">
        <div className="br-form__label br-form__label--row">
          <span>{props.t('editor.workingDirs')}</span>
          {canPick ? <button type="button" className="br-btn br-btn--ghost br-btn--sm" data-bot-rooms-pick-directory="" onClick={() => { void addDirectory() }}>{props.t('settings.pickDirectory')}</button> : null}
        </div>
        <textarea className="br-input" rows={2} value={dirs} onChange={(event) => { setDirs(event.target.value) }} placeholder="/absolute/path" />
        <div className="br-dim">{props.t('editor.homeDir', { path: bot.homeDir })}</div>
        {bot.backendUnavailable === true ? <div className="br-hint br-hint--warn">{props.t('editor.backendUnavailable')}</div> : null}
        <AgentFields draft={agent} onChange={setAgent} t={props.t} />
        {/* The bot-level permission setting has its own save / clear: it is a separate command from the profile patch. */}
        <PermissionFields
          kind={bot.agent.kind}
          stored={bot.permission}
          draft={permission}
          onChange={setPermission}
          onSave={(settings) => { void runCommand(store, notify, { type: 'bot.update', botId, patch: { permission: settings } }, props.t, props.t('toast.permissionSaved')) }}
          onClear={() => { void runCommand(store, notify, { type: 'bot.update', botId, patch: { permission: null } }, props.t, props.t('toast.permissionCleared')) }}
          t={props.t}
        />
        <button
          type="button"
          className="br-btn br-btn--primary br-btn--sm"
          disabled={!dirtyName && !dirtyDirs && !dirtyAgent}
          onClick={() => {
            void runCommand(store, notify, {
              type: 'bot.update', botId,
              patch: { ...(dirtyName ? { name: name.trim() } : {}), ...(dirtyDirs ? { workingDirs: nextDirs } : {}), ...(dirtyAgent && nextAgent !== undefined ? { agent: nextAgent } : {}) },
            }, props.t, props.t('toast.botSaved'))
          }}
        >{props.t('editor.saveProfile')}</button>

        <div className="br-form__label">{props.t('editor.soul')}</div>
        <textarea className="br-input br-editor__soul" rows={8} value={soul} onChange={(event) => { setSoul(event.target.value) }} />
        <div className={soulTooLong ? 'br-hint--warn' : 'br-dim'}>{props.t('editor.soulCount', { count: String(soul.length), max: String(LIMITS.soulMax) })}</div>
        <button
          type="button"
          className="br-btn br-btn--primary br-btn--sm"
          disabled={soulTooLong}
          onClick={() => { void runCommand(store, notify, { type: 'bot.import', botId, soul }, props.t, props.t('toast.soulSaved')) }}
        >{props.t('editor.saveSoul')}</button>

        <div className="br-form__label">{props.t('editor.memory')}</div>
        <textarea className="br-input br-editor__memory" rows={5} value={memory} onChange={(event) => { setMemory(event.target.value) }} />
        <div className="br-dim">{props.t('editor.memoryHint')}</div>
        <button
          type="button"
          className="br-btn br-btn--sm"
          onClick={() => { void runCommand(store, notify, { type: 'bot.import', botId, memory }, props.t, props.t('toast.memorySaved')) }}
        >{props.t('editor.replaceMemory')}</button>

        <div className="br-form__label">{props.t('editor.skillImport')}</div>
        <input className="br-input" value={skillName} placeholder={props.t('editor.skillName')} onChange={(event) => { setSkillName(event.target.value) }} />
        <textarea className="br-input" rows={3} value={skillText} placeholder="SKILL.md" onChange={(event) => { setSkillText(event.target.value) }} />
        <button
          type="button"
          className="br-btn br-btn--sm"
          disabled={skillName.trim() === '' || skillText.trim() === ''}
          onClick={() => { void runCommand(store, notify, { type: 'bot.import', botId, skills: [{ name: skillName.trim(), content: skillText }] }, props.t, props.t('toast.skillSaved')) }}
        >{props.t('editor.importSkill')}</button>

        {/* The delete entry sits apart at the very bottom: a danger action never shares a row with a save. */}
        <div className="br-editor__danger">
          <button type="button" className="br-btn br-btn--danger br-btn--sm" data-bot-rooms-remove-bot={botId} onClick={() => { props.onRemove(botId, bot.name) }}>{props.t('editor.deleteBot')}</button>
        </div>
      </div>
    </section>
  )
}
