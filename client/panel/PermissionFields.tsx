/**
 * The 「权限」 section of the bot editor: the bot-level permission setting (`AgentPermissionSettings` — an
 * optional mode and optional allow rules) as the forms edit it (`permissionDraft.ts`). Product rule: the
 * default is **nothing sent** (the CLI runs on its own local configuration), so the unset state is spelled
 * out; the setting is sent only for the two Claude Code–family kinds, and the other kinds see one line saying
 * so. The host validates on save (refusals are toasted by the caller); the per-line check here only spares a
 * person the round trip.
 */
import type { ReactNode } from 'react'
import {
  PermissionIconAutoReviewRegular,
  PermissionIconFullAccessRegular,
  PermissionIconReadOnlyRegular,
  PermissionIconWorkspaceWriteRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { AGENT_PERMISSION_MODES, type AgentKind } from '../../shared/protocol/enums.ts'
import type { AgentPermissionSettings } from '../../shared/protocol/permission.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { isPermissionMode, permissionAppliesTo, permissionSettingsOf, permissionSummary, samePermissionSettings, type PermissionDraft } from './permissionDraft.ts'

/**
 * Visual mapping for the Claude Code–family modes this room stores. The dsh
 * sandbox presets are different semantics, so this table is an approximation,
 * not a re-labelling of the dsh presets (e.g. `default` still asks per action;
 * `dontAsk` never asks but denies what is not allowlisted).
 */
function PermissionModeIcon({ mode }: { readonly mode: AgentPermissionSettings['mode'] }): ReactNode {
  switch (mode) {
    case 'plan':
    case 'dontAsk':
      return <PermissionIconReadOnlyRegular size={14} />
    case 'default':
    case 'acceptEdits':
      return <PermissionIconWorkspaceWriteRegular size={14} />
    case 'auto':
      return <PermissionIconAutoReviewRegular size={14} />
    case 'bypassPermissions':
      return <PermissionIconFullAccessRegular size={14} />
    default:
      return null
  }
}

/** The two shared pieces (mode select + allow textarea) of a setting; the editor and a member row both render them. */
export function PermissionSettingFields(props: {
  readonly draft: PermissionDraft
  readonly onChange: (next: PermissionDraft) => void
  readonly t: BotRoomsTranslate
  /** A member row is narrow: the labels are left to the row, the bypass warning stays. */
  readonly compact?: boolean
}): ReactNode {
  const { draft } = props
  const modeLabel = (mode: AgentPermissionSettings['mode']): string => props.t(mode === undefined ? 'editor.permissionMode.unset' : `editor.permissionMode.${mode}`)
  return (
    <>
      {!props.compact ? <div className="br-form__label">{props.t('editor.permissionMode')}</div> : null}
      <div className="br-perm__mode">
        {draft.mode !== undefined ? (
          <Tooltip label={modeLabel(draft.mode)} side="top" portal>
            <span className="br-perm__icon" data-bot-rooms-permission-icon={draft.mode}>
              <PermissionModeIcon mode={draft.mode} />
            </span>
          </Tooltip>
        ) : null}
        <select
          className="br-input br-input--sm br-perm__select"
          value={draft.mode ?? ''}
          data-bot-rooms-permission-mode={draft.mode ?? ''}
          onChange={(event) => {
            // Anything but a listed mode (the empty option) means "not set".
            props.onChange({ ...draft, mode: isPermissionMode(event.target.value) ? event.target.value : undefined })
          }}
        >
          <option value="">{modeLabel(undefined)}</option>
          {AGENT_PERMISSION_MODES.map((mode) => <option key={mode} value={mode} data-bot-rooms-permission-mode-option={mode}>{modeLabel(mode)}</option>)}
        </select>
      </div>
      {draft.mode === 'bypassPermissions' ? <div className="br-hint br-hint--danger br-perm__warn" data-bot-rooms-permission-warn="bypassPermissions">{props.t('editor.permissionBypassWarn')}</div> : null}
      {!props.compact ? <div className="br-form__label">{props.t('editor.permissionAllow')}</div> : null}
      <textarea
        className="br-input br-input--sm br-perm__allow"
        rows={props.compact === true ? 2 : 3}
        value={draft.allowText}
        placeholder="Edit&#10;Bash(git:*)"
        data-bot-rooms-permission-allow=""
        onChange={(event) => { props.onChange({ ...draft, allowText: event.target.value }) }}
      />
    </>
  )
}

/** Why a draft cannot be saved, in the UI language; `undefined` when it can. */
export function permissionDraftProblem(draft: PermissionDraft, t: BotRoomsTranslate): string | undefined {
  const result = permissionSettingsOf(draft)
  if (result.ok) return undefined
  if (result.reason === 'rule') return t('editor.permissionRuleInvalid', { line: String(result.line) })
  if (result.reason === 'tooMany') return t('editor.permissionTooMany', { max: String(result.max) })
  return t('editor.permissionInvalid')
}

/** The 「当前已设置」 line of a stored setting; `undefined` when nothing is stored. */
export function permissionCurrentLine(stored: AgentPermissionSettings | undefined, t: BotRoomsTranslate): string | undefined {
  return stored === undefined ? undefined : t('editor.permissionCurrent', { summary: permissionSummary(stored, t) })
}

export function samePermissionDraft(draft: PermissionDraft, stored: AgentPermissionSettings | undefined): boolean {
  const result = permissionSettingsOf(draft)
  return result.ok && samePermissionSettings(result.settings, stored)
}

/**
 * The editor's section: kind gate → the unset line → the controls → save / clear. 「清除」 is one
 * `bot.update { patch: { permission: null } }`; the save sends `null` too when the draft is empty, so the
 * two buttons meet at the same state.
 */
export function PermissionFields(props: {
  readonly kind: AgentKind
  readonly stored: AgentPermissionSettings | undefined
  readonly draft: PermissionDraft
  readonly onChange: (next: PermissionDraft) => void
  readonly onSave: (settings: AgentPermissionSettings) => void
  readonly onClear: () => void
  readonly t: BotRoomsTranslate
}): ReactNode {
  const { draft, stored } = props
  const applies = permissionAppliesTo(props.kind)
  const problem = permissionDraftProblem(draft, props.t)
  const unchanged = samePermissionDraft(draft, stored)
  return (
    <div className="br-perm" data-bot-rooms-permission="" data-bot-rooms-permission-applies={applies ? 'true' : 'false'}>
      <div className="br-form__label">{props.t('editor.permission')}</div>
      {applies ? null : <div className="br-dim br-perm__kind-note" data-bot-rooms-permission-kind-note={props.kind}>{props.t('editor.permissionKindOnly')}</div>}
      {stored === undefined
        ? <div className="br-perm__unset" data-bot-rooms-permission-state="unset">{props.t('editor.permissionUnset')}</div>
        : <div className="br-dim br-perm__current" data-bot-rooms-permission-state="set">{permissionCurrentLine(stored, props.t)}</div>}
      {applies ? (
        <>
          <PermissionSettingFields draft={draft} onChange={props.onChange} t={props.t} />
          {problem !== undefined ? <div className="br-hint br-hint--warn br-perm__problem" data-bot-rooms-permission-problem={problem}>{problem}</div> : null}
          <div className="br-form__row">
            <button
              type="button"
              className="br-btn br-btn--primary br-btn--sm"
              disabled={problem !== undefined || unchanged}
              data-bot-rooms-permission-save=""
              onClick={() => {
                const result = permissionSettingsOf(draft)
                if (!result.ok) return
                // An emptied draft is a clear: the host refuses an empty setting (`{}`).
                if (result.settings === undefined) props.onClear()
                else props.onSave(result.settings)
              }}
            >{props.t('editor.permissionSave')}</button>
            {stored !== undefined ? (
              <button type="button" className="br-btn br-btn--sm" data-bot-rooms-permission-clear="" onClick={() => { props.onClear() }}>{props.t('editor.permissionClear')}</button>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  )
}
