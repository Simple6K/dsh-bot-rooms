/**
 * host/bots (design 2.2, 3.4 `BotsFacade`): the only writer of table `bots` and of the home
 * directory files (I9, I13, decision 13). MEMORY.md has one write entry per bot — a serial queue of
 * `LIMITS.memoryQueueMax` with `(botId, opKey)` idempotency (F28). Room membership is queried
 * through a callback so this module never imports `host/rooms` (3.2 edge table).
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { CLAUDE_STREAM_JSON_REFUSED_FLAGS } from '../../shared/protocol/enums.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { AgentPermissionSettingsSchema } from '../../shared/protocol/permission.ts'
import { exhaustive } from '../../shared/domain/protocol-mapping.ts'
import type { AgentPermissionSettings, AgentRef, Bot } from '../../shared/domain/types.ts'
import type { BotImportPack, BotsFacade } from '../facade.ts'
import { newId } from '../ids.ts'
import { fitMemoryDelta, toBot, type BotRecord, type Storage } from '../storage/index.ts'
import { withStorageRetry, type RetryOptions } from '../storage/retry.ts'

export interface BotsDeps {
  readonly storage: Pick<Storage, 'bots' | 'home'>
  /** Whether the bot sits in any room (`BotInRoom` guard); rooms is read, never imported. */
  readonly inAnyRoom?: ((botId: string) => boolean) | undefined
  readonly now?: (() => number) | undefined
  readonly retry?: RetryOptions | undefined
  readonly onEvent?: ((event: 'bot.saved' | 'memory.write' | 'skills.imported', botId: string) => void) | undefined
}

const PALETTE = ['#7c6ff0', '#2f9e7e', '#d97a3a', '#3a7bd9', '#c2506e', '#5a8f2d', '#8a6d3b', '#4a8fa6']

/** Consistent avatar colour from the name so re-creating a bot with the same name looks the same. */
export function avatarColorFor(name: string): string {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return PALETTE[hash % PALETTE.length] ?? PALETTE[0]!
}

const OPHISTORY_MAX = 64

/**
 * The first start flag of a Claude Code–family kind's args that is refused, if any (`CLAUDE_STREAM_JSON_REFUSED_FLAGS`), in either
 * spelling (`--flag value` / `--flag=value`). The skip flags make the CLI skip the permission prompt tool, so the room would never
 * see an approval or question card for that bot — the opposite of what the editor and README promise. The permission flags are
 * sent only from the structured permission setting; `--settings` is never sent at all.
 */
export function refusedStreamJsonFlag(args: readonly string[]): string | undefined {
  return args.find((arg) => CLAUDE_STREAM_JSON_REFUSED_FLAGS.includes(arg.includes('=') ? arg.slice(0, arg.indexOf('=')) as string : arg))
}

/**
 * The stored form of a binding. Every external kind keeps its own kind, command and a copied `args`
 * (an unknown kind never collapses into dsh-agent); the Facade is also called without the wire's zod
 * in front of it, so a blank command is refused here too (`invalidRequest`).
 */
export function agentRecordOf(agent: AgentRef): BotRecord['agent'] {
  if (agent.kind === 'dsh-agent') return { kind: 'dsh-agent' }
  if (agent.kind !== 'cli-acp' && agent.kind !== 'claude-code' && agent.kind !== 'ccb-dev') return exhaustive(agent.kind)
  const command = agent.command.trim()
  if (command === '') throw new BotRoomsError('invalidRequest', `agent kind '${agent.kind}' needs a start command`)
  if (!Array.isArray(agent.args) || agent.args.some((arg) => typeof arg !== 'string')) {
    throw new BotRoomsError('invalidRequest', `agent kind '${agent.kind}' takes arguments as an array of strings`)
  }
  if (agent.kind === 'claude-code' || agent.kind === 'ccb-dev') {
    const refused = refusedStreamJsonFlag(agent.args)
    if (refused !== undefined) {
      throw new BotRoomsError('invalidRequest', `agent kind '${agent.kind}' does not take ${refused}: it would bypass the room's approval cards (refused: ${CLAUDE_STREAM_JSON_REFUSED_FLAGS.join(', ')})`)
    }
  }
  return { kind: agent.kind, command, args: [...agent.args] }
}

