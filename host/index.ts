/**
 * Host entry: cordis plugin `dsh-bot-rooms` (design 5.3 启动恢复流程). Loads the storage domain,
 * builds the Facade through `host/app`, registers `/ping`, `/events`, `/cmd`, `/state`,
 * `/resource` on the dsh webserver plus the token-guarded `/cli/<verb>` routes, feeds the SSE ring
 * from `domain/changed` + the Facade and runs the startup recovery — all inside one async
 * `ctx.effect` so unloading tears it down in reverse.
 *
 * S7: the external CLI backends (cli-acp over ACP; claude-code / ccb-dev over stream-json) spawn
 * through `ctx.subprocess` when that service is present (read optionally, like `ctx.agents` in the
 * dsh-agent adapter — a profile without it only loses those bots, not the plugin). The global CLI
 * token is minted here and written to the private file the `bot-rooms` script reads at a terminal;
 * a child never sees it — each spawn gets its own token from `createCliIdentityRegistry`, bound to
 * that bot / dispatch and never logged.
 */
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import z from '@deepseek-ai/schemastery'
import { LOG_PREFIX, PACKAGE_NAME } from '../shared/protocol/constants.ts'
import { CLI_ENV } from '../shared/protocol/cli.ts'
import { LIMITS } from '../shared/protocol/limits.ts'
import { CLI_MCP_ROUTE } from '../shared/protocol/routes.ts'
import { createApp, openAppStorage, type BotRoomsApp, type Log } from './app/index.ts'
import { createTaskSummary } from './items/auxiliary.ts'
import { EventBus } from './api/eventBus.ts'
import { registerFacadeRoutes } from './api/routes.ts'
import { createApiService } from './api/service.ts'
import { registerApiRoutes } from './api/sse.ts'
import { subscribeDomain, subscribeFacade, STORAGE_DOMAIN_NAME } from './api/subscribe.ts'
import { createBackends, createEffectivePermission } from './backends/index.ts'
import type { SpawnLike } from './backends/cli-acp/index.ts'
import { createCliDispatcher, createCliIdentityRegistry, generateToken, registerCliRoutes, removeTokenFile, tokenFilePath, writeTokenFile } from './cli/index.ts'
import { ToolRegisterError } from './ports.ts'
import { createSessionRow } from './session-row.ts'
import { MAX_TIMER_MS } from './turns/index.ts'
import { storageUnavailableReason, type StorageHost } from './storage/index.ts'
import { removeWorktree } from './worktree-paths.ts'

export const name = PACKAGE_NAME

export const inject = ['storageDomain', 'webServer'] as const

export interface Config {
  readonly items: { readonly autoCreate: boolean }
  /** `false` → external CLI bots (codex, cli-acp, claude-code, ccb-dev) have no backend: turns fail `BackendUnavailable`, the bot shows「后端不可用」. */
  readonly cliAcp: { readonly enabled: boolean }
  /**
   * Design 003 R0: how many bot sessions (one per bot per room) may be open at once. Past it the least recently
   * used idle one is closed and resumes from its stored session next time; `0` = no limit.
   */
  readonly sessions: { readonly maxOpen: number }
  /**
   * Design 008 K2: the absolute ceiling of one turn delivery in ms (a human's approval / question pause
   * excluded); the wait for a session slot (design 003 #8, K11) is bounded by the same number. Not a way to
   * switch the ceiling off: the minimum is one minute, the maximum Node's longest timer (2^31 − 1 ms, ~24.8 days —
   * a longer delay would fire at once and turn the deadline timer into a spin).
   */
  readonly turns: {
    readonly maxWallMs: number
    /**
     * Design 011 F2: fork lines a busy (bot, room) runs next to its trunk (the trunk itself is always there, so the
     * user's "3 lines" is 2); the most is `LIMITS.turnForksHardMax`, and `0` = never fork = the queueing of before.
     */
    readonly maxForks: number
  }
  /**
   * Design 010 D5: rounds one worker lineage may have (round 1 + revisions); a further follow-up is refused
   * `FollowUpLimit` and the bot / human starts a new task.
   */
  readonly workers: { readonly followUpRoundsMax: number }
  /**
   * The hand-off chain depth cap (I5): a turn at this depth `@`-names nobody. The default fits a short loop; a room
   * whose workflow is a long relay (maintainer → engineer → maintainer → reviewer → …) needs more (`DECISIONS.md` O).
   */
  readonly handoffs: { readonly depthMax: number }
}

