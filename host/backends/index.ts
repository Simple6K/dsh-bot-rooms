/**
 * Backend registry for the composition root: which adapter serves which `AgentRef.kind`, plus the
 * shared `GitWorktree` and the home-skills mount. `dsh-agent` serves `kind:'dsh-agent'`; `cli-acp`
 * (S7) serves `kind:'cli-acp'`; Codex uses app-server over stdio; `backends/claude-stream-json` serves both `kind:'claude-code'` and
 * `kind:'ccb-dev'` (it reads the kind off the bot — two kinds, one protocol). An external backend
 * whose switch is off gives no backend: turns fail with `BackendUnavailable` (the bot DTO carries
 * `backendUnavailable` for the UI). Workers run on the bot's own adapter: the external backends
 * spawn a process (design 3.5), dsh-agent starts an independent agent session with the worker tools
 * in its scope (S6). `forgetBot` (design 002 S4) is the one entry a deleted bot's runtime goes through:
 * every built adapter's `disposeBot`, then the bot's `backends` row.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { CliPromptReply } from '../../shared/protocol/cli.ts'
import type { BackendKind } from '../../shared/protocol/enums.ts'
import { effectivePermission, type EffectivePermission } from '../../shared/domain/permissions.ts'
import { exhaustive } from '../../shared/domain/protocol-mapping.ts'
import type { MemberPermission } from '../../shared/domain/types.ts'
import { BackendOpenError, type BotBackend, type BotBackendInput, type DisposableBackend, type SessionRecorder, type WorkerInput, type WorkerSession } from '../ports.ts'
import { dataPath } from '../storage/dsh-home.ts'
import type { SkillFile } from '../storage/home.ts'
import { createAntigravityBackend, type AntigravityBackendOptions } from './antigravity/index.ts'
import { createClaudeStreamJsonBackend, type ClaudeStreamJsonLimits, type PromptRequestInfo } from './claude-stream-json/index.ts'
import { createCliAcpBackend, type CliAcpLimits, type EnvSource, type Log as CliAcpLog, type SpawnLike } from './cli-acp/index.ts'
import { createCodexBackend, type CodexOptions } from './codex/index.ts'
import { createDshAgentBackend, type DshAgentBackendOptions } from './dsh-agent/index.ts'
import { createGitWorktree } from './git/index.ts'
import { causeOf, type SpawnIdentity } from './process.ts'
import { createSkillsHome, type SkillsHome } from './skills-home/index.ts'
import type { BackendRegistry, Log } from '../app/index.ts'
import type { McpQuestionHandler } from '../cli/mcp.ts'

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
  /** Last ACP session id of the bot in the room (`backends` table row of kind `cli-acp`; one session per bot per room, design 003). */
  readonly knownSession?: ((botId: string, roomId: string | undefined) => string | undefined) | undefined
  readonly onSession?: SessionRecorder | undefined
  readonly limits?: Partial<CliAcpLimits> | undefined
  /** cwd of a bot without working dirs and without a room default; default: `$DSH_HOME/data/dsh-bot-rooms/cwd/<botId>` (decision 13). */
  readonly fallbackCwd?: ((bot: BotBackendInput['bot']) => string) | undefined
  /** Per-spawn CLI tokens bound to the bot / dispatch / room (`host/cli` `CliIdentityRegistry`). */
  readonly issueToken?: ((identity: SpawnIdentity) => string) | undefined
  readonly revokeToken?: ((token: string) => void) | undefined
  /** The room's allowlist; default `BackendsOptions.isAllowed` (the Facade's approval module). */
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
}

