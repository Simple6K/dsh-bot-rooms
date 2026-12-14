/**
 * The three-level permission rule (product rule, `shared/protocol/permission.ts`): a room's setting for one
 * member bot, else the bot's own setting, else nothing is sent and the agent runs on its own local configuration.
 * Pure: the host hands in what it stored, the backend turns the result into start flags.
 */
import type { AgentPermissionMode, AgentPermissionSettings, Bot } from './types.ts'

export type EffectivePermission =
  | { readonly kind: 'none' }
  | {
    readonly kind: 'settings'
    /** Absent (`undefined`) = not sent. */
    readonly mode: AgentPermissionMode | undefined
    /** Absent (`undefined`) = not sent; otherwise a fresh, de-duplicated list. */
    readonly allow: readonly string[] | undefined
  }

/**
 * What the host hands in for the member bot. Loosely typed on purpose (the stored tri-state `MemberPermission`
 * fits, and so does an object literal built at the call site); `inherit: false` without `settings` is "send nothing".
 */
export interface MemberPermissionInput {
  readonly inherit: boolean
  readonly settings?: AgentPermissionSettings | undefined
}

/**
 * A setting with nothing in it (no mode, no rules, an empty rule list) is "not set": a stored `{}` must read
 * the same as an absent setting, or the next level would never be reached.
 */
export function normalizePermissionSettings(settings: AgentPermissionSettings | undefined): AgentPermissionSettings | undefined {
  if (settings === undefined) return undefined
  const mode = settings.mode
  const allow = settings.allow === undefined ? undefined : [...new Set(settings.allow)]
  if (mode === undefined && (allow === undefined || allow.length === 0)) return undefined
  return { ...(mode === undefined ? {} : { mode }), ...(allow === undefined || allow.length === 0 ? {} : { allow }) }
}

/**
 * `bot` is the member bot's own record; `member` is what the room stored for it (`undefined` = the room has no
 * setting for it, i.e. inherit). Room level: inherit → the bot's setting; `{ inherit: false }` → nothing is sent
 * even when the bot has a setting; `{ inherit: false, settings }` → those settings (they replace the bot's, they
 * do not merge with them).
 */
export function effectivePermission(
  bot: Pick<Bot, 'permission'>,
  member?: { readonly permission?: MemberPermissionInput | undefined } | undefined,
): EffectivePermission {
  const roomLevel = member?.permission
  const settings = roomLevel !== undefined && !roomLevel.inherit ? normalizePermissionSettings(roomLevel.settings) : normalizePermissionSettings(bot.permission)
  if (settings === undefined) return { kind: 'none' }
  return { kind: 'settings', mode: settings.mode, allow: settings.allow }
}
