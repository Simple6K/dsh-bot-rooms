/**
 * Permission settings of an agent (`AgentPermissionSettings`) and a room member's tri-state (`MemberPermission`).
 *
 * Product rule (three levels, highest first): a room's setting for one member bot, else the bot's own setting,
 * else nothing is sent and the CLI runs on its own local configuration. "Nothing sent" is the default and must
 * be what happens with no configuration at all, so every field here is optional and nothing carries a default.
 *
 * The modes and the rule syntax are the Claude Code–family CLI's own (`--permission-mode`, `--allowedTools`;
 * `docs/ref/evidence/ccb-dev-prompt-channel.md` 「权限设置 flag（实测）」). Only `PERMISSION_SETTINGS_KINDS` are sent
 * them; the other kinds may store them.
 */
import { z } from 'zod'
import { AGENT_PERMISSION_MODES } from './enums.ts'
import { LIMITS } from './limits.ts'

/**
 * One allow rule: a tool name, optionally one parenthesized specifier (`Bash(git:*)`, `Read(//srv/**)`). The CLI
 * splits a list on commas and spaces outside the parentheses (`parseToolListFromCLI`), so a rule with an
 * unbalanced parenthesis or a control character could not be sent safely; the backend joins the rules with commas
 * and relies on this shape.
 */
export const PERMISSION_RULE_SOURCE = '^[A-Za-z0-9_][A-Za-z0-9_.:-]*(\\([^()\\u0000-\\u001f\\u007f]*\\))?$'
export const PERMISSION_RULE_RE = new RegExp(PERMISSION_RULE_SOURCE, 'u')

const rule = z.string().trim().min(1).max(LIMITS.permissionRuleMaxChars).regex(PERMISSION_RULE_RE, 'a tool name, optionally followed by one (specifier)')

export const AgentPermissionSettingsSchema = z.object({
  mode: z.enum(AGENT_PERMISSION_MODES).optional(),
  /** Deduplicated on arrival, order kept; the CLI is sent them comma-joined. */
  allow: z.array(rule).max(LIMITS.permissionAllowMax).transform((rules) => [...new Set(rules)]).optional(),
}).refine((settings) => settings.mode !== undefined || (settings.allow !== undefined && settings.allow.length > 0), { message: 'a permission setting names a mode, allow rules, or both', path: [] })
export type AgentPermissionSettings = z.infer<typeof AgentPermissionSettingsSchema>

/**
 * A room's setting for one member bot. `inherit` is the only discriminator: `true` = not set here, fall through
 * to the bot; `false` alone = send nothing even when the bot has a setting; `false` + `settings` = send these.
 * The variants are strict: an unknown key (a mistyped `settings`) must not silently turn "send these" into "send
 * nothing" — the bare `{ inherit: false }` is tried first and would otherwise match and drop it. A plain union, not
 * `discriminatedUnion`: two variants share the discriminator value `false`.
 */
export const MemberPermissionSchema = z.union([
  z.strictObject({ inherit: z.literal(true) }),
  z.strictObject({ inherit: z.literal(false) }),
  z.strictObject({ inherit: z.literal(false), settings: AgentPermissionSettingsSchema }),
])
export type MemberPermission = z.infer<typeof MemberPermissionSchema>

/** Per member bot id; only members with an explicit (non-inherit) setting are listed. */
export const MemberPermissionMapSchema = z.record(z.string().min(1), MemberPermissionSchema)
export type MemberPermissionMap = z.infer<typeof MemberPermissionMapSchema>