/** The same seam for the stream-json backend (`claude-code` + `ccb-dev`); it holds no kind — the bot does. */
export interface ClaudeStreamJsonOptions {
  /** Off → such bots have no backend (`BackendUnavailable`, the bot shows「后端不可用」); default on. */
  readonly enabled?: boolean | undefined
  readonly spawn?: SpawnLike | undefined
  readonly env?: EnvSource | undefined
  readonly cliPath?: string | undefined
  /** Last session id of the bot in the room (`backends` table row whose kind is the bot's; one session per bot per room, design 003). */
  readonly knownSession?: ((botId: string, roomId: string | undefined) => string | undefined) | undefined
  readonly onSession?: SessionRecorder | undefined
  readonly limits?: Partial<ClaudeStreamJsonLimits> | undefined
  readonly fallbackCwd?: ((bot: BotBackendInput['bot']) => string) | undefined
  readonly issueToken?: ((identity: SpawnIdentity) => string) | undefined
  readonly revokeToken?: ((token: string) => void) | undefined
  /** S6: the room's allowlist (`facade.approval.isAllowed`), read by the backend itself before an approval card is raised; default from `BackendsOptions.isAllowed`. */
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
  /**
   * B: the three-level permission setting of a child (room → bot → none) as `createEffectivePermission` computes it;
   * default from `BackendsOptions.effectivePermission`. Read at every spawn for both the turn and the worker path.
   */
  readonly effectivePermission?: ((botId: string, roomId: string | undefined) => EffectivePermission | undefined) | undefined
  /** S2: the prompt channel switch of the stream-json backend (default on). */
  readonly promptChannel?: boolean | undefined
  readonly promptServerPath?: string | undefined
}

/**
 * B: the resolver the composition root injects — the bot's own setting under the room's setting for it
 * (`effectivePermission`, `shared/domain/permissions.ts`). A bot that no longer exists, or a room that does not, reads as
 * "nothing set" at that level (never a turn failure): the agent then runs on its own local configuration.
 */
export function createEffectivePermission(deps: {
  readonly bot: (botId: string) => Pick<BotBackendInput['bot'], 'permission'> | undefined
  readonly room: (roomId: string) => { readonly memberPermissions?: Readonly<Record<string, MemberPermission>> | undefined } | undefined
}): (botId: string, roomId: string | undefined) => EffectivePermission | undefined {
  return (botId, roomId) => {
    const bot = deps.bot(botId)
    if (bot === undefined) return undefined
    const room = roomId === undefined ? undefined : deps.room(roomId)
    return effectivePermission(bot, { permission: room?.memberPermissions?.[botId] })
  }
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
  readonly codex?: Pick<CodexOptions, 'knownSession' | 'onSession' | 'dispatch'> | undefined
  readonly antigravity?: (Pick<AntigravityBackendOptions, 'spawn' | 'env' | 'pathEnv' | 'mcpUrl' | 'knownSession' | 'onSession' | 'issueToken' | 'revokeToken' | 'fallbackCwd' | 'effectivePermission' | 'limits'> & { readonly enabled?: boolean | undefined }) | undefined
  readonly cliAcp?: CliAcpOptions | undefined
  readonly claudeStreamJson?: ClaudeStreamJsonOptions | undefined
  /** Home skills mount (`backends/skills-home`); absent → the dsh-agent adapter mounts nothing. */
  readonly skillsHome?: SkillsHomeCallbacks | undefined
  /** B: the permission setting resolver of every stream-json child (turn and worker); `createEffectivePermission` builds it over the Facade. */
  readonly effectivePermission?: ((botId: string, roomId: string | undefined) => EffectivePermission | undefined) | undefined
  /**
   * Design 002 S4: deletes the bot's `backends` row (the weak session cache `knownSession` reads), the
   * same closure-over-the-app wiring as `knownSession` / `onSession` in `host/index.ts`
   * (`storage.backends.delete`; a missing row is that call's `false`). Absent → `forgetBot` disposes and
   * drops the row deletion. A failure is logged, not thrown: the row is weak, and an orphan row is what
   * the startup sweep removes (design 002 §5 / §6 "迟到 onSession 重写 backends 行").
   */
  readonly forgetSession?: ((botId: string) => Promise<void>) | undefined
  /**
   * Design 003: drops one room's session id from the bot's `backends` row (the room was removed); the
   * bot's other rooms keep theirs. Absent → nothing is dropped (the startup sweep removes it later).
   */
  readonly forgetRoomSession?: ((botId: string, roomId: string) => Promise<void>) | undefined
}

