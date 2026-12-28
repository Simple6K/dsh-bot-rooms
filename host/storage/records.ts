/**
 * Persistence model (design 2.3 "持久化模型"): zod schemas + inferred types for the ten tables of
 * domain `dsh_bot_rooms`. Fields are only ever ADDED with `.default()` / `.optional()` (ADR-3,
 * version stays 1). Each `to*` function is the read-side mapping to the L1 domain model; returning
 * the record itself is the compile-time proof that the two shapes agree (no runtime cost).
 * Per-record layout makes every record key a path segment, so keys must be `[a-zA-Z0-9_-]+`.
 */
import { z } from 'zod'
import {
  AGENT_PERMISSION_MODES, APPROVAL_CARD_STATES, APPROVAL_DECISIONS, ASK_STATES, BACKEND_KINDS, DISPATCH_STATES, EXTERNAL_AGENT_KINDS,
  ITEM_EVENT_KINDS, ITEM_STATUSES, MAIL_STATES, PEER_MAIL_TYPES, POST_KINDS, QUESTION_CARD_STATES, REPLY_MODES, TURN_STATES,
  WORKER_CARD_STATES,
} from '../../shared/protocol/enums.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type {
  Bot, BotItem, Card, Dispatch, ItemEvent, Post, Room, Turn,
} from '../../shared/domain/types.ts'
import { SAFE_KEY_RE } from './kv-adapter.ts'

const id = z.string().min(1)
const ms = z.number().int().nonnegative()

/* ---------------------------------------------------------------------------------------------
 * permission settings (bot level, and a room's setting for one member)
 * ------------------------------------------------------------------------------------------- */
// Shape only, no default: a record written before the setting existed still parses (ADR-3). The rule syntax is the
// wire's check (`shared/protocol/permission.ts`); a rule tightened there later must not make a stored table unreadable.
export const PermissionSettingsRecordSchema = z.object({
  mode: z.enum(AGENT_PERMISSION_MODES).optional(),
  allow: z.array(z.string().min(1).max(LIMITS.permissionRuleMaxChars)).max(LIMITS.permissionAllowMax).optional(),
})
export type PermissionSettingsRecord = z.infer<typeof PermissionSettingsRecordSchema>

// The variant with `settings` comes first on purpose, and the bare one refuses a `settings` key: the objects strip
// unknown keys, so the bare `{ inherit: false }` would otherwise match a record whose `settings` did not parse and
// silently turn "send these" into "send nothing". A plain union (two variants share the discriminator value `false`).
export const MemberPermissionRecordSchema = z.union([
  z.object({ inherit: z.literal(true) }),
  z.object({ inherit: z.literal(false), settings: PermissionSettingsRecordSchema }),
  z.object({ inherit: z.literal(false), settings: z.never().optional() }),
])
export type MemberPermissionRecord = z.infer<typeof MemberPermissionRecordSchema>

/* ---------------------------------------------------------------------------------------------
 * bots
 * ------------------------------------------------------------------------------------------- */
// Each external kind is its own member (same shape, no defaults): a record written before a kind existed still parses (ADR-3).
export const AgentRefRecordSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dsh-agent') }),
  ...EXTERNAL_AGENT_KINDS.map((kind) => z.object({ kind: z.literal(kind), command: z.string().min(1), args: z.array(z.string()) })),
])

export const BotRecordSchema = z.object({
  id,
  /** Case-insensitively unique (I9). */
  name: z.string().min(1),
  avatarColor: z.string(),
  /** Absolute `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/` (decision 13). */
  homeDir: z.string(),
  /** Authoritative working directories (decision 12). */
  workingDirs: z.array(z.string()),
  agent: AgentRefRecordSchema,
  paused: z.boolean(),
  /** The bot-level permission setting; absent = not set (the default). */
  permission: PermissionSettingsRecordSchema.optional(),
})
export type BotRecord = z.infer<typeof BotRecordSchema>

/* ---------------------------------------------------------------------------------------------
 * rooms
 * ------------------------------------------------------------------------------------------- */
