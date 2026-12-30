/**
 * Protocol (wire) model: zod schemas plus inferred TS types (design 2.3 "协议模型").
 * `host/api` builds these with `toDto` on the way out and validates inbound payloads with zod.
 * Field names are free to diverge from persisted records — persistence never imports this file.
 */
import { z } from 'zod'
import {
  APPROVAL_CARD_STATES, APPROVAL_DECISIONS, ASK_STATES, BOT_LIGHTS,
  DISPATCH_STATES, ITEM_EVENT_KINDS, ITEM_TITLE_SOURCES, ITEM_STATUSES, MAIL_STATES, PEER_MAIL_TYPES, POST_KINDS,
  QUESTION_CARD_STATES, REPLY_MODES, TURN_STATES, WORKER_CARD_STATES,
} from './enums.ts'
import { EXTERNAL_AGENT_KINDS, type ExternalAgentKind } from './enums.ts'
import { LIMITS } from './limits.ts'
import { AgentPermissionSettingsSchema, MemberPermissionMapSchema } from './permission.ts'

const id = z.string().min(1)
const ms = z.number().int().nonnegative()

export const AuthorDtoSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human') }),
  z.object({ kind: z.literal('bot'), botId: id, name: z.string() }),
  z.object({ kind: z.literal('system') }),
])
export type AuthorDto = z.infer<typeof AuthorDtoSchema>

export const AgentRefDtoSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dsh-agent') }),
  // Every external kind has the same shape; each stays its own union member so it is a kind, not a mode.
  ...EXTERNAL_AGENT_KINDS.map((kind) => z.object({ kind: z.literal(kind), command: z.string().min(1), args: z.array(z.string()).default([]) })),
])
export type AgentRefDto = z.infer<typeof AgentRefDtoSchema>
export type ExternalAgentRefDto = Extract<AgentRefDto, { kind: ExternalAgentKind }>

export const BotDtoSchema = z.object({
  id,
  name: z.string().min(1),
  avatarColor: z.string(),
  /** Absolute path of `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/` (decision 13). */
  homeDir: z.string(),
  /** Authoritative working directories; may be empty (decision 12). */
  workingDirs: z.array(z.string()),
  agent: AgentRefDtoSchema,
  paused: z.boolean(),
  /** Host-only: the bot's agent kind has no backend in this installation (external CLI kinds disabled / no subprocess). */
  backendUnavailable: z.boolean().optional(),
  /**
   * The bot-level permission setting (absent = not set). Sent on the start command only for `PERMISSION_SETTINGS_KINDS`;
   * the editor says so for the other kinds.
   */
  permission: AgentPermissionSettingsSchema.optional(),
})
export type BotDto = z.infer<typeof BotDtoSchema>

export const RoomDtoSchema = z.object({
  id,
  name: z.string().min(1),
  memberIds: z.array(id).max(LIMITS.membersPerRoomMax),
  replyMode: z.enum(REPLY_MODES),
  designatedBotId: id.optional(),
  defaultWorkingDir: z.string().optional(),
  /** Per member bot id, only the members with an explicit (non-inherit) setting; a member not listed inherits. */
  memberPermissions: MemberPermissionMapSchema.optional(),
  /**
   * Design 004 K1 / K6: the room's history clear point (`seq` = `lastSeq` at the commit, `at` = ms); absent = never
   * cleared. Only on `RoomDto` (the selected room), never on `RoomSummaryDto`: the stream folds `seq <= clearPoint.seq`.
   */
  clearPoint: z.object({ seq: z.number().int().nonnegative(), at: ms }).optional(),
})
export type RoomDto = z.infer<typeof RoomDtoSchema>

export const RoomSummaryDtoSchema = z.object({
  id,
  name: z.string(),
  memberCount: z.number().int().nonnegative(),
  replyMode: z.enum(REPLY_MODES),
  designatedBotId: id.optional(),
  defaultWorkingDir: z.string().optional(),
  unread: z.number().int().nonnegative(),
  postCount: z.number().int().nonnegative(),
  lastSeq: z.number().int().nonnegative(),
  lastAt: ms.optional(),
})
export type RoomSummaryDto = z.infer<typeof RoomSummaryDtoSchema>

