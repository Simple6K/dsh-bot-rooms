/**
 * 「房间权限」 of one member row (product rule: room level → bot level → nothing sent): a compact tri-state
 * select — inherit the bot's setting / send nothing / a room-specific setting — and one line saying where the
 * effective value comes from. 「继承」 and 「不下发」 are one command each on pick; 「房间专属设置」 expands the
 * mode + allow editor inline with its own save (a stored room setting gets an 「编辑」 button to reopen it).
 * The row is narrow (the right column of the main panel) and wide in the better-sidebar tab (≈ 680 px): nothing
 * here sets a fixed width, rows wrap, so neither column can overflow.
 */
import { useState, type ReactNode } from 'react'
import type { BotDto } from '../../shared/protocol/dto.ts'
import type { AgentPermissionSettings, MemberPermission } from '../../shared/protocol/permission.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { runCommand } from '../panel/CreateForms.tsx'
import { PermissionSettingFields, permissionDraftProblem, samePermissionDraft } from '../panel/PermissionFields.tsx'
import {
  MEMBER_PERMISSION_CHOICES, memberChoiceOf, memberPermissionOf, permissionAppliesTo, permissionDraftOf, permissionSettingsOf, permissionSource, permissionSourceLine,
  type MemberPermissionChoice, type PermissionDraft,
} from '../panel/permissionDraft.ts'
import { useToast } from '../panel/toast.tsx'
import { useClientStore } from '../store/react.tsx'

const CHOICE_LABEL = {
  inherit: 'members.perm.inherit',
  none: 'members.perm.none',
  settings: 'members.perm.settings',
} as const satisfies Record<MemberPermissionChoice, string>

const storedSettingsOf = (stored: MemberPermission | undefined): AgentPermissionSettings | undefined =>
  stored !== undefined && !stored.inherit && 'settings' in stored ? stored.settings : undefined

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
  // 「房间专属设置」 opens the editor; the draft starts from what the room stores for this member.
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<PermissionDraft>(permissionDraftOf(storedSettings))
  const choice: MemberPermissionChoice = editing ? 'settings' : storedChoice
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
    if (next === 'settings') {
      open()
      return
    }
    const permission = memberPermissionOf(next, undefined)
    if (permission === undefined) return
    close()
    void set(permission, t(next === 'inherit' ? 'toast.memberPermissionInherited' : 'toast.memberPermissionNone'))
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
          {MEMBER_PERMISSION_CHOICES.map((option) => <option key={option} value={option} data-bot-rooms-member-permission-option={option}>{t(CHOICE_LABEL[option])}</option>)}
        </select>
        {editing && storedChoice !== 'settings' ? <span className="br-dim br-perm__unsaved" data-bot-rooms-member-permission-unsaved="">{t('members.permUnsaved')}</span> : null}
        {/* A stored room setting shows as picked already, so the select cannot reopen its editor: a button does. */}
        {!editing && storedChoice === 'settings' ? (
          <button type="button" className="br-btn br-btn--ghost br-btn--sm" data-bot-rooms-member-permission-edit="" onClick={open}>{t('members.permEdit')}</button>
        ) : null}
      </div>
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