export const RoomRecordSchema = z.object({
  id,
  name: z.string().min(1),
  memberIds: z.array(id),
  replyMode: z.enum(REPLY_MODES),
  /** Required when `replyMode='bot'`, absent otherwise (I10). */
  designatedBotId: id.optional(),
  /** Room default path only; never merged into a member's `workingDirs` (I21). */
  defaultWorkingDir: z.string().optional(),
  /** Per member bot id, only the members with an explicit (non-inherit) permission setting; absent when none. */
  memberPermissions: z.record(id, MemberPermissionRecordSchema).optional(),
  /**
   * Design 004 K1: the history clear point (`seq` = the room's `lastSeq` at the commit, 0 for an empty room; `at` = ms).
   * Shape only, no default: a row written before it existed parses unchanged (ADR-3). Never deleted with it — the
   * posts stay, only the catch-up and the client's fold read it.
   */
  clearPoint: z.object({ seq: z.number().int().nonnegative(), at: ms }).optional(),
})
export type RoomRecord = z.infer<typeof RoomRecordSchema>

/* ---------------------------------------------------------------------------------------------
 * posts — one record per chunk of ≤ 200 posts, key `chunkKey(roomId, n)` (design 1.4, I16)
 * ------------------------------------------------------------------------------------------- */
export const AuthorRecordSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human') }),
  z.object({ kind: z.literal('bot'), botId: id, name: z.string() }),
  z.object({ kind: z.literal('system') }),
])

const StepRecordSchema = z.object({
  at: ms,
  text: z.string(),
  state: z.enum(['running', 'done', 'failed']).optional(),
})

export const QuestionRecordSchema = z.object({
  prompt: z.string(),
  options: z.array(z.string()),
  multi: z.boolean().optional(),
  recommended: z.number().int().nonnegative().optional(),
  descriptions: z.array(z.string()).optional(),
  header: z.string().optional(),
})
export type QuestionRecord = z.infer<typeof QuestionRecordSchema>

export const CardRecordSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('approval'),
    state: z.enum(APPROVAL_CARD_STATES),
    /** The pending approval's id (`approval.decide` names it). */
    callId: id.optional(),
    toolName: z.string(),
    reason: z.string().optional(),
    decision: z.enum(APPROVAL_DECISIONS).optional(),
  }),
  z.object({
    type: z.literal('question'),
    state: z.enum(QUESTION_CARD_STATES),
    title: z.string(),
    /** S2: a turn question card names its pending question; an item question card has none. */
    callId: id.optional(),
    questions: z.array(QuestionRecordSchema),
    answer: z.array(z.string()).optional(),
  }),
  z.object({
    type: z.literal('worker'),
    state: z.enum(WORKER_CARD_STATES),
    task: z.string(),
    branch: z.string().optional(),
    steps: z.array(StepRecordSchema).optional(),
  }),
])
export type CardRecord = z.infer<typeof CardRecordSchema>

/** A human post's quote of a bot reply; shape only, so a record written before it existed still parses (ADR-3). */
export const ReplyRefRecordSchema = z.object({
  postId: id,
  /** Absent when the human quotes their own earlier message (ADR-3: only added, old rows carry it). */
  botId: id.optional(),
  name: z.string(),
  excerpt: z.string(),
})
export type ReplyRefRecord = z.infer<typeof ReplyRefRecordSchema>

/** Design 009 §3 (same shape as the wire's `ReceiptDtoSchema`): what became of telling the direct dispatcher about a failure. */
export const ReceiptRecordSchema = z.object({
  botName: z.string(),
  targetName: z.string().optional(),
  state: z.enum(['notified', 'absent', 'declined', 'failed', 'targetGone']),
  detail: z.string().optional(),
})
export type ReceiptRecord = z.infer<typeof ReceiptRecordSchema>

export const PostRecordSchema = z.object({
  id,
  roomId: id,
  /** Strictly monotonic within the room, no gaps (I1); allocated by the room executor. */
  seq: z.number().int().positive(),
  author: AuthorRecordSchema,
  kind: z.enum(POST_KINDS),
  text: z.string(),
  createdAt: ms,
  commandId: id.optional(),
  /** The only mutable field after the post lands (I14). */
  card: CardRecordSchema.optional(),
  itemId: id.optional(),
  dispatchId: id.optional(),
  turnOpId: id.optional(),
  /** Only on human message posts that quote a bot's reply; optional so older posts still parse (ADR-3). */
  replyTo: ReplyRefRecordSchema.optional(),
  /** System posts that offer a retry (F31 / F26) or carry a failure receipt (design 009); optional so posts written before either existed still parse (ADR-3). */
  notice: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('handoff-incomplete'), turnOpId: id }),
    z.object({ kind: z.literal('mail-failed'), itemId: id, eventId: id }),
    z.object({ kind: z.literal('turn-failed'), turnOpId: id, receipt: ReceiptRecordSchema.optional() }),
    z.object({ kind: z.literal('turn-cancelled'), turnOpId: id, receipt: ReceiptRecordSchema }),
    z.object({ kind: z.literal('worker-failed'), dispatchId: id, receipt: ReceiptRecordSchema }),
  ]).optional(),
})
export type PostRecord = z.infer<typeof PostRecordSchema>

