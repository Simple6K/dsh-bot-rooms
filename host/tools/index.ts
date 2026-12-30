/**
 * host/tools (design 2.2, 3.4 `ToolRegistrar` row, 3.5 工具触达, C2 / R4): implements the
 * `ToolRegistrar` port. `backends/dsh-agent` calls `register(scope, botId, binding)` right after it
 * creates / resumes an agent; the tools are then registered through the agent scope's own
 * `ctx.tools.register` (`dsh/packages/core/tools/src/index.ts:168-198`: reaches the root the scope
 * selects, near scopes shadow far ones, duplicate names in one scope throw, returns a disposer).
 * The module never touches `ctx.agents` and the backend never imports it — only the port.
 */
import type { Facade } from '../facade.ts'
import { ToolRegisterError, type ToolRegistrar, type ToolScope, type ToolScopeBinding } from '../ports.ts'
import { createBotTools, type BotToolContext } from './botTools.ts'
import type { ToolDefinition } from './define.ts'
import { BOT_TOOL_NAMES, WORKER_TOOL_NAMES } from './names.ts'
import { createShellRunner, type ShellRunner } from './shell.ts'
import { createWorkerTools } from './workerTools.ts'

export type { BotToolContext } from './botTools.ts'
export { TOOL_NAMES, BOT_TOOL_NAMES, WORKER_TOOL_NAMES, isBotRoomsToolName, type ToolName } from './names.ts'
export { TOOL_LIMITS, createBotTools, resolveDispatch, resolveRoom, pendingHandoffId, runTool, withAbort, actorOf } from './botTools.ts'
export { createWorkerTools, type WorkerToolContext } from './workerTools.ts'
export { ToolFailure, toolFailureOf } from './errors.ts'
export { defineTool, ToolArgsError, parameterSchemaOf, validateValue, type ToolDefinition, type ToolRunContext } from './define.ts'
export { createShellRunner, scrubbedEnv, SENSITIVE_ENV_PATTERN, type ShellRunner, type ShellResult } from './shell.ts'

export type Log = (event: string, data: Record<string, unknown>) => void

export interface ToolRegistrarDeps {
  readonly facade: Facade
  readonly log?: Log | undefined
  readonly now?: (() => number) | undefined
  readonly shell?: ShellRunner | undefined
}

/** Identity bound to a worker session: the bot it was opened for and the dispatch it runs. */
export interface WorkerBinding {
  readonly botId: string
  readonly dispatchId: string
}

/** Entries kept in the worker-session registry (the `workerSessionId` 登记记); oldest evicted beyond. */
const WORKER_REGISTRY_MAX = 64

export interface ToolRegistrarModule extends ToolRegistrar {
  readonly botToolNames: readonly string[]
  readonly workerToolNames: readonly string[]
  /** The worker binding registered for a dsh session id; undefined for bot sessions and released after `worker_done`. */
  workerBindingOf(sessionId: string): WorkerBinding | undefined
}

/** The slice of an agent scope the registrar uses: its `tools` service (dsh `Context.tools`). */
interface ToolScopeLike {
  readonly tools?: { readonly register?: ((tool: ToolDefinition) => unknown) | undefined } | undefined
}

export function createToolRegistrar(deps: ToolRegistrarDeps): ToolRegistrarModule {
  const log = deps.log ?? (() => undefined)
  const now = deps.now ?? (() => Date.now())
  const shell = deps.shell ?? createShellRunner()
  const workers = new Map<string, WorkerBinding>()

  // Design 003 N5: a turn scope carries its room; a worker scope has none.
  const base = (botId: string, binding: ToolScopeBinding | undefined): BotToolContext => ({
    botId, facade: deps.facade, sessionId: binding?.sessionId,
    ...(binding?.roomId === undefined ? {} : { roomId: binding.roomId }),
    ...(binding?.turnOpIdOf === undefined ? {} : { turnOpIdOf: binding.turnOpIdOf }),
    now, log,
  })

  return {
    botToolNames: BOT_TOOL_NAMES,
    workerToolNames: WORKER_TOOL_NAMES,
    workerBindingOf: (sessionId) => workers.get(sessionId),

    register(scope: ToolScope, botId: string, binding?: ToolScopeBinding | undefined): void {
      const tools = (scope as ToolScopeLike).tools
      if (tools === undefined || typeof tools.register !== 'function') {
        throw new ToolRegisterError(`the scope of bot ${botId} has no tools service`)
      }
      const dispatchId = binding?.workerDispatchId
      const definitions = dispatchId === undefined
        ? createBotTools(base(botId, binding))
        : createWorkerTools({
            ...base(botId, binding), dispatchId, shell,
            onDone: (sessionId) => { if (sessionId !== undefined) workers.delete(sessionId) },
          })
      if (dispatchId !== undefined && binding?.sessionId !== undefined) {
        // Worker-session registry: a session id registered when its scope gets the worker tools.
        if (workers.size >= WORKER_REGISTRY_MAX) {
          const oldest = workers.keys().next().value
          if (oldest !== undefined) workers.delete(oldest)
        }
        workers.set(binding.sessionId, { botId, dispatchId })
      }
      const disposers: (() => void)[] = []
      try {
        for (const definition of definitions) {
          const dispose = tools.register(definition)
          if (typeof dispose === 'function') disposers.push(dispose as () => void)
        }
      } catch (error) {
        // A partial registration would leave the model with half a tool set: unwind what landed.
        for (const dispose of disposers.toReversed()) {
          try {
            dispose()
          } catch (disposeError) {
            log('tools.disposeFailed', { botId, reason: String(disposeError) })
          }
        }
        if (dispatchId !== undefined && binding?.sessionId !== undefined) workers.delete(binding.sessionId)
        throw new ToolRegisterError(`${botId}: ${String(error)}`)
      }
      log('tools.registered', { botId, count: definitions.length, worker: dispatchId !== undefined, names: definitions.map((definition) => definition.name) })
    },
  }
}

/** Every `bot-rooms_*` tool name in one list (approval allowlist display, tests). */
export const ALL_TOOL_NAMES: readonly string[] = [...new Set([...BOT_TOOL_NAMES, ...WORKER_TOOL_NAMES])]