/** What `createBackends` returns: the app's registry plus design 002 S4 `forgetBot` and design 003 `disposeRoom`. */
export interface BackendsRegistry extends BackendRegistry {
  /**
   * Design 002 S4 (`bot.remove`, step B4): every adapter that was built disposes the bot (sessions,
   * child processes, agent, CLI tokens), then its `backends` row goes. An adapter's `disposeBot`
   * throwing is logged and the next one still runs; never throws.
   */
  forgetBot(botId: string): Promise<void>
  /**
   * Design 003 N7: the bot's session of one room is closed in every built adapter (the room was
   * removed, the bot left it); the stored session id stays. Never throws.
   */
  disposeRoom(botId: string, roomId: string): Promise<void>
  /**
   * Design 003: the bot's session ids of one room leave its `backends` row. A failed write propagates (#7,
   * 2026-12-21): the caller decides — `turns.forgetStored` retries within the storage budget; `clearHistory`
   * rejects before its commit point; `room.remove` / `removeMember` log (the startup sweep is their backstop).
   */
  forgetRoomSession(botId: string, roomId: string): Promise<void>
  /** Design 011 §4.4 「换绑后端种类」: `disposeRoom` of the one adapter built for `kind` (`claude-code` / `ccb-dev` share theirs); never throws. */
  disposeRoomOfKind(kind: BackendKind, botId: string, roomId: string): Promise<void>
  /** Design 016: question-card callback for `/dsh-bot-rooms/cli/mcp` `room_ask_user`. */
  readonly askMcpQuestion?: McpQuestionHandler | undefined
}

