/**
 * 「房间权限」 of one member row (product rule: room level → bot level → nothing sent; the user's reading of the
 * control, 2026-12-14: 「这个房间里 bot 的权限」). The select lists, in order: inherit the bot's setting / send
 * nothing / each permission mode / allow rules only. A pick is one command: a mode is saved at once as this
 * member's room setting (the rules the room already stores for it are kept); 「允许规则」 opens the mode + allow
 * editor inline with its own save. One line under the control says where the effective value comes from.
 * The row is narrow (the right column of the main panel) and wide in the better-sidebar tab (≈ 680 px): nothing
 * here sets a fixed width, rows wrap, so neither column can overflow.
 */
import { useState, type ReactNode } from 'react'
import { AGENT_PERMISSION_MODES } from '../../shared/protocol/enums.ts'
import type { BotDto } from '../../shared/protocol/dto.ts'
import type { AgentPermissionSettings, MemberPermission } from '../../shared/protocol/permission.ts'
import type { BotRoomsLocaleKey, BotRoomsTranslate } from '../locale.ts'
import { runCommand } from '../panel/CreateForms.tsx'
import { PermissionSettingFields, permissionDraftProblem, samePermissionDraft } from '../panel/PermissionFields.tsx'
import {
  MEMBER_PERMISSION_CHOICES, memberChoiceOf, memberPermissionOf, permissionAppliesTo, permissionDraftOf, permissionSettingsOf, permissionSource, permissionSourceLine,
  type MemberPermissionChoice, type PermissionDraft,
} from '../panel/permissionDraft.ts'
import { useToast } from '../panel/toast.tsx'
import { useClientStore } from '../store/react.tsx'

const storedSettingsOf = (stored: MemberPermission | undefined): AgentPermissionSettings | undefined =>
  stored !== undefined && !stored.inherit && 'settings' in stored ? stored.settings : undefined

const TOAST_OF = (choice: MemberPermissionChoice): BotRoomsLocaleKey =>
  choice === 'inherit' ? 'toast.memberPermissionInherited' : choice === 'none' ? 'toast.memberPermissionNone' : 'toast.memberPermissionSaved'

export function MemberPermissionControl(props: {
  readonly roomId: string
  readonly bot: BotDto
  readonly stored: MemberPermission | undefined
  readonly t: BotRoomsTranslate
}): ReactNode {
  const { roomId, bot, stored, t } = props
  const store = useClientStore()
  const { notify } = useToast()
  const storedSettings = storedSettingsOf(stored)
  const storedChoice = memberChoiceOf(stored)
  // The rules editor opens with the draft starting from what the room stores for this member.
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<PermissionDraft>(permissionDraftOf(storedSettings))
  const choice: MemberPermissionChoice = editing ? 'rules' : storedChoice
  const problem = permissionDraftProblem(draft, t)
  const applies = permissionAppliesTo(bot.agent.kind)
  const set = async (permission: MemberPermission, done: string): Promise<boolean> =>
    runCommand(store, notify, { type: 'room.setMemberPermission', roomId, botId: bot.id, permission }, t, done)
  const open = (): void => {
    setDraft(permissionDraftOf(storedSettings))
    setEditing(true)
  }
  const close = (): void => {
    setEditing(false)
    setDraft(permissionDraftOf(storedSettings))
  }
  const pick = (next: MemberPermissionChoice): void => {
    if (next === choice) return
    if (next === 'rules') {
      open()
      return
    }
    const permission = memberPermissionOf(next, storedSettings)
    if (permission === undefined) return
    close()
    void set(permission, t(TOAST_OF(next)))
  }
  const save = async (): Promise<void> => {
    const result = permissionSettingsOf(draft)
    if (!result.ok) return
    // An emptied room setting goes back to inheriting: the host refuses an empty setting.
    const wire: MemberPermission = result.settings === undefined ? { inherit: true } : { inherit: false, settings: result.settings }
    const accepted = await set(wire, t(result.settings === undefined ? 'toast.memberPermissionInherited' : 'toast.memberPermissionSaved'))
    if (accepted) close()
  }
  const source = permissionSource(bot, stored)
  const nothingStored = storedChoice === 'inherit' || storedChoice === 'none'
  return (
    <div className="br-member__perm br-perm" data-bot-rooms-member-permission={bot.id} data-bot-rooms-member-permission-choice={storedChoice}>
      <div className="br-perm__row">
        <span className="br-perm__label">{t('members.roomPermission')}</span>
        <select
          className="br-input br-input--sm br-perm__select"
          value={choice}
          data-bot-rooms-member-permission-select=""
          onChange={(event) => {
            const picked = event.target.value
            if ((MEMBER_PERMISSION_CHOICES as readonly string[]).includes(picked)) pick(picked as MemberPermissionChoice)
          }}
        >
          <optgroup label={t('members.permGroup.source')}>
            <option value="inherit" data-bot-rooms-member-permission-option="inherit">{t('members.perm.inherit')}</option>
            <option value="none" data-bot-rooms-member-permission-option="none">{t('members.perm.none')}</option>
          </optgroup>
          <optgroup label={t('members.permGroup.mode')}>
            {AGENT_PERMISSION_MODES.map((mode) => <option key={mode} value={mode} data-bot-rooms-member-permission-option={mode}>{t(`editor.permissionMode.${mode}`)}</option>)}
          </optgroup>
          <optgroup label={t('members.permGroup.rules')}>
            <option value="rules" data-bot-rooms-member-permission-option="rules">{t('members.perm.rules')}</option>
          </optgroup>
        </select>
        {editing && nothingStored ? <span className="br-dim br-perm__unsaved" data-bot-rooms-member-permission-unsaved="">{t('members.permUnsaved')}</span> : null}
        {/* A stored room setting is already what the select shows, so picking it again cannot open the editor: a button does. */}
        {!editing && !nothingStored ? (
          <button type="button" className="br-btn br-btn--ghost br-btn--sm" data-bot-rooms-member-permission-edit="" onClick={open}>{t('members.permRules')}</button>
        ) : null}
      </div>
      {!editing && storedSettings?.mode === 'bypassPermissions' ? <div className="br-hint br-hint--danger br-perm__problem">{t('editor.permissionBypassWarn')}</div> : null}
      {editing ? (
        <>
          <PermissionSettingFields draft={draft} onChange={setDraft} t={t} compact />
          {problem !== undefined ? <div className="br-hint br-hint--warn br-perm__problem" data-bot-rooms-permission-problem={problem}>{problem}</div> : null}
          <div className="br-perm__row">
            <button
              type="button"
              className="br-btn br-btn--primary br-btn--sm"
              disabled={problem !== undefined || samePermissionDraft(draft, storedSettings)}
              data-bot-rooms-member-permission-save=""
              onClick={() => { void save() }}
            >{t('editor.permissionSave')}</button>
            <button
              type="button"
              className="br-btn br-btn--sm"
              data-bot-rooms-member-permission-cancel=""
              onClick={close}
            >{t('form.cancel')}</button>
          </div>
        </>
      ) : null}
      <div className="br-perm__effective" data-bot-rooms-member-permission-effective={source.kind === 'settings' ? source.from : 'none'}>
        {permissionSourceLine(source, t)}
        {applies ? null : <span className="br-dim"> · {t('editor.permissionKindOnly')}</span>}
      </div>
    </div>
  )
}