export const PostChunkRecordSchema = z.object({
  roomId: id,
  /** 0-based chunk index; `n` holds seqs of posts number 200n … 200n+199 in append order. */
  chunk: z.number().int().nonnegative(),
  posts: z.array(PostRecordSchema),
})
export type PostChunkRecord = z.infer<typeof PostChunkRecordSchema>

/** `<roomId>_<n>`; the room id keeps its own characters, only the final `_` separates the index. */
export function chunkKey(roomId: string, chunk: number): string {
  return `${roomId}_${chunk}`
}

export function parseChunkKey(key: string): { readonly roomId: string; readonly chunk: number } | undefined {
  const match = /^(.+)_(\d+)$/.exec(key)
  if (match === null) return undefined
  return { roomId: match[1] ?? '', chunk: Number(match[2]) }
}

/* ---------------------------------------------------------------------------------------------
 * turns — key `turnKey(operationId)`
 * ------------------------------------------------------------------------------------------- */
/** Design 009: the two receipt kinds are members of the same union (user-approved, ADR-3: no new table, field or semantics). */
export const TurnTriggerRecordSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('post'), roomId: id, postId: id }),
  z.object({ kind: z.literal('handoff'), roomId: id, mailId: id, fromPostId: id }),
  z.object({ kind: z.literal('handoff_result'), roomId: id, mailId: id }),
  z.object({ kind: z.literal('wake'), roomId: id, eventId: id }),
  z.object({
    kind: z.literal('handoff_failed'), roomId: id, mailId: id, targetName: z.string(), outcome: z.enum(['failed', 'cancelled']),
    error: z.string(), attempts: z.number().int().nonnegative(), settledAt: ms,
  }),
  z.object({ kind: z.literal('worker_failed'), roomId: id, dispatchId: id, cardPostId: id.optional(), outcome: z.enum(['failed', 'cancelled', 'unknown']) }),
])

export const TurnRecordSchema = z.object({
  operationId: id,
  roomId: id,
  botId: id,
  trigger: TurnTriggerRecordSchema,
  state: z.enum(TURN_STATES),
  attempts: z.number().int().nonnegative(),
  lastAttemptAt: ms.optional(),
  /** Frozen catch-up snapshot; absent for `handoff_result` (I4). */
  context: z.string().optional(),
  contextVersion: z.number().int().nonnegative(),
  /** Accumulated running time; paused while an approval / question card waits (C11). */
  runningMs: ms,
  handoffEvaluated: z.boolean(),
  handedTo: z.array(id),
  depth: z.number().int().nonnegative(),
  createdAt: ms,
  updatedAt: ms,
  /** Failure / cancellation / unknown reason of a terminal or `unknown` turn. */
  error: z.string().optional(),
  /**
   * #1 (user's choice A, 2026-12-26; ADR-3, optional): the turn body of the LAST attempt that was delivered — room
   * rules + catch-up + instruction, as `buildTurnBody` produced it at delivery (I4). Each delivered attempt
   * overwrites it; a retried attempt that never delivers leaves the previous one. Absent on rows from before the
   * field and on turns never delivered.
   */
  body: z.string().optional(),
})
export type TurnRecord = z.infer<typeof TurnRecordSchema>

/** `turn:<postId>:<botId>` → `turn__<postId>__<botId>` (colons are not path segments). */
export function turnKey(operationId: string): string {
  return operationId.replaceAll(':', '__')
}

/**
 * The inverse, for the storage change that leaves this layer (`host/api/subscribe.ts`): the client addresses a turn by its
 * operationId, so an event that carries the storage key would never match what a refetch returns (#36). Ids hold no `__`.
 */
export function turnOperationIdOf(key: string): string {
  return key.startsWith('turn__') ? `turn:${key.slice('turn__'.length).replaceAll('__', ':')}` : key
}

/* ---------------------------------------------------------------------------------------------
 * mails
 * ------------------------------------------------------------------------------------------- */
