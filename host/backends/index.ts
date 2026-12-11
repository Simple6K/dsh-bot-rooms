/**
 * Backend registry for the composition root: which adapter serves which `AgentRef.kind`, plus the
 * shared `GitWorktree`. `cli-acp` (S7) has no adapter in this build: such bots get
 * `BackendUnavailable` and their turns fail with a visible system post.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { BotBackend, BotBackendInput } from '../ports.ts'
import { createDshAgentBackend, type DshAgentBackendOptions } from './dsh-agent/index.ts'
import { createGitWorktree } from './git/index.ts'
import type { BackendRegistry, Log } from '../app/index.ts'

export type { BackendRegistry }

export interface BackendsOptions extends Omit<DshAgentBackendOptions, 'ctx'> {
  readonly ctx: Context
  readonly log?: Log | undefined
  readonly worktree?: Parameters<typeof createGitWorktree>[0] | undefined
}

export function createBackends(options: BackendsOptions): BackendRegistry {
  const log = options.log ?? (() => undefined)
  let dshAgent: BotBackend | undefined
  const backendFor = (bot: BotBackendInput['bot']): BotBackend | undefined => {
    if (bot.agent.kind === 'dsh-agent') {
      dshAgent ??= createDshAgentBackend({ ...options, log })
      return dshAgent
    }
    log('backend.missing', { botId: bot.id, kind: bot.agent.kind })
    return undefined
  }
  return {
    backendFor,
    // The dsh-agent loop runs no workers (design 3.5: workers are the cli-acp adapter's job).
    openWorker: undefined,
    worktree: createGitWorktree(options.worktree),
  }
}
