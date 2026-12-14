/**
 * Permission settings as the forms edit them (product rule `shared/protocol/permission.ts`): a bot-level
 * setting (`mode` + `allow` rules, one per line in the textarea) and a room member's choice (inherit the
 * bot's setting / send nothing / a permission mode of its own in this room / allow rules only). Pure draft ↔
 * wire mapping, the same role
 * `agentDraft.ts` plays for the backend binding; `PermissionFields.tsx` (editor) and `MembersTab.tsx` render it.
 *
 * Nothing here decides what is sent: `effectivePermission` (`shared/domain/permissions.ts`) is the one rule the
 * host and this client share, and the client only uses it to say where the effective value comes from.
 */
import { effectivePermission } from '../../shared/domain/permissions.ts'
import { AGENT_PERMISSION_MODES, PERMISSION_SETTINGS_KINDS, type AgentPermissionMode, type AgentKind } from '../../shared/protocol/enums.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { AgentPermissionSettingsSchema, PERMISSION_RULE_RE, type AgentPermissionSettings, type MemberPermission } from '../../shared/protocol/permission.ts'
import type { BotRoomsTranslate } from '../locale.ts'

export interface PermissionDraft {
  /** `undefined` = not set (nothing is sent for the mode). */
  readonly mode: AgentPermissionMode | undefined
  /** One allow rule per line, as typed. */
  readonly allowText: string
}

export const EMPTY_PERMISSION_DRAFT: PermissionDraft = Object.freeze({ mode: undefined, allowText: '' })

export function permissionDraftOf(settings: AgentPermissionSettings | undefined): PermissionDraft {
  if (settings === undefined) return EMPTY_PERMISSION_DRAFT
  return { mode: settings.mode, allowText: (settings.allow ?? []).join('\n') }
}

export function isPermissionMode(value: string): value is AgentPermissionMode {
  return (AGENT_PERMISSION_MODES as readonly string[]).includes(value)
}

/** Whether the backend sends a setting for this kind (this round: the two Claude Code–family kinds only). */
export function permissionAppliesTo(kind: AgentKind | string): boolean {
  return (PERMISSION_SETTINGS_KINDS as readonly string[]).includes(kind)
}

/** The rule list of a textarea: trimmed, one per non-empty line, in typing order. */
export function allowRulesOf(allowText: string): readonly string[] {
  return allowText.split('\n').map((line) => line.trim()).filter((line) => line !== '')
}

export type PermissionDraftResult =
  | { readonly ok: true; /** `undefined` = nothing is set: the editor sends `null` (clear) for it. */ readonly settings: AgentPermissionSettings | undefined }
  | { readonly ok: false; readonly reason: 'rule'; readonly line: number }
  | { readonly ok: false; readonly reason: 'tooMany'; readonly max: number }
  /** The wire schema refused something the per-line check does not cover; the host would refuse it too. */
  | { readonly ok: false; readonly reason: 'invalid' }

/**
 * The wire value of a draft. The per-line check names the offending line; the wire schema is then the
 * authority (one rule set with the host — a value that passes here is accepted by `bot.update`).
 */
export function permissionSettingsOf(draft: PermissionDraft): PermissionDraftResult {
  const rules = allowRulesOf(draft.allowText)
  // The line number is the textarea's, not the filtered list's, so the hint names the row a person sees.
  const lines = draft.allowText.split('\n')
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!.trim()
    if (line !== '' && !(line.length <= LIMITS.permissionRuleMaxChars && PERMISSION_RULE_RE.test(line))) return { ok: false, reason: 'rule', line: at + 1 }
  }
  if (rules.length > LIMITS.permissionAllowMax) return { ok: false, reason: 'tooMany', max: LIMITS.permissionAllowMax }
  if (draft.mode === undefined && rules.length === 0) return { ok: true, settings: undefined }
  const candidate = { ...(draft.mode === undefined ? {} : { mode: draft.mode }), ...(rules.length === 0 ? {} : { allow: [...rules] }) }
  const parsed = AgentPermissionSettingsSchema.safeParse(candidate)
  return parsed.success ? { ok: true, settings: parsed.data } : { ok: false, reason: 'invalid' }
}