export const MailRecordSchema = z.object({
  id,
  type: z.enum(PEER_MAIL_TYPES),
  state: z.enum(MAIL_STATES),
  roomId: id,
  fromBotId: id,
  toBotId: id,
  srcTurnOpId: id,
  /** Set by `handoff.reply` (`accept=true` only marks the mail answered, C13). */
  answered: z.boolean().optional(),
  /** Rejection reason carried by a `handoff_result` mail. */
  reason: z.string().optional(),
  /**
   * #31 (ADR-3, optional): the two bots' names at commit time. A mail is an immutable fact, and a receipt that is
   * written after one of them was removed (`bot.remove` deletes the row before the target's turn ends) would otherwise
   * fall back to the id. Old rows have neither; the host then reads `bots` and falls back to the id as before.
   */
  fromName: z.string().optional(),
  toName: z.string().optional(),
  createdAt: ms,
})
export type MailRecord = z.infer<typeof MailRecordSchema>

/* ---------------------------------------------------------------------------------------------
 * items — item + append-only events in one record
 * ------------------------------------------------------------------------------------------- */
export const ItemLinkRecordSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('dispatch'),
    ref: id,
    title: z.string().optional(),
    state: z.enum(['working', 'completed', 'failed', 'stopped', 'unknown', 'missing']),
  }),
  z.object({ type: z.literal('pr'), ref: id, url: z.string().optional() }),
  z.object({ type: z.literal('url'), ref: z.string() }),
  z.object({ type: z.literal('file'), ref: z.string() }),
])

export const ItemActorRecordSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('bot'), botId: id }),
  z.object({ kind: z.literal('human') }),
  z.object({ kind: z.literal('system') }),
])

export const ItemMailRecordSchema = z.object({
  state: z.enum(MAIL_STATES),
  attempts: z.number().int().nonnegative(),
  nextAt: ms.optional(),
})

export const ItemEventRecordSchema = z.object({
  id,
  kind: z.enum(ITEM_EVENT_KINDS),
  actor: ItemActorRecordSchema,
  data: z.record(z.string(), z.unknown()),
  at: ms,
  /** `null` for events that never wake the owner (ADR-8). */
  mail: ItemMailRecordSchema.nullable(),
})
export type ItemEventRecord = z.infer<typeof ItemEventRecordSchema>

export const ItemRecordSchema = z.object({
  id,
  /** Human-facing item number, unique within the room; allocated by host/items. */
  number: z.number().int().positive(),
  roomId: id,
  ownerId: id,
  ownerName: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  doneMeans: z.string().nullable(),
  status: z.enum(ITEM_STATUSES),
  links: z.array(ItemLinkRecordSchema),
  /** `questions` is kept so a card write that was interrupted (`opening`) can be re-run at startup. */
  ask: z.object({
    state: z.enum(ASK_STATES),
    questionPostId: id.optional(),
    questions: z.array(QuestionRecordSchema).optional(),
  }).optional(),
  questionPostId: id.optional(),
  version: z.number().int().nonnegative(),
  lastEventId: id,
  events: z.array(ItemEventRecordSchema),
  createdAt: ms,
  updatedAt: ms,
  closedAt: ms.optional(),
  /** Who closed it; a bot may not reopen what its human canceled (domain itemTransition). */
  closedBy: ItemActorRecordSchema.optional(),
})
export type ItemRecord = z.infer<typeof ItemRecordSchema>

/* ---------------------------------------------------------------------------------------------
 * dispatches
 * ------------------------------------------------------------------------------------------- */
export const DispatchRecordSchema = z.object({
  id,
  roomId: id,
  botId: id,
  itemId: id.optional(),
  repo: z.string(),
  task: z.string(),
  branch: z.string(),
  worktreePath: z.string(),
  baseCommit: z.string(),
  state: z.enum(DISPATCH_STATES),
  worker: z.object({ pid: z.number().int().positive().optional(), sessionId: id.optional() }),
  progressPostId: id.optional(),
  startedAt: ms,
  settledAt: ms.optional(),
  reason: z.string().optional(),
  /** Design 010 D7 (user-approved, the only storage change): the previous round's dispatch id; absent = round 1. A row without it parses unchanged (ADR-3). */
  followUpOf: id.optional(),
})
export type DispatchRecord = z.infer<typeof DispatchRecordSchema>

/* ---------------------------------------------------------------------------------------------
 * allowlist — one record per bot, key = botId
 * ------------------------------------------------------------------------------------------- */
export const AllowlistRecordSchema = z.object({
  botId: id,
  /** Tool names the human approved with "always allow" for this bot. */
  tools: z.array(z.string()),
})
export type AllowlistRecord = z.infer<typeof AllowlistRecordSchema>

