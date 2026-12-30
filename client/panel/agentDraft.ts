/**
 * A bot's backend binding as the forms edit it (decision 4 「bot 只绑 agent」 — no model, no
 * template): the built-in dsh agent loop, or one of the external CLI kinds (`codex`, `cli-acp`, `claude-code`,
 * `ccb-dev`: a start command plus one argument per line). Pure draft ↔ wire mapping; `AgentFields.tsx`
 * renders it. The kinds differ only by table row (`AGENT_KINDS` / `AGENT_DEFAULT_COMMANDS`), never by
 * a branch on one kind's name.
 */
import type { AgentRefDto } from '../../shared/protocol/dto.ts'
import { AGENT_DEFAULT_COMMANDS, AGENT_KINDS, type AgentKind, type ExternalAgentKind } from '../../shared/protocol/enums.ts'
import type { BotRoomsTranslate } from '../locale.ts'

export interface AgentDraft {
  readonly kind: AgentRefDto['kind']
  readonly command: string
  readonly argsText: string
}

export const BUILTIN_AGENT: AgentDraft = Object.freeze({ kind: 'dsh-agent', command: '', argsText: '' })

/**
 * The selector's order (product decision): DSH 自带, Antigravity, Codex, Claude Code, CCB Dev, ACP CLI. A kind added to
 * the enum without a row here turns `SelectorListsEveryAgentKind` into `never`.
 */
const SELECTOR_ORDER = ['dsh-agent', 'antigravity', 'codex', 'claude-code', 'ccb-dev', 'cli-acp'] as const
export type SelectorListsEveryAgentKind = [Exclude<AgentKind, (typeof SELECTOR_ORDER)[number]>] extends [never] ? true : never
export const AGENT_KIND_LIST: readonly AgentKind[] = Object.freeze([...SELECTOR_ORDER])

/** The short display name of a binding for the bot list and member rows (「Claude Code」「CCB Dev」, never a generic「外部 agent」). */
export function agentNameOf(agent: Pick<AgentRefDto, 'kind'>, t: BotRoomsTranslate): string {
  return t(`agent.${agent.kind}`)
}

export function isExternalAgentKind(kind: AgentRefDto['kind']): kind is ExternalAgentKind {
  return kind !== 'dsh-agent'
}

export function isAgentKind(value: string): value is AgentKind {
  return (AGENT_KINDS as readonly string[]).includes(value)
}

/** The defaults the selector pre-fills; a command equal to one of them is "not typed by hand". */
export const CHATGPT_MAC_CODEX = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
const PREFILLED_COMMANDS: readonly string[] = [...Object.values(AGENT_DEFAULT_COMMANDS), CHATGPT_MAC_CODEX].filter(command => command !== '')

/** Whether `command` is nothing, or another kind's pre-filled default: only then does a newly picked kind pre-fill its own default. */
function isPristineCommand(command: string, kind: ExternalAgentKind): boolean {
  const trimmed = command.trim()
  return trimmed === '' || (trimmed !== AGENT_DEFAULT_COMMANDS[kind] && PREFILLED_COMMANDS.includes(trimmed))
}

/** The draft after a person picks `kind` in the selector: `antigravity` → `agy`, `claude-code` → `claude`, `ccb-dev` → `ccb-dev`, `cli-acp` → typed by hand. */
export function agentDraftOfKind(kind: AgentRefDto['kind'], current: AgentDraft = BUILTIN_AGENT): AgentDraft {
  if (kind === 'dsh-agent') return BUILTIN_AGENT
  const resetArgs = (kind === 'codex') !== (current.kind === 'codex') || (kind === 'antigravity') !== (current.kind === 'antigravity')
  return {
    kind,
    command: isPristineCommand(current.command, kind) ? AGENT_DEFAULT_COMMANDS[kind] : current.command,
    argsText: resetArgs ? '' : current.argsText,
  }
}

export function agentDraftOf(agent: AgentRefDto): AgentDraft {
  return agent.kind === 'dsh-agent' ? BUILTIN_AGENT : { kind: agent.kind, command: agent.command, argsText: agent.args.join('\n') }
}

/** The wire value of a draft; undefined while an external draft has no command (its caller keeps the save disabled). */
export function agentRefOf(draft: AgentDraft): AgentRefDto | undefined {
  if (draft.kind === 'dsh-agent') return { kind: 'dsh-agent' }
  const command = draft.command.trim()
  if (command === '') return undefined
  return { kind: draft.kind, command, args: draft.argsText.split('\n').map((line) => line.trim()).filter((line) => line !== '') }
}

export function sameAgent(left: AgentRefDto, right: AgentRefDto): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'dsh-agent' || right.kind === 'dsh-agent') return true
  return left.command === right.command && left.args.join('\n') === right.args.join('\n')
}
