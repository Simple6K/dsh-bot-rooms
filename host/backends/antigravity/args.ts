/**
 * Pure helpers for the Antigravity (`agy acp`) backend (design 016 §4):
 * executable lookup fallback for macOS GUI launches (`~/.local/bin/agy`), spawn-time flag scrubbing + structured
 * permission flags (PI-1 / PI-3), ACP mode mapping, allow-rule matching, and `_meta.antigravity.systemPrompt.append`.
 */
import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { EffectivePermission } from '../../../shared/domain/permissions.ts'
import type { AgentPermissionMode } from '../../../shared/domain/types.ts'
import { ANTIGRAVITY_REFUSED_FLAGS } from '../../../shared/protocol/enums.ts'
import { MCP_BOT_SERVER_NAME, MCP_WORKER_SERVER_NAME } from '../../cli/mcp.ts'
import { TASK_ITEMS_RULE_MCP } from '../itemRule.ts'
import { isRecord } from '../process.ts'

export interface PathEnv {
  readonly PATH?: string | undefined
  readonly HOME?: string | undefined
}

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * macOS GUI apps started from Finder / Dock often inherit `/usr/bin:/bin:/usr/sbin:/sbin` without `~/.local/bin`,
 * where `agy install` places the CLI (`/Applications/Antigravity.app` ships no `agy` binary). A bare `'agy'` falls
 * back to `$HOME/.local/bin/agy` only when `PATH` has no executable `agy`.
 */
export function resolveAntigravityCommand(command: string, env: PathEnv = process.env): string {
  const trimmed = command.trim()
  if (trimmed !== 'agy') return trimmed
  const dirs = (env.PATH ?? '').split(delimiter).filter((dir) => dir.length > 0)
  if (dirs.some((dir) => isExecutable(join(dir, 'agy')))) return 'agy'
  const home = env.HOME && env.HOME.length > 0 ? env.HOME : homedir()
  const localCandidate = join(home, '.local', 'bin', 'agy')
  return isExecutable(localCandidate) ? localCandidate : 'agy'
}

function flagNameOf(arg: string): string {
  const eq = arg.indexOf('=')
  return eq === -1 ? arg : arg.slice(0, eq)
}

/**Flags whose value rides in the next argv token when spelled without `=`. */
const VALUE_BEARING_REFUSED = new Set<string>(['--mode'])

/**
 * Spawn-time argv builder (design 013 PI-1 / PI-3, design 016 §4.2):
 * strips any stored `ANTIGRAVITY_REFUSED_FLAGS` (second gate), prepends `acp`, and appends only the structured
 * permission flags (`--sandbox` for `auto`, `--dangerously-skip-permissions` for `bypassPermissions`, nothing for `none`).
 */
export function buildAntigravityArgv(
  command: string,
  userArgs: readonly string[],
  permission: EffectivePermission | undefined,
  env: PathEnv = process.env,
): { readonly argv: readonly string[]; readonly dropped: readonly string[] } {
  const clean: string[] = []
  const dropped: string[] = []
  for (let i = 0; i < userArgs.length; i += 1) {
    const arg = userArgs[i]!
    const name = flagNameOf(arg)
    if (ANTIGRAVITY_REFUSED_FLAGS.includes(name)) {
      dropped.push(arg)
      if (!arg.includes('=') && VALUE_BEARING_REFUSED.has(name) && i + 1 < userArgs.length && !userArgs[i + 1]!.startsWith('-')) {
        i += 1
      }
      continue
    }
    clean.push(arg)
  }
  const permFlags: string[] = []
  if (permission?.kind === 'settings') {
    if (permission.mode === 'auto') permFlags.push('--sandbox')
    else if (permission.mode === 'bypassPermissions') permFlags.push('--dangerously-skip-permissions')
  }
  return { argv: [resolveAntigravityCommand(command, env), 'acp', ...clean, ...permFlags], dropped }
}

/** Structured permission mode → ACP `session/set_mode` id (`undefined` = do not send `session/set_mode`). */
export function acpModeForPermission(mode: AgentPermissionMode | undefined): string | undefined {
  switch (mode) {
    case 'default':
    case 'dontAsk':
      return 'default'
    case 'acceptEdits':
      return 'accept-edits'
    case 'plan':
      return 'plan'
    case 'auto':
      return 'auto'
    case 'bypassPermissions':
    case undefined:
      return undefined
  }
}