/** The ceiling's upper bound is the longest delay Node arms a timer with; `host/turns` clamps its timers to the same number. */
export const Config: z<Config> = z.object({
  items: z.object({ autoCreate: z.boolean().default(true) }).default({ autoCreate: true }),
  cliAcp: z.object({ enabled: z.boolean().default(true) }).default({ enabled: true }),
  sessions: z.object({ maxOpen: z.number().min(0).default(LIMITS.sessionsOpenMax) }).default({ maxOpen: LIMITS.sessionsOpenMax }),
  turns: z.object({
    maxWallMs: z.number().min(60_000).max(MAX_TIMER_MS).default(LIMITS.turnWallMaxMs),
    maxForks: z.number().min(0).max(LIMITS.turnForksHardMax).default(LIMITS.turnForksMax),
  }).default({ maxWallMs: LIMITS.turnWallMaxMs, maxForks: LIMITS.turnForksMax }),
  workers: z.object({ followUpRoundsMax: z.number().min(1).default(LIMITS.workerFollowUpRoundsMax) }).default({ followUpRoundsMax: LIMITS.workerFollowUpRoundsMax }),
  handoffs: z.object({ depthMax: z.number().min(1).max(LIMITS.handoffDepthHardMax).default(LIMITS.handoffDepthMax) }).default({ depthMax: LIMITS.handoffDepthMax }),
})

/** `bin/bot-rooms.mjs` next to `lib/` in a built checkout, next to `host/` when run from source. */
export const CLI_SCRIPT_PATH = fileURLToPath(new URL('../bin/bot-rooms.mjs', import.meta.url))

/** `ctx.subprocess` is not among our dev dependencies; read it structurally (`subprocess/src/index.ts:160`) and optionally (`ctx.get`). */
interface SubprocessRuntimeLike {
  spawn: SpawnLike
}

export const DEBUG_ENV = 'DSH_BOT_ROOMS_DEBUG'

/**
 * The web profile has no console log exporter at info level (REPORT known issue), so a real-machine
 * smoke cannot see this plugin's events; `DSH_BOT_ROOMS_DEBUG=1` mirrors them to stderr (never the token).
 */
