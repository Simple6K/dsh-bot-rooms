/**
 * Backend registry for the composition root: which adapter serves which `AgentRef.kind`, plus the
 * shared `GitWorktree` and the home-skills mount. `dsh-agent` serves `kind:'dsh-agent'`; `cli-acp`
 * (S7) serves `kind:'cli-acp'` unless the `cliAcp.enabled` switch is off — then such bots have no
 * backend and turns fail with `BackendUnavailable` (the bot DTO carries `backendUnavailable` for
 * the UI). Workers run on the bot's own adapter: cli-acp spawns a process (design 3.5), dsh-agent
 * starts an independent agent session with the worker tools in its scope (S6).
 */
import type { Context } from '@deepseek-ai/cordis'
import { BackendOpenError, type BotBackend, type BotBackendInput, type DisposableBackend, type WorkerInput, type WorkerSession } from '../ports.ts'
import { dataPath } from '../storage/dsh-home.ts'
import type { SkillFile } from '../storage/home.ts'
import { createDshAgentBackend, type DshAgentBackendOptions } from './dsh-agent/index.ts'
import { createCliAcpBackend, type CliAcpLimits, type EnvSource, type Log as CliAcpLog, type SpawnLike } from './cli-acp/index.ts'
import { createGitWorktree } from './git/index.ts'
import { createSkillsHome, type SkillsHome } from './skills-home/index.ts'
import type { BackendRegistry, Log } from '../app/index.ts'

export type { BackendRegistry }

export interface CliAcpOptions {
  /** Config switch (design S7 "配置禁 cli-acp → bot 标「后端不可用」"); default on. */
  readonly enabled?: boolean | undefined
  /** `ctx.subprocess.spawn`; absent → every open fails `BackendOpenError('no-factory')`. */
  readonly spawn?: SpawnLike | undefined
  /** Explicit child env merged after the seam's scrub (`DSH_BOT_ROOMS_TOKEN`, `…_CLI_URL`, `…_CLI`); a function is read per spawn. */
  readonly env?: EnvSource | undefined
  /** Absolute path of the `bot-rooms` script told to the agent in its prompt. */
  readonly cliPath?: string | undefined
  /** Last ACP session id of the bot (`backends` table row of kind `cli-acp`). */
  readonly knownSession?: ((botId: string) => string | undefined) | undefined
  readonly onSession?: ((botId: string, sessionId: string) => void) | undefined
  readonly limits?: Partial<CliAcpLimits> | undefined
  /** cwd of a bot without working dirs and without a room default; default: `$DSH_HOME/data/dsh-bot-rooms/cwd/<botId>` (decision 13). */
  readonly fallbackCwd?: ((bot: BotBackendInput['bot']) => string) | undefined
  /** Per-spawn CLI tokens bound to the bot / dispatch (`host/cli` `CliIdentityRegistry`). */
  readonly issueToken?: ((identity: { readonly botId: string; readonly dispatchId: string | undefined }) => string) | undefined
  readonly revokeToken?: ((token: string) => void) | undefined
}

export interface SkillsHomeCallbacks {
  /** The bot's `skills/<name>/SKILL.md` files (`BotHomes.listSkills`); read lazily per catalog request. */
  readonly readSkills: (botId: string) => Promise<readonly SkillFile[]>
  /** Absolute `skills/` directory of the bot home (`BotHomes.skillsDir`). */
  readonly skillsDir: (botId: string) => string
}

export interface BackendsOptions extends Omit<DshAgentBackendOptions, 'ctx' | 'log' | 'skills'> {
  readonly ctx: Context
  readonly log?: Log | undefined
  readonly worktree?: Parameters<typeof createGitWorktree>[0] | undefined
  readonly cliAcp?: CliAcpOptions | undefined
  /** Home skills mount (`backends/skills-home`); absent → the dsh-agent adapter mounts nothing. */
  readonly skillsHome?: SkillsHomeCallbacks | undefined
}

export function createBackends(options: BackendsOptions): BackendRegistry {
  const log = options.log ?? (() => undefined)
  let dshAgent: BotBackend | undefined
  const cliEnabled = options.cliAcp?.enabled !== false
  let hasPending: (botId: string) => boolean = () => false
  let cliAcp: ReturnType<typeof createCliAcpBackend> | undefined
  const skills: SkillsHome | undefined = options.skillsHome === undefined
    ? undefined
    : createSkillsHome({ ...options.skillsHome, log })
  const cliAcpBackend = (): ReturnType<typeof createCliAcpBackend> => {
    cliAcp ??= createCliAcpBackend({
      spawn: options.cliAcp?.spawn,
      env: options.cliAcp?.env,
      cliPath: options.cliAcp?.cliPath,
      limits: options.cliAcp?.limits,
      readSoul: options.readSoul,
      readMemory: options.readMemory,
      knownSession: options.cliAcp?.knownSession,
      onSession: options.cliAcp?.onSession,
      isAllowed: options.isAllowed,
      hasPending: (botId) => hasPending(botId),
      // Decision 13: plugin data lives under `$DSH_HOME/data/dsh-bot-rooms/`, never a new top-level directory in the home.
      fallbackCwd: options.cliAcp?.fallbackCwd ?? ((bot: BotBackendInput['bot']) => dataPath('dsh-bot-rooms', 'cwd', bot.id)),
      issueToken: options.cliAcp?.issueToken,
      revokeToken: options.cliAcp?.revokeToken,
      log: log as CliAcpLog,
    })
    return cliAcp
  }
  const backendFor = (bot: BotBackendInput['bot']): BotBackend | undefined => {
    if (bot.agent.kind === 'dsh-agent') {
      dshAgent ??= createDshAgentBackend({ ...options, ...(skills === undefined ? {} : { skills }), log })
      return dshAgent
    }
    if (cliEnabled) return cliAcpBackend()
    log('backend.disabled', { botId: bot.id, kind: bot.agent.kind })
    return undefined
  }
  return {
    backendFor,
    // Each adapter runs its own workers (design 3.5); the adapter is built lazily per bot kind.
    openWorker: async (input: BotBackendInput, worker: WorkerInput): Promise<WorkerSession> => {
      const backend = backendFor(input.bot)
      if (backend === undefined) throw new BackendOpenError('config', false, `agent kind '${input.bot.agent.kind}' has no backend`)
      return backend.openWorker(input, worker)
    },
    skills,
    worktree: createGitWorktree(options.worktree),
    attach(hooks) {
      hasPending = hooks.hasPending
    },
    async dispose() {
      const failures: unknown[] = []
      await (dshAgent as (BotBackend & Partial<DisposableBackend>) | undefined)?.dispose?.().catch((error: unknown) => { failures.push(error) })
      await cliAcp?.dispose().catch((error: unknown) => { failures.push(error) })
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, 'backends teardown failed')
    },
  }
}