/** Whether two settings are the same edit (a duplicated rule does not count; the rule order does — a reorder is a change worth a save). */
export function samePermissionSettings(left: AgentPermissionSettings | undefined, right: AgentPermissionSettings | undefined): boolean {
  const norm = (settings: AgentPermissionSettings | undefined): string => {
    if (settings === undefined) return ''
    const rules = [...new Set(settings.allow ?? [])]
    return `${settings.mode ?? ''}\n${rules.join('\n')}`
  }
  return norm(left) === norm(right)
}

/** One line naming what a setting holds, for the 「当前已设置」 line and the member's 「生效」 line. */
export function permissionSummary(settings: AgentPermissionSettings, t: BotRoomsTranslate): string {
  const parts: string[] = []
  if (settings.mode !== undefined) parts.push(t('editor.permissionSummaryMode', { mode: settings.mode }))
  if (settings.allow !== undefined && settings.allow.length > 0) parts.push(t('editor.permissionSummaryAllow', { count: String(settings.allow.length) }))
  return parts.join(' · ')
}

/**
 * What the member row's 「房间权限」 select offers, in this order: where the setting comes from (inherit the
 * bot's / send nothing), then the permission mode this bot runs with in this room — the room's own setting,
 * saved the moment it is picked — and last 「只设允许规则」 for a room setting that holds rules without a mode.
 * `inherit` is also how a room setting is cleared.
 */
export type MemberPermissionChoice = 'inherit' | 'none' | AgentPermissionMode | 'rules'

export const MEMBER_PERMISSION_CHOICES: readonly MemberPermissionChoice[] = Object.freeze(['inherit', 'none', ...AGENT_PERMISSION_MODES, 'rules'])

export function memberChoiceOf(permission: MemberPermission | undefined): MemberPermissionChoice {
  if (permission === undefined || permission.inherit) return 'inherit'
  if (!('settings' in permission)) return 'none'
  return permission.settings.mode ?? 'rules'
}

/**
 * The wire value of a pick. A mode keeps the rules the room already stores for this member and replaces only
 * the mode; `rules` without a stored setting has no wire value (the row opens its editor instead of saving).
 */
export function memberPermissionOf(choice: MemberPermissionChoice, settings: AgentPermissionSettings | undefined): MemberPermission | undefined {
  if (choice === 'inherit') return { inherit: true }
  if (choice === 'none') return { inherit: false }
  if (choice === 'rules') return settings === undefined ? undefined : { inherit: false, settings }
  const { mode: _previous, ...rest } = settings ?? {}
  return { inherit: false, settings: { ...rest, mode: choice } }
}

/** Where the effective value of a member comes from; the values are `effectivePermission`'s, the source is the row's. */
export type PermissionSource =
  | { readonly kind: 'none' }
  | { readonly kind: 'settings'; readonly from: 'room' | 'bot'; readonly mode: AgentPermissionMode | undefined; readonly allow: readonly string[] | undefined }

/** `effectivePermission` plus the level it was taken from (room replaces bot; 「不下发」 beats both). */
export function permissionSource(
  bot: { readonly permission?: AgentPermissionSettings | undefined },
  memberPermission: MemberPermission | undefined,
): PermissionSource {
  const effective = effectivePermission(bot, { permission: memberPermission })
  if (effective.kind === 'none') return { kind: 'none' }
  return { kind: 'settings', from: memberPermission !== undefined && !memberPermission.inherit ? 'room' : 'bot', mode: effective.mode, allow: effective.allow }
}

/**
 * The member row's 「生效：…」 line: where the effective value comes from, then what it holds (the head
 * alone when the setting holds nothing displayable).
 */
export function permissionSourceLine(source: PermissionSource, t: BotRoomsTranslate): string {
  if (source.kind === 'none') return t('members.permEffective.none')
  const what: AgentPermissionSettings = {
    ...(source.mode === undefined ? {} : { mode: source.mode }),
    ...(source.allow === undefined ? {} : { allow: [...source.allow] }),
  }
  const head = t(source.from === 'room' ? 'members.permEffective.room' : 'members.permEffective.bot')
  const summary = permissionSummary(what, t)
  return summary === '' ? head : `${head} · ${summary}`
}