export const ApprovalCardDtoSchema = z.object({
  type: z.literal('approval'),
  state: z.enum(APPROVAL_CARD_STATES),
  /** The pending approval's id (`approval.decide` names it); absent on cards written before it existed. */
  callId: id.optional(),
  toolName: z.string(),
  reason: z.string().optional(),
  decision: z.enum(APPROVAL_DECISIONS).optional(),
})
export const QuestionCardDtoSchema = z.object({
  type: z.literal('question'),
  state: z.enum(QUESTION_CARD_STATES),
  title: z.string(),
  /** S2: a turn question card (no item) names its pending question here; `item.answer` with `postId` answers it. */
  callId: id.optional(),
  questions: z.array(z.object({
    prompt: z.string(),
    options: z.array(z.string()),
    multi: z.boolean().optional(),
    recommended: z.number().int().nonnegative().optional(),
    descriptions: z.array(z.string()).optional(),
    header: z.string().optional(),
  })).min(1).max(LIMITS.askQuestionsMax),
  answer: z.array(z.string()).optional(),
})
export const StepDtoSchema = z.object({
  at: ms,
  text: z.string(),
  state: z.enum(['running', 'done', 'failed']).optional(),
})
export type StepDto = z.infer<typeof StepDtoSchema>
export const WorkerCardDtoSchema = z.object({
  type: z.literal('worker'),
  state: z.enum(WORKER_CARD_STATES),
  task: z.string(),
  branch: z.string().optional(),
  steps: z.array(StepDtoSchema).optional(),
})
export const CardDtoSchema = z.discriminatedUnion('type', [ApprovalCardDtoSchema, QuestionCardDtoSchema, WorkerCardDtoSchema])
export type CardDto = z.infer<typeof CardDtoSchema>
export type ApprovalCardDto = z.infer<typeof ApprovalCardDtoSchema>
export type QuestionCardDto = z.infer<typeof QuestionCardDtoSchema>
export type WorkerCardDto = z.infer<typeof WorkerCardDtoSchema>

/** Design 009 §3: what became of telling the direct dispatcher about a failure; the client renders the result line from `state` alone. */
export const ReceiptDtoSchema = z.object({
  botName: z.string(),
  targetName: z.string().optional(),
  state: z.enum(['notified', 'absent', 'declined', 'failed', 'targetGone']),
  detail: z.string().optional(),
})
export type ReceiptDto = z.infer<typeof ReceiptDtoSchema>

/**
 * The retry a system post offers (F31 / F26 / F32); the client renders the button from the kind, never from `text`.
 * Design 009 K6 / DW5 add the three receipt-bearing kinds. #2: the turn-retry kinds carry a wire-only `triggerSeq`
 * — the seq of the post the turn named by `turnOpId` was triggered through (`turns.triggerSeqOf`), the anchor the
 * host's clear-point guard refuses on. Absent when the trigger has no post (a wake, a card-less dispatch), the turn
 * is gone, or the host predates it; never persisted.
 */
export const SystemNoticeDtoSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('handoff-incomplete'), turnOpId: id, triggerSeq: z.number().int().positive().optional() }),
  z.object({ kind: z.literal('mail-failed'), itemId: id, eventId: id }),
  z.object({ kind: z.literal('turn-failed'), turnOpId: id, receipt: ReceiptDtoSchema.optional(), triggerSeq: z.number().int().positive().optional() }),
  z.object({ kind: z.literal('turn-cancelled'), turnOpId: id, receipt: ReceiptDtoSchema }),
  z.object({ kind: z.literal('worker-failed'), dispatchId: id, receipt: ReceiptDtoSchema }),
])
export type SystemNoticeDto = z.infer<typeof SystemNoticeDtoSchema>

/** The bot reply a human post quotes (same shape as domain `ReplyRef`): a snapshot, readable without the quoted post. */
export const ReplyRefDtoSchema = z.object({
  postId: id,
  /** Absent when the human quotes their own earlier message (2026-12-18). */
  botId: id.optional(),
  name: z.string(),
  excerpt: z.string(),
})
export type ReplyRefDto = z.infer<typeof ReplyRefDtoSchema>

export const PostDtoSchema = z.object({
  id,
  roomId: id,
  /** Strictly monotonic within a room, no gaps (I1). */
  seq: z.number().int().positive(),
  author: AuthorDtoSchema,
  kind: z.enum(POST_KINDS),
  text: z.string(),
  createdAt: ms,
  commandId: id.optional(),
  card: CardDtoSchema.optional(),
  itemId: id.optional(),
  dispatchId: id.optional(),
  /** Present on a human message post that quotes a bot's reply; absent everywhere else. */
  replyTo: ReplyRefDtoSchema.optional(),
  turnOpId: id.optional(),
  notice: SystemNoticeDtoSchema.optional(),
})
export type PostDto = z.infer<typeof PostDtoSchema>