/**
 * The stored form of a permission setting (a copy: the caller's rule list is never shared with the record), or
 * `undefined` for "not set" (absent / `null`) — so a cleared setting is stored like one that never existed.
 * Validated with the wire's schema because the Facade is also called without `host/api` in front of it: an
 * invalid or empty setting (`{}`, `allow: []`) is `invalidRequest`. Every kind may store one (the backend
 * decides whether the kind is sent it).
 */
export function permissionRecordOf(settings: AgentPermissionSettings | null | undefined): BotRecord['permission'] {
  if (settings === undefined || settings === null) return undefined
  const parsed = AgentPermissionSettingsSchema.safeParse(settings)
  if (!parsed.success) throw new BotRoomsError('invalidRequest', `permission setting: ${parsed.error.message}`)
  return { ...(parsed.data.mode === undefined ? {} : { mode: parsed.data.mode }), ...(parsed.data.allow === undefined ? {} : { allow: [...parsed.data.allow] }) }
}

export function createBots(deps: BotsDeps): BotsFacade {
  const table = deps.storage.bots
  const home = deps.storage.home
  const sleep = deps.retry?.sleep
  const retryOptions: RetryOptions = { sleep }
  const memoryRetryDelays = LIMITS.memoryRetryDelaysMs

  /* ---------- per-bot serial MEMORY queue (I13) ---------- */
  const tails = new Map<string, Promise<void>>()
  const queued = new Map<string, number>()
  const opHistory = new Map<string, Map<string, Promise<void>>>()

  const requireBot = (botId: string): Bot => {
    const record = table.get(botId)
    if (record === undefined) throw new BotRoomsError('BotNotFound', botId)
    return toBot(record)
  }

  const nameTaken = (name: string, exceptId?: string): boolean =>
    table.list().some((record) => record.id !== exceptId && record.name.toLocaleLowerCase() === name.toLocaleLowerCase())

  async function appendMemoryOnce(botId: string, text: string): Promise<void> {
    const current = await home.readMemory(botId)
    const next = current.length === 0 ? text : `${current}\n\n${text}`
    await home.writeMemory(botId, next)
  }

  async function withMemoryRetry(botId: string, write: () => Promise<void>): Promise<void> {
    let attempt = 0
    for (;;) {
      try {
        await write()
        return
      } catch (error) {
        if (attempt >= memoryRetryDelays.length) {
          throw new BotRoomsError('MemoryWriteFailed', `${botId}: ${String(error)}`)
        }
        await (sleep ?? ((ms: number) => new Promise((resolve) => { setTimeout(resolve, ms) })))(memoryRetryDelays[attempt] ?? 0)
        attempt += 1
      }
    }
  }

  /**
   * The one entry to MEMORY.md per bot (I13): every write — append or a whole-file import — runs
   * after the previous one settled, under the same bound (`memoryQueueMax`); a full queue refuses
   * with `MemoryWriteFailed` rather than waiting without limit.
   */
  function enqueueMemoryWrite(botId: string, write: () => Promise<void>): Promise<void> {
    const pendingCount = queued.get(botId) ?? 0
    if (pendingCount >= LIMITS.memoryQueueMax) {
      return Promise.reject(new BotRoomsError('MemoryWriteFailed', `${botId}: memory queue full (${pendingCount})`))
    }
    const run = (tails.get(botId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => withMemoryRetry(botId, write))
    queued.set(botId, pendingCount + 1)
    tails.set(botId, run)
    const settle = (): void => {
      queued.set(botId, Math.max(0, (queued.get(botId) ?? 1) - 1))
      if (tails.get(botId) === run) tails.set(botId, Promise.resolve())
    }
    void run.then(settle, settle)
    return run
  }

  return {
    get: (botId) => {
      const record = table.get(botId)
      return record === undefined ? undefined : toBot(record)
    },
    list: () => table.list().map(toBot),
    async create(input) {
      const name = input.name.trim()
      if (nameTaken(name)) throw new BotRoomsError('NameTaken', name)
      if (table.size >= LIMITS.botsMax) throw new BotRoomsError('TooManyBots', `${table.size} >= ${LIMITS.botsMax}`)
      const id = newId('bot')
      const agent: BotRecord['agent'] = input.agent === undefined ? { kind: 'dsh-agent' } : agentRecordOf(input.agent)
      const permission = permissionRecordOf(input.permission)
      const record: BotRecord = {
        id,
        name,
        avatarColor: input.avatarColor ?? avatarColorFor(name),
        homeDir: home.dir(id),
        workingDirs: [...(input.workingDirs ?? [])],
        agent,
        paused: false,
        ...(permission === undefined ? {} : { permission }),
      }
      await home.ensure(id)
      await withStorageRetry(() => table.create(id, record), retryOptions)
      deps.onEvent?.('bot.saved', id)
      return toBot(record)
    },
    async update(botId, patch) {
      const current = table.get(botId)
      if (current === undefined) throw new BotRoomsError('BotNotFound', botId)
      const name = patch.name?.trim()
      if (name !== undefined && nameTaken(name, botId)) throw new BotRoomsError('NameTaken', name)
      // Validated before the write so a refused setting leaves the record untouched (like a refused binding).
      const permission = patch.permission === undefined ? undefined : permissionRecordOf(patch.permission)
      await withStorageRetry(() => table.update(botId, (record) => {
        const next: BotRecord = {
          ...record,
          ...(name === undefined ? {} : { name }),
          ...(patch.avatarColor === undefined ? {} : { avatarColor: patch.avatarColor }),
          ...(patch.workingDirs === undefined ? {} : { workingDirs: [...patch.workingDirs] }),
          ...(patch.paused === undefined ? {} : { paused: patch.paused }),
          ...(patch.agent === undefined ? {} : { agent: agentRecordOf(patch.agent) }),
        }
        // The patch leaves `permission` alone → the stored key stays; otherwise the validated value replaces it,
        // and "not set" drops the key so a cleared setting is stored like one that never existed.
        if (patch.permission === undefined) return next
        if (permission === undefined) { const { permission: _dropped, ...without } = next; return without }
        return { ...next, permission }
      }), retryOptions)
      deps.onEvent?.('bot.saved', botId)
      return requireBot(botId)
    },
    async remove(botId) {
      requireBot(botId)
      if (deps.inAnyRoom?.(botId) === true) throw new BotRoomsError('BotInRoom', botId)
      // The home directory stays: SOUL / MEMORY / skills are user data (no backup in v1, known limitation).
      await withStorageRetry(() => table.delete(botId), retryOptions)
    },
    readSoul: (botId) => home.readSoul(botId),
    writeSoul: async (botId, soul) => {
      requireBot(botId)
      await home.writeSoul(botId, soul)
    },
    readMemory: (botId) => home.readMemory(botId),
    appendMemory(botId, delta, opKey) {
      requireBot(botId)
      const seen = opHistory.get(botId)?.get(opKey)
      if (seen !== undefined) return seen
      const text = fitMemoryDelta(delta).text
      const run = enqueueMemoryWrite(botId, () => appendMemoryOnce(botId, text))
        .then(() => { deps.onEvent?.('memory.write', botId) })
      let history = opHistory.get(botId)
      if (history === undefined) {
        history = new Map()
        opHistory.set(botId, history)
      }
      history.set(opKey, run)
      if (history.size > OPHISTORY_MAX) {
        const oldest = history.keys().next().value
        if (oldest !== undefined) history.delete(oldest)
      }
      return run
    },
    async importPack(botId, pack: BotImportPack) {
      requireBot(botId)
      if (pack.soul !== undefined) await home.writeSoul(botId, pack.soul)
      // I13: the whole-file import goes through the same serial queue as appends, so a read-modify-write
      // in flight cannot be overwritten (and lose a line) by it.
      if (pack.memory !== undefined) await enqueueMemoryWrite(botId, () => home.writeMemory(botId, pack.memory as string))
      const skills = pack.skills ?? []
      for (const skill of skills) await home.writeSkill(botId, skill.name, skill.content)
      // The dsh skills registry caches completed catalogs; the L4 mount drops them on this event (design 4.3 skills row).
      if (skills.length > 0) deps.onEvent?.('skills.imported', botId)
    },
  }
}
