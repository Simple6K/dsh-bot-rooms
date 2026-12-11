/**
 * A bot's backend binding as the forms edit it (decision 4 「bot 只绑 agent」 — no model, no
 * template): the built-in dsh agent loop, or an external CLI agent spoken to over ACP (`cli-acp`:
 * a start command plus one argument per line). Pure draft ↔ wire mapping; `AgentFields.tsx` renders it.
 */
import type { AgentRefDto } from '../../shared/protocol/dto.ts'

export interface AgentDraft {
  readonly kind: AgentRefDto['kind']
  readonly command: string
  readonly argsText: string
}

export const BUILTIN_AGENT: AgentDraft = Object.freeze({ kind: 'dsh-agent', command: '', argsText: '' })

export function agentDraftOf(agent: AgentRefDto): AgentDraft {
  return agent.kind === 'cli-acp' ? { kind: 'cli-acp', command: agent.command, argsText: agent.args.join('\n') } : BUILTIN_AGENT
}

/** The wire value of a draft; undefined while a `cli-acp` draft has no command (its caller keeps the save disabled). */
export function agentRefOf(draft: AgentDraft): AgentRefDto | undefined {
  if (draft.kind === 'dsh-agent') return { kind: 'dsh-agent' }
  const command = draft.command.trim()
  if (command === '') return undefined
  return { kind: 'cli-acp', command, args: draft.argsText.split('\n').map((line) => line.trim()).filter((line) => line !== '') }
}

export function sameAgent(left: AgentRefDto, right: AgentRefDto): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'dsh-agent' || right.kind === 'dsh-agent') return true
  return left.command === right.command && left.args.join('\n') === right.args.join('\n')
}