/** Design 009: `handoff_failed` / `worker_failed` are receipt turns (system-triggered, for the direct dispatcher); their facts are frozen here (K2) or read back at delivery (DW2). */
export const TurnTriggerDtoSchema = z.discriminatedUnion('kind', [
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
export type TurnTriggerDto = z.infer<typeof TurnTriggerDtoSchema>

export const TurnDtoSchema = z.object({
  operationId: id,
  roomId: id,
  botId: id,
  trigger: TurnTriggerDtoSchema,
  state: z.enum(TURN_STATES),
  attempts: z.number().int().nonnegative(),
  contextVersion: z.number().int().nonnegative(),
  /** Accumulated running time; pauses while an approval / question card waits (C11). */
  runningMs: ms,
  handoffEvaluated: z.boolean(),
  handedTo: z.array(id),
  depth: z.number().int().nonnegative(),
  createdAt: ms,
  updatedAt: ms,
  error: z.string().optional(),
  /** The frozen catch-up this turn was given (prototype S-CATCHUP-01); absent when empty. */
  catchUp: z.string().optional(),
  /** #1: the full body the last attempt was delivered with (room rules + catch-up + instruction); absent on turns from before the field. Read through `GET /resource?kind=turn`, never on the `/state` board. */
  body: z.string().optional(),
})
export type TurnDto = z.infer<typeof TurnDtoSchema>

export const ItemLinkDtoSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('dispatch'), ref: id, title: z.string().optional(), state: z.enum(['working', 'completed', 'failed', 'stopped', 'unknown', 'missing']) }),
  z.object({ type: z.literal('pr'), ref: id, url: z.string().optional() }),
  z.object({ type: z.literal('url'), ref: z.string() }),
  z.object({ type: z.literal('handoff'), ref: id, toBotId: id }),
  z.object({ type: z.literal('file'), ref: z.string() }),
])
export type ItemLinkDto = z.infer<typeof ItemLinkDtoSchema>

export const ItemActorDtoSchema = z.object({
  kind: z.enum(['bot', 'human', 'system']),
  botId: id.optional(),
})
export type ItemActorDto = z.infer<typeof ItemActorDtoSchema>

export const ItemEventDtoSchema = z.object({
  id,
  kind: z.enum(ITEM_EVENT_KINDS),
  actor: ItemActorDtoSchema,
  data: z.record(z.string(), z.unknown()),
  at: ms,
  /** Whether this event still owes its owner a wake (design 2.1 `ItemEvent.mail`). */
  mail: z.object({
    state: z.enum(MAIL_STATES),
    attempts: z.number().int().nonnegative(),
    nextAt: ms.optional(),
  }).nullable(),
})
export type ItemEventDto = z.infer<typeof ItemEventDtoSchema>

export const ItemDtoSchema = z.object({
  id,
  roomId: id,
  number: z.number().int().positive(),
  ownerId: id,
  ownerName: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  doneMeans: z.string().nullable(),
  status: z.enum(ITEM_STATUSES),
  sourcePostId: id.optional(),
  titleSource: z.enum(ITEM_TITLE_SOURCES).optional(),
  links: z.array(ItemLinkDtoSchema),
  ask: z.object({ state: z.enum(ASK_STATES), questionPostId: id.optional() }).optional(),
  questionPostId: id.optional(),
  version: z.number().int().nonnegative(),
  lastEventId: id,
  events: z.array(ItemEventDtoSchema),
  createdAt: ms,
  updatedAt: ms,
  closedAt: ms.optional(),
})
export type ItemDto = z.infer<typeof ItemDtoSchema>

export const DispatchDtoSchema = z.object({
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
  worker: z.object({ pid: z.number().int().optional(), sessionId: id.optional() }),
  progressPostId: id.optional(),
  startedAt: ms,
  settledAt: ms.optional(),
  reason: z.string().optional(),
  /** Design 010: the previous round's dispatch id; absent = round 1 (the client derives round / tip / chain from it). */
  followUpOf: id.optional(),
})
export type DispatchDto = z.infer<typeof DispatchDtoSchema>

export const PeerMailDtoSchema = z.object({
  id,
  type: z.enum(PEER_MAIL_TYPES),
  state: z.enum(MAIL_STATES),
  roomId: id,
  fromBotId: id,
  toBotId: id,
  srcTurnOpId: id,
  answered: z.boolean().optional(),
})
export type PeerMailDto = z.infer<typeof PeerMailDtoSchema>

export const BotLightDtoSchema = z.enum(BOT_LIGHTS)
export type BotLightDto = z.infer<typeof BotLightDtoSchema>

/** Design 008 N4: one tool line of a turn's activity ring; the whole line `tool: <name> · <detail>`, never a half grapheme. */
export const TurnActivityStepDtoSchema = z.object({
  at: ms,
  /**
   * The whole line `tool: <name> · <detail>`, cut by the host by grapheme into ≤ LIMITS.turnActivityTextMax UTF-16
   * code units. zod's `.max()` counts code points (an astral glyph is one point, two units), so the code-unit
   * bound itself needs the refinement — a 240-unit line of emoji would otherwise pass the wire check.
   */
  text: z.string().min(1).max(LIMITS.turnActivityTextMax).refine((text) => text.length <= LIMITS.turnActivityTextMax, { message: `over ${String(LIMITS.turnActivityTextMax)} code units` }),
  state: z.enum(['running', 'done', 'failed']),
})
export type TurnActivityStepDto = z.infer<typeof TurnActivityStepDtoSchema>