export function apply(ctx: Context, config: Partial<Config> = {}): void {
  const logger = ctx.logger(PACKAGE_NAME)
  const debug = process.env[DEBUG_ENV] === '1'
  const log: Log = (event, data) => {
    logger.info(`${LOG_PREFIX}${event}`, data)
    if (debug) process.stderr.write(`${LOG_PREFIX}${event} ${JSON.stringify(data)}\n`)
  }
  ctx.effect(() => {
    log('plugin.loaded', { domain: STORAGE_DOMAIN_NAME })
    return () => {
      log('plugin.unloaded', {})
    }
  }, 'bot-rooms: load marker')

  // An effect rejection is logged by cordis at a level this profile never prints; surface it ourselves.
  ctx.effect(() => startApp().catch((error: unknown) => {
    logger.error(`${LOG_PREFIX}effect.failed`, { error: String(error) })
    if (debug) console.error(`${LOG_PREFIX}effect.failed`, error)
    throw error
  }), 'bot-rooms: app')

  async function startApp(): Promise<() => Promise<void>> {
    log('effect.start', {})
    const bus = new EventBus({ onFault: (error) => { logger.error(`${LOG_PREFIX}eventBus.fault`, { error: String(error) }); if (debug) console.error(`${LOG_PREFIX}eventBus.fault`, String(error)) } })
    const storage = await openAppStorage({ storageDomain: (ctx as unknown as StorageHost).storageDomain })
    log('effect.storage', { ok: storage !== undefined })
    if (storage === undefined) {
      logger.error(`${LOG_PREFIX}storage.unavailable`, { reason: storageUnavailableReason() })
      if (debug) console.error(`${LOG_PREFIX}storage.unavailable`, storageUnavailableReason())
    }
    let app: BotRoomsApp | undefined

    /* ---- S7: local CLI token + the external CLI backends (cli-acp; claude-code / ccb-dev over stream-json) ---- */
    const cliEnabled = config.cliAcp?.enabled !== false
    const cliToken = generateToken()
    const cliTokenPath = tokenFilePath()
    const origin = (): string => {
      try { return ctx.webServer.getOrigin() } catch { return '' }
    }
    const writeCliTokenFile = async (): Promise<void> => {
      try {
        const url = origin()
        await writeTokenFile(cliTokenPath, { token: cliToken, ...(url === '' ? {} : { url }) })
      } catch (error) {
        logger.error(`${LOG_PREFIX}cli.tokenFileFailed`, { path: cliTokenPath, error: String(error) })
      }
    }
    await writeCliTokenFile()
    // The origin is unknown until the listener binds; refresh the file once the host advertises it.
    ctx.on('webserver/entry-url', () => { void writeCliTokenFile() })
    // Optional service: a plain property read throws "cannot get property without inject" (`vendor/cordis/src/reflect.ts:196`); `ctx.get` is the sanctioned read (`reflect.ts:280`).
    const subprocess = ctx.get('subprocess') as SubprocessRuntimeLike | undefined
    /**
     * What an external child learns about the CLI: the URL and the script. Neither the global token
     * nor the path of `cli.json` is passed — each process gets its own token at spawn
     * (`cliIdentities`), bound to the bot / dispatch it was spawned for, so it can only speak for itself.
     */
    const cliEnv = (): Record<string, string> => {
      const url = origin()
      return {
        ...(url === '' ? {} : { [CLI_ENV.url]: url }),
        [CLI_ENV.script]: CLI_SCRIPT_PATH,
      }
    }
    const cliIdentities = createCliIdentityRegistry()
    /** The bot's current binding; a stored session is reused only when its row has this kind (a rebound bot starts over). */
    const storedKind = (botId: string): string | undefined => app?.facade.bots.get(botId)?.agent.kind
    /**
     * Design 003 N6 / 011 F6: the `backends` row's session entries — `record` (the id lands; with a prepared worktree the
     * id and its path in ONE awaited update, else fire-and-forget), `knownSessionOf`, and the two deletion closures. The
     * app is late-bound like `storedKind` (the adapters are built before it). A `.failed` event is an error line.
     */
    const sessionLog = (event: string, data: Record<string, unknown>): void => {
      if (event.endsWith('.failed')) logger.error(`${LOG_PREFIX}${event}`, data)
      else log(event, data)
    }
    const sessionRow = createSessionRow({
      storageOf: () => app?.storage.backends,
      kindOf: storedKind,
      turnsOf: () => app?.facade.turns,
      disposeRoomOfKind: (kind, botId, roomId) => backends.disposeRoomOfKind(kind, botId, roomId),
      removeWorktree: async (path) => { await removeWorktree(backends.worktree, path, sessionLog) },
      log: sessionLog,
    })

    const itemsAutoCreate = config.items?.autoCreate ?? true
    const backends = createBackends({
      itemsAutoCreate,
      ctx,
      log,
      readSoul: async (botId) => app?.facade.bots.readSoul(botId) ?? '',
      readMemory: async (botId) => app?.facade.bots.readMemory(botId) ?? '',
      // Same rule as the external kinds: a bot rebound from an external kind must not hand its old CLI session id to the dsh agent loop.
      knownSession: sessionRow.knownSessionOf('dsh-agent'),
      onSession: (botId, roomId, sessionId) => sessionRow.record('dsh-agent', botId, roomId, sessionId),
      // Design 002 B4: `backends.forgetBot` ends the bot's runtime, then drops its weak session row here.
      forgetSession: (botId) => sessionRow.forgetRow(botId),
      // Design 003: a removed room's session id leaves the row; the bot's other rooms keep theirs.
      // Design 004 N3 (#7): the entry must really go — a swallowed failure here would let the next open resume
      // the context the clear was meant to forget. A missing row has nothing to forget; any other failure propagates.
      // Design 011 §4.4: the entry's worktree directory goes after the row write (分歧五: the row first).
      forgetRoomSession: (botId, roomId) => sessionRow.forgetRoom(botId, roomId),
      isAllowed: (botId, toolName) => app?.facade.approval.isAllowed(botId, toolName) ?? false,
      // B: room level → bot level → nothing; read from the records at every spawn (a setting edited between two turns applies to the next one).
      effectivePermission: createEffectivePermission({
        bot: (botId) => app?.facade.bots.get(botId),
        room: (roomId) => app?.facade.rooms.get(roomId),
      }),
      // 3.5 工具触达: the dsh-agent adapter calls this after create / resume; `app` exists by the first turn.
      registrar: {
        register: (scope, botId, binding) => {
          if (app === undefined) throw new ToolRegisterError('the app is not built yet')
          app.tools.register(scope, botId, binding)
        },
      },
      // 3.5 skills row: the dsh-agent adapter mounts the home `skills/` per agent scope (R7: the one `ctx.skills` caller is skills-home).
      skillsHome: {
        readSkills: (botId) => {
          if (app === undefined) return Promise.reject(new Error('the app is not built yet'))
          return app.storage.home.listSkills(botId)
        },
        skillsDir: (botId) => {
          if (app === undefined) throw new Error('the app is not built yet')
          return app.storage.home.skillsDir(botId)
        },
      },
      codex: {
        knownSession: sessionRow.knownSessionOf('codex'),
        onSession: (botId, roomId, sessionId) => sessionRow.record('codex', botId, roomId, sessionId),
        dispatch: (verb, body, identity) => createCliDispatcher({ log, app })(verb, body, identity),
      },
      antigravity: {
        enabled: cliEnabled,
        spawn: subprocess === undefined ? undefined : (spec) => subprocess.spawn(spec),
        mcpUrl: () => {
          const url = origin()
          return url === '' ? undefined : `${url}${CLI_MCP_ROUTE}`
        },
        knownSession: sessionRow.knownSessionOf('antigravity'),
        onSession: (botId, roomId, sessionId) => sessionRow.record('antigravity', botId, roomId, sessionId),
        issueToken: (identity) => cliIdentities.issue(identity),
        revokeToken: (token) => cliIdentities.revoke(token),
      },
      cliAcp: {
        enabled: cliEnabled,
        spawn: subprocess === undefined ? undefined : (spec) => subprocess.spawn(spec),
        env: cliEnv,
        cliPath: CLI_SCRIPT_PATH,
        knownSession: sessionRow.knownSessionOf('cli-acp'),
        onSession: (botId, roomId, sessionId) => sessionRow.record('cli-acp', botId, roomId, sessionId),
        issueToken: (identity) => cliIdentities.issue(identity),
        revokeToken: (token) => cliIdentities.revoke(token),
      },
      claudeStreamJson: {
        // One switch for every external-process backend; a profile that forbids spawning forbids all of them.
        enabled: cliEnabled,
        spawn: subprocess === undefined ? undefined : (spec) => subprocess.spawn(spec),
        env: cliEnv,
        cliPath: CLI_SCRIPT_PATH,
        // One backend serves two kinds: a stored session is reused only when both the row and the bot are that kind.
        knownSession: (botId, roomId) => {
          const kind = storedKind(botId)
          return kind === 'claude-code' || kind === 'ccb-dev' ? sessionRow.knownSessionOf(kind)(botId, roomId) : undefined
        },
        onSession: (botId, roomId, sessionId) => {
          const kind = storedKind(botId)
          if (kind !== 'claude-code' && kind !== 'ccb-dev') {
            logger.error(`${LOG_PREFIX}backend.sessionKindMismatch`, { botId, kind: String(kind) })
            return
          }
          return sessionRow.record(kind, botId, roomId, sessionId)
        },
        issueToken: (identity) => cliIdentities.issue(identity),
        revokeToken: (token) => cliIdentities.revoke(token),
      },
    })
    const summary = await createTaskSummary(ctx).catch((error: unknown) => {
      log('effect.summaryUnavailable', { reason: error instanceof Error ? error.name : 'unavailable' })
      return undefined
    })
    log('effect.summary', { available: summary !== undefined })
    app = storage === undefined ? undefined : createApp(storage, backends, {
      summary, itemsAutoCreate,
      log,
      // The dsh skills registry caches completed catalogs: an import must drop the bot's catalog.
      onBotEvent: (event, botId) => { if (event === 'skills.imported') backends.skills?.invalidate(botId) },
      maxOpenSessions: config.sessions?.maxOpen ?? LIMITS.sessionsOpenMax,
      turnWallMaxMs: config.turns?.maxWallMs ?? LIMITS.turnWallMaxMs,
      maxForks: config.turns?.maxForks ?? LIMITS.turnForksMax,
      workerFollowUpRoundsMax: config.workers?.followUpRoundsMax ?? LIMITS.workerFollowUpRoundsMax,
      handoffDepthMax: config.handoffs?.depthMax ?? LIMITS.handoffDepthMax,
    })
    const service = createApiService({
      app, atSeq: () => bus.latest, epoch: () => bus.epoch, log,
      backendAvailable: (bot) => backends.backendFor(bot) !== undefined,
    })
    const warn = (message: string): void => { logger.error(`${LOG_PREFIX}api.failed`, { message }) }
    const disposePing = registerApiRoutes(ctx.webServer, { bus })
    const disposeFacade = app === undefined ? () => undefined : registerFacadeRoutes(ctx.webServer, { service, log: warn })
    const cliLog = (event: string, data: Record<string, unknown>): void => {
      if (event.endsWith('.failed')) logger.error(event, data)
      else logger.info(event, data)
    }
    log('effect.beforeCliRoutes', {})
    const disposeCli = registerCliRoutes(ctx.webServer, {
      token: cliToken, resolveIdentity: cliIdentities.resolve,
      // S2: the per-child prompt MCP server posts `prompt`; the token names the bot, the backend its running turn.
      dispatch: createCliDispatcher({ log, app, ...(backends.prompt === undefined ? {} : { prompt: backends.prompt }) }),
      onMcpQuestion: backends.askMcpQuestion,
      itemsAutoCreate,
      log: cliLog,
    })
    log('effect.routes', {})
    const disposeDomain = subscribeDomain(ctx as unknown as Parameters<typeof subscribeDomain>[0], bus)
    const disposeFacadeEvents = app === undefined ? () => undefined : subscribeFacade(app.facade, bus)
    if (app !== undefined) {
      try {
        await app.recover()
      } catch (error) {
        logger.error(`${LOG_PREFIX}recover.failed`, { error: String(error) })
        if (debug) console.error(`${LOG_PREFIX}recover.failed`, error)
      }
    }
    log('routes.registered', {
      storage: app !== undefined,
      routes: app === undefined ? ['ping', 'events', 'cli/*'] : ['ping', 'events', 'cmd', 'state', 'resource', 'cli/*'],
      codex: cliEnabled && subprocess !== undefined,
      cliAcp: cliEnabled && subprocess !== undefined,
      claudeStreamJson: cliEnabled && subprocess !== undefined,
    })
    return async () => {
      disposeFacadeEvents()
      disposeDomain()
      disposeCli()
      disposeFacade()
      disposePing()
      await app?.dispose()
      await removeTokenFile(cliTokenPath).catch((error: unknown) => { logger.error(`${LOG_PREFIX}cli.tokenFileRemoveFailed`, { error: String(error) }) })
    }
  }
}