export function createBackends(options: BackendsOptions): BackendsRegistry {
  const log = options.log ?? (() => undefined)
  let dshAgent: BotBackend | undefined
  const cliEnabled = options.cliAcp?.enabled !== false
  const antigravityEnabled = (options.antigravity?.enabled ?? options.cliAcp?.enabled) !== false
  const streamJsonEnabled = options.claudeStreamJson?.enabled !== false
  let hasPending: (botId: string, roomId?: string | undefined) => boolean = () => false
  let codex: ReturnType<typeof createCodexBackend> | undefined
  let antigravity: ReturnType<typeof createAntigravityBackend> | undefined
  let cliAcp: ReturnType<typeof createCliAcpBackend> | undefined
  let streamJson: ReturnType<typeof createClaudeStreamJsonBackend> | undefined
  const skills: SkillsHome | undefined = options.skillsHome === undefined
    ? undefined
    : createSkillsHome({ ...options.skillsHome, log })
  // Decision 13: plugin data lives under `$DSH_HOME/data/dsh-bot-rooms/`, never a new top-level directory in the home.
  const defaultFallbackCwd = (bot: BotBackendInput['bot']): string => dataPath('dsh-bot-rooms', 'cwd', bot.id)
  const cliAcpBackend = (): ReturnType<typeof createCliAcpBackend> => {
    cliAcp ??= createCliAcpBackend({
      itemsAutoCreate: options.itemsAutoCreate,
      spawn: options.cliAcp?.spawn,
      env: options.cliAcp?.env,
      cliPath: options.cliAcp?.cliPath,
      limits: options.cliAcp?.limits,
      readSoul: options.readSoul,
      readMemory: options.readMemory,
      knownSession: options.cliAcp?.knownSession,
      onSession: options.cliAcp?.onSession,
      isAllowed: options.isAllowed,
      hasPending: (botId, roomId) => hasPending(botId, roomId),
      fallbackCwd: options.cliAcp?.fallbackCwd ?? defaultFallbackCwd,
      issueToken: options.cliAcp?.issueToken,
      revokeToken: options.cliAcp?.revokeToken,
      log: log as CliAcpLog,
    })
    return cliAcp
  }
  const streamJsonBackend = (): ReturnType<typeof createClaudeStreamJsonBackend> => {
    streamJson ??= createClaudeStreamJsonBackend({
      itemsAutoCreate: options.itemsAutoCreate,
      spawn: options.claudeStreamJson?.spawn,
      env: options.claudeStreamJson?.env,
      cliPath: options.claudeStreamJson?.cliPath,
      // The F12 budget the app-level option sets (tests) reaches this adapter's own worker timer too, like dsh-agent's.
      limits: { ...(options.workerRunMaxMs === undefined ? {} : { workerRunMaxMs: options.workerRunMaxMs }), ...options.claudeStreamJson?.limits },
      readSoul: options.readSoul,
      readMemory: options.readMemory,
      knownSession: options.claudeStreamJson?.knownSession,
      onSession: options.claudeStreamJson?.onSession,
      hasPending: (botId, roomId) => hasPending(botId, roomId),
      fallbackCwd: options.claudeStreamJson?.fallbackCwd ?? defaultFallbackCwd,
      issueToken: options.claudeStreamJson?.issueToken,
      revokeToken: options.claudeStreamJson?.revokeToken,
      // S6: the allowlist behind 「总是允许此工具」 reaches the stream-json backend too, so the checkbox on its approval cards is real.
      isAllowed: options.cliAcp?.isAllowed ?? options.isAllowed,
      // B: the same resolver for both kinds and both paths; the kind check is the adapter's (it alone serves these kinds).
      effectivePermission: options.claudeStreamJson?.effectivePermission ?? options.effectivePermission,
      log: log as CliAcpLog,
      ...(options.claudeStreamJson?.promptChannel === undefined ? {} : { promptChannel: options.claudeStreamJson.promptChannel }),
      ...(options.claudeStreamJson?.promptServerPath === undefined ? {} : { promptServerPath: options.claudeStreamJson.promptServerPath }),
    })
    return streamJson
  }
  const antigravityBackend = (): ReturnType<typeof createAntigravityBackend> => {
    antigravity ??= createAntigravityBackend({
      itemsAutoCreate: options.itemsAutoCreate,
      spawn: options.antigravity?.spawn ?? options.cliAcp?.spawn,
      env: options.antigravity?.env,
      pathEnv: options.antigravity?.pathEnv,
      mcpUrl: options.antigravity?.mcpUrl,
      knownSession: options.antigravity?.knownSession,
      onSession: options.antigravity?.onSession,
      issueToken: options.antigravity?.issueToken ?? options.cliAcp?.issueToken,
      revokeToken: options.antigravity?.revokeToken ?? options.cliAcp?.revokeToken,
      readSoul: options.readSoul,
      readMemory: options.readMemory,
      isAllowed: options.isAllowed,
      effectivePermission: options.antigravity?.effectivePermission ?? options.effectivePermission,
      fallbackCwd: options.antigravity?.fallbackCwd ?? options.cliAcp?.fallbackCwd ?? defaultFallbackCwd,
      workerRunMaxMs: options.workerRunMaxMs,
      limits: options.antigravity?.limits,
      log: log as CliAcpLog,
    })
    return antigravity
  }
  const backendFor = (bot: BotBackendInput['bot']): BotBackend | undefined => {
    const kind = bot.agent.kind
    if (kind === 'dsh-agent') {
      dshAgent ??= createDshAgentBackend({ ...options, ...(skills === undefined ? {} : { skills }), log })
      return dshAgent
    }
    // One branch per kind: a new kind must be routed here on purpose, never fall through to another backend.
    if (kind === 'codex') {
      if (cliEnabled) {
        codex ??= createCodexBackend({
          itemsAutoCreate: options.itemsAutoCreate,
          ...options.codex, spawn: options.cliAcp?.spawn, fallbackCwd: options.cliAcp?.fallbackCwd ?? defaultFallbackCwd,
          readSoul: options.readSoul, readMemory: options.readMemory, isAllowed: options.isAllowed,
          workerRunMaxMs: options.workerRunMaxMs, log,
        })
        return codex
      }
    } else if (kind === 'antigravity') {
      if (antigravityEnabled) return antigravityBackend()
    } else if (kind === 'cli-acp') {
      if (cliEnabled) return cliAcpBackend()
    } else if (kind === 'claude-code' || kind === 'ccb-dev') {
      if (streamJsonEnabled) return streamJsonBackend()
    } else {
      exhaustive(kind)
    }
    log('backend.disabled', { botId: bot.id, kind })
    return undefined
  }
  const denyPrompt = (reason: string): CliPromptReply => ({ behavior: 'deny', message: reason })
  return {
    backendFor,
    // S2: the `prompt` verb reaches the stream-json backend only (the one kind of child that runs the prompt MCP server); disabled → denied.
    prompt: streamJsonEnabled
      ? (botId: string, request: PromptRequestInfo) => streamJsonBackend().prompt(botId, request)
      : async () => denyPrompt('the external CLI backends are disabled'),
    askMcpQuestion: antigravityEnabled
      ? (identity, request) => antigravityBackend().askQuestion(identity, request)
      : async () => undefined,
    // Each adapter runs its own workers (design 3.5); the adapter is built lazily per bot kind.
    openWorker: async (input: BotBackendInput, worker: WorkerInput): Promise<WorkerSession> => {
      const backend = backendFor(input.bot)
      if (backend === undefined) throw new BackendOpenError('config', false, `agent kind '${input.bot.agent.kind}' has no backend`)
      return backend.openWorker(input, worker)
    },
    skills,
    // Design 011 N9 / L27: the exclude line's failure is the adapter's to log.
    worktree: createGitWorktree({ log, ...(options.worktree ?? {}) }),
    attach(hooks) {
      hasPending = hooks.hasPending
    },
    async dispose() {
      const failures: unknown[] = []
      await (dshAgent as (BotBackend & Partial<DisposableBackend>) | undefined)?.dispose?.().catch((error: unknown) => { failures.push(error) })
      await codex?.dispose().catch((error: unknown) => { failures.push(error) })
      await antigravity?.dispose().catch((error: unknown) => { failures.push(error) })
      await cliAcp?.dispose().catch((error: unknown) => { failures.push(error) })
      await (streamJson as (BotBackend & Partial<DisposableBackend>) | undefined)?.dispose?.().catch((error: unknown) => { failures.push(error) })
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, 'backends teardown failed')
    },
    async forgetBot(botId) {
      // Only a built adapter can own anything of the bot's; the kinds are routed per bot, so the one(s) that never served it hold nothing and are no-ops.
      for (const adapter of [dshAgent, cliAcp, streamJson, codex, antigravity]) {
        if (adapter?.disposeBot === undefined) continue
        try {
          await adapter.disposeBot(botId)
        } catch (error) {
          // The port says "never throws"; an adapter that does must not stop the others nor the row deletion.
          log('backend.disposeBotFailed', { botId, reason: causeOf(error) })
        }
      }
      if (options.forgetSession === undefined) return
      try {
        await options.forgetSession(botId)
      } catch (error) {
        log('backend.sessionForgetFailed', { botId, reason: causeOf(error) })
      }
    },
    async disposeRoom(botId, roomId) {
      // The same rule as `forgetBot`: only a built adapter can hold the session; a throwing adapter does not stop the others.
      for (const adapter of [dshAgent, cliAcp, streamJson, codex, antigravity]) {
        if (adapter?.disposeRoom === undefined) continue
        try {
          await adapter.disposeRoom(botId, roomId)
        } catch (error) {
          log('backend.disposeRoomFailed', { botId, roomId, reason: causeOf(error) })
        }
      }
    },
    // #7: a failed write propagates — `turns.forgetStored` retries it within the storage budget, and a
    // `clearHistory` whose entry will not go rejects before its commit point instead of leaving an id the
    // next open would resume. Logging here (as before) made that fix dead code.
    async forgetRoomSession(botId, roomId) {
      await options.forgetRoomSession?.(botId, roomId)
    },
    async disposeRoomOfKind(kind, botId, roomId) {
      // Only the adapter built for that kind can hold the session; one never built holds nothing.
      const adapter = kind === 'dsh-agent' ? dshAgent : kind === 'codex' ? codex : kind === 'antigravity' ? antigravity : kind === 'cli-acp' ? cliAcp : kind === 'claude-code' || kind === 'ccb-dev' ? streamJson : undefined
      if (adapter?.disposeRoom === undefined) return
      try {
        await adapter.disposeRoom(botId, roomId)
      } catch (error) {
        log('backend.disposeRoomFailed', { botId, roomId, kind, reason: causeOf(error) })
      }
    },
  }
}