/**
 * Design 008: a turn's activity ring — host memory only, never stored. Absent on the board entry of a turn that
 * sent no signal (a backend without `onActivity`) and of every turn after a restart.
 */
export const TurnActivityDtoSchema = z.object({
  /** The attempt's `deliveredAt` (host clock): the running stopwatch reads `now − startedAt`, never the entry's `since`. */
  startedAt: ms,
  /** Newest last; tool calls only. */
  steps: z.array(TurnActivityStepDtoSchema).max(LIMITS.turnActivityStepsMax),
  /** Tool lines shifted out of the bound. */
  dropped: z.number().int().nonnegative(),
  /** Every tool call of the turn, dropped ones included: the running 「第 N 步」 and the summary's 「N 次工具调用」. */
  toolCalls: z.number().int().nonnegative(),
  /** Present once frozen with a runtime to read: this attempt's running time (pauses excluded). */
  ranMs: ms.optional(),
})
export type TurnActivityDto = z.infer<typeof TurnActivityDtoSchema>

/** Non-persistent turn board entry carried by `kind='turn'` events and `/state` (design 4.2). */
export const TurnBoardEntryDtoSchema = z.object({
  operationId: id,
  roomId: id,
  botId: id,
  state: z.enum(TURN_STATES),
  postId: id.optional(),
  since: ms,
  /** When the turn last changed; the bot light's 「error」 follows the bot's newest turn by this. */
  updatedAt: ms,
  /** Size of the turn's frozen catch-up; absent when empty. */
  catchUpBytes: z.number().int().nonnegative().optional(),
  /** Design 008 K6: the turn's activity ring, live while delivered and frozen once terminal; absent when the turn never signalled. */
  activity: TurnActivityDtoSchema.optional(),
  /**
   * Design 011 N3: the fork line the turn runs on (1..`turns.maxForks`). Host memory only (`lineOf`), never on the
   * record: absent on a trunk turn, on a reserved entry and on every entry after a restart.
   */
  fork: z.number().int().positive().optional(),
  /**
   * Design 011 F7: why a reserved turn still waits while its bot is busy — `lines-full` (every fork taken), `no-fork`
   * (the backend cannot fork), `trunk-busy` (the trunk session is not ready to fork from yet). Derived by the host
   * from memory at every push, never stored; absent while the turn is not queued behind a busy trunk.
   */
  queuedReason: z.enum(['lines-full', 'no-fork', 'trunk-busy']).optional(),
})
export type TurnBoardEntryDto = z.infer<typeof TurnBoardEntryDtoSchema>

/** `/state` response (design 4.2): `atSeq` is sampled before any table is read. */
export const StateDtoSchema = z.object({
  epoch: z.string(),
  atSeq: z.number().int().nonnegative(),
  bots: z.array(BotDtoSchema),
  rooms: z.array(RoomSummaryDtoSchema),
  room: RoomDtoSchema.optional(),
  posts: z.array(PostDtoSchema),
  items: z.array(ItemDtoSchema),
  turns: z.array(TurnBoardEntryDtoSchema),
  /** Worker dispatches of the selected room (BotLight `workerRunning`, design 4.3); absent when no room is selected. */
  dispatches: z.array(DispatchDtoSchema).optional(),
})
export type StateDto = z.infer<typeof StateDtoSchema>

export const PostResultSchema = z.object({
  post: PostDtoSchema,
  /** Bots this post woke (decision 10: one turn per id). */
  audience: z.array(id),
  /** Bots dropped from the audience because they are paused (shown as a hint). */
  paused: z.array(id),
  turns: z.array(z.object({ operationId: id, botId: id })),
})
export type PostResult = z.infer<typeof PostResultSchema>

export const ResourcePageSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('post'), roomId: id, posts: z.array(PostDtoSchema), nextBeforeSeq: z.number().int().positive().optional() }),
  z.object({ kind: z.literal('item'), item: ItemDtoSchema }),
  z.object({ kind: z.literal('turn'), turn: TurnDtoSchema }),
  /** The editor page reads SOUL.md / MEMORY.md with the bot (design 2.2 host/bots read side). */
  z.object({ kind: z.literal('bot'), bot: BotDtoSchema, soul: z.string().optional(), memory: z.string().optional() }),
  z.object({ kind: z.literal('room'), room: RoomDtoSchema }),
  z.object({ kind: z.literal('dispatch'), dispatch: DispatchDtoSchema }),
])
export type ResourcePage = z.infer<typeof ResourcePageSchema>

export const PingDtoSchema = z.object({ ok: z.literal(true), version: z.string(), epoch: z.string() })
export type PingDto = z.infer<typeof PingDtoSchema>