/* ---------------------------------------------------------------------------------------------
 * commands — idempotency log of successful commands, key = commandId (F22)
 * ------------------------------------------------------------------------------------------- */
export const CommandRecordSchema = z.object({
  id,
  at: ms,
  /** The first successful `CommandResult`; only successes are recorded. */
  result: z.json(),
})
export type CommandRecord = z.infer<typeof CommandRecordSchema>

/* ---------------------------------------------------------------------------------------------
 * backends — session references per bot, key = botId (weak: lost → re-open)
 * ------------------------------------------------------------------------------------------- */
export const BackendRecordSchema = z.object({
  botId: id,
  kind: z.enum(BACKEND_KINDS),
  /**
   * The kind's session id per room (design 003 N2: one session per bot per room). A row written before rooms were
   * bound reads as an empty list; its top-level `sessionId` is that earlier shape and is no longer read or written.
   * Design 011 F6 / §10-1: an entry carries `worktreePath` only for a session born in its own worktree — written with
   * the id in one update; absent = a session from before (cwd = the room directory, never migrated). `sessionId` stays
   * required: there is never a path without a session.
   */
  sessions: z.array(z.object({ roomId: id, sessionId: id, worktreePath: z.string().min(1).optional() })).default([]),
  /** Earlier shape (one session per bot); kept so old rows parse, never read by the session code. */
  sessionId: id.optional(),
  /** External CLI subprocess pid (absent for dsh-agent and for kinds that exit per turn). */
  pid: z.number().int().positive().optional(),
  workers: z.array(z.object({ dispatchId: id, sessionId: id.optional(), pid: z.number().int().positive().optional() })),
})
export type BackendRecord = z.infer<typeof BackendRecordSchema>

/* ---------------------------------------------------------------------------------------------
 * Keys
 * ------------------------------------------------------------------------------------------- */

/** Per-record keys become file names; an unsafe key is a programmer error, caught before any write. */
export function assertSafeKey(table: string, key: string): string {
  if (!SAFE_KEY_RE.test(key)) {
    throw new Error(`table '${table}': record key '${key}' is not path-safe (${SAFE_KEY_RE})`)
  }
  return key
}

/* ---------------------------------------------------------------------------------------------
 * Read-side mappings to the L1 domain model (identity = shape proof)
 * ------------------------------------------------------------------------------------------- */
export function toBot(record: BotRecord): Bot {
  return { ...record, workingDirs: [...record.workingDirs], agent: record.agent }
}

/** Optional record keys become the domain's required-`| undefined` keys (exactOptionalPropertyTypes). */
export function toRoom(record: RoomRecord): Room {
  return { ...record, designatedBotId: record.designatedBotId, defaultWorkingDir: record.defaultWorkingDir }
}

export function toPost(record: PostRecord): Post {
  return {
    ...record,
    commandId: record.commandId,
    card: record.card,
    itemId: record.itemId,
    dispatchId: record.dispatchId,
    turnOpId: record.turnOpId,
    replyTo: record.replyTo,
    notice: record.notice,
  }
}

export function toCard(record: CardRecord): Card {
  return record
}

export function toTurn(record: TurnRecord): Turn {
  return {
    operationId: record.operationId,
    roomId: record.roomId,
    botId: record.botId,
    trigger: record.trigger,
    state: record.state,
    attempts: record.attempts,
    context: record.context,
    contextVersion: record.contextVersion,
    runningMs: record.runningMs,
    handoffEvaluated: record.handoffEvaluated,
    handedTo: record.handedTo,
    depth: record.depth,
  }
}

export function toItem(record: ItemRecord): BotItem {
  return {
    id: record.id,
    roomId: record.roomId,
    ownerId: record.ownerId,
    title: record.title,
    status: record.status,
    links: record.links,
    ask: record.ask,
    version: record.version,
  }
}

export function toItemEvent(record: ItemEventRecord): ItemEvent {
  return { ...record, mail: record.mail === null ? null : { ...record.mail, nextAt: record.mail.nextAt } }
}

export function toDispatch(record: DispatchRecord): Dispatch {
  return {
    ...record,
    itemId: record.itemId,
    worker: { pid: record.worker.pid, sessionId: record.worker.sessionId },
    progressPostId: record.progressPostId,
    settledAt: record.settledAt,
    reason: record.reason,
    followUpOf: record.followUpOf,
  }
}