/**
 * Matches structured `permission.allow` rules (`Tool` or `Tool(specifier)`, e.g. `read_file`, `run_command(git:*)`)
 * against an ACP `request_permission` tool name and its primary detail / title string. Fail-closed on specifiers.
 */
export function allowRuleMatches(
  allow: readonly string[] | undefined,
  toolName: string,
  detail: string | undefined,
): boolean {
  if (allow === undefined || allow.length === 0) return false
  for (const rawRule of allow) {
    const open = rawRule.indexOf('(')
    if (open === -1) {
      if (rawRule === toolName) return true
      continue
    }
    if (!rawRule.endsWith(')')) continue
    const ruleTool = rawRule.slice(0, open)
    if (ruleTool !== toolName || detail === undefined || detail.length === 0) continue
    const spec = rawRule.slice(open + 1, -1)
    if (spec === '*') return true
    if (spec.endsWith(':*')) {
      const prefix = spec.slice(0, -2)
      if (detail === prefix || detail.startsWith(`${prefix} `)) return true
      continue
    }
    if (spec.endsWith('*')) {
      if (detail.startsWith(spec.slice(0, -1))) return true
      continue
    }
    if (detail === spec) return true
  }
  return false
}

export function systemPromptAppendOf(parts: {
  readonly botName: string
  readonly soul: string
  readonly memory: string
  readonly isWorker: boolean
  readonly hasMcp: boolean
  readonly itemsAutoCreate?: boolean | undefined
}): string {
  if (parts.isWorker) {
    const lines = [
      `You are a dispatched worker of bot "${parts.botName}". Work only inside your current working directory (an isolated git worktree prepared for this task). Do not ask questions or delegate sub-workers.`,
    ]
    if (parts.hasMcp) {
      lines.push(
        `Use the "${MCP_WORKER_SERVER_NAME}" MCP tools to report to the room: call room_progress for meaningful steps, room_prev_round when continuing a follow-up round, and room_worker_done (with outcome "succeeded" or "failed") exactly once when finished.`,
      )
    }
    return lines.join('\n\n')
  }
  const sections: string[] = []
  if (parts.soul.trim().length > 0) sections.push(parts.soul.trim())
  sections.push(
    parts.hasMcp
      ? `You are "${parts.botName}", a persistent bot in a shared DSH room. Use the "${MCP_BOT_SERVER_NAME}" MCP tools: room_memory_write (persistent notes), room_item_add / room_item_update / room_item_ask (work items), room_handoff_reply (peer hand-offs), room_dispatch / room_dispatch_follow_up (git worktree workers), and room_ask_user (multiple-choice question card in the room).`
      : `You are "${parts.botName}", a persistent bot in a shared DSH room.`,
  )
  if (!parts.isWorker && parts.hasMcp && parts.itemsAutoCreate !== false) {
    sections.push(TASK_ITEMS_RULE_MCP)
  }
  if (parts.memory.trim().length > 0) {
    sections.push(`## Persistent memory (MEMORY.md — update only through room_memory_write)\n${parts.memory.trim()}`)
  }
  return sections.join('\n\n---\n\n')
}

/**
 * True when an `agy acp` session response indicates the embedded server failed to load its model catalog during boot
 * (e.g. transient `loadCodeAssist: EOF`): explicit empty `models.availableModels`, or `configOptions` present without
 * `models` and without any `model` option. Minimal fake ACP servers omitting both fields remain compatible (`false`).
 */
export function modelsUnavailableIn(sessionRes: unknown): boolean {
  if (!isRecord(sessionRes)) return false
  if (isRecord(sessionRes.models)) {
    return Array.isArray(sessionRes.models.availableModels) && sessionRes.models.availableModels.length === 0
  }
  if (Array.isArray(sessionRes.configOptions)) {
    return !sessionRes.configOptions.some((entry) => isRecord(entry) && (entry.category === 'model' || entry.id === 'model'))
  }
  return false
}

/**
 * Detects `agy acp` executor-construction failures emitted as a single-line warning `agent_message_chunk` followed by
 * `stopReason: 'end_turn'` (e.g. `⚠ failed to construct executor: unknown model key ...` / `plan model not specified`).
 */
export function executorFailureOf(text: string): string | undefined {
  const trimmed = text.trim()
  const match = /^⚠\s*failed to construct executor:\s*(.+)$/u.exec(trimmed)
  return match ? `Antigravity ${trimmed}` : undefined
}
