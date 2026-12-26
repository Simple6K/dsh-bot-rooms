/**
 * Command payloads (design 2.2 "命令编排", 3.4 Facade rows).
 *
 * Two kinds live here:
 * 1. Browser → host HTTP commands (`CommandDto`): zod-validated on arrival at `host/api`, each
 *    carries a client-minted `commandId` for the `commands` dedup table (F22).
 * 2. Host-internal executor commands (`RoomCommand`): enqueued on a room's user/system queue and
 *    run by the single room executor. Plain types only — they never cross a wire.
 */
import { z } from 'zod'
import { APPROVAL_DECISIONS, APPROVAL_OUTCOMES, REPLY_MODES } from './enums.ts'
import { LIMITS } from './limits.ts'
import { AgentPermissionSettingsSchema, MemberPermissionSchema } from './permission.ts'
import { AgentRefDtoSchema, CardDtoSchema, ItemActorDtoSchema, ItemLinkDtoSchema, type SystemNoticeDto } from './dto.ts'

const id = z.string().min(1)
const commandId = z.string().min(8).max(128)

const envelope = <const T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ commandId, type: z.literal(type), ...shape })

export const CreateBotCommandSchema = envelope('bot.create', {
  name: z.string().trim().min(1).max(64),
  avatarColor: z.string().optional(),
  workingDirs: z.array(z.string()).default([]),
  agent: AgentRefDtoSchema.default({ kind: 'dsh-agent' }),
  /** The bot-level permission setting; absent = not set (the default). */
  permission: AgentPermissionSettingsSchema.optional(),
})
export const UpdateBotCommandSchema = envelope('bot.update', {
  botId: id,
  patch: z.object({
    name: z.string().trim().min(1).max(64).optional(),
    avatarColor: z.string().optional(),
    workingDirs: z.array(z.string()).optional(),
    paused: z.boolean().optional(),
    /** The backend binding (decision 4): the built-in dsh agent loop, or an external CLI kind (`cli-acp` over ACP; `claude-code` / `ccb-dev` over stream-json). */
    agent: AgentRefDtoSchema.optional(),
    /** The bot-level permission setting; `null` clears it (back to not set), absent leaves it alone. */
    permission: AgentPermissionSettingsSchema.nullable().optional(),
  }),
})
export const ImportBotCommandSchema = envelope('bot.import', {
  botId: id,
  soul: z.string().max(LIMITS.soulMax).optional(),
  memory: z.string().max(LIMITS.memoryDeltaMax).optional(),
  skills: z.array(z.object({ name: z.string(), content: z.string() })).optional(),
})

export const CreateRoomCommandSchema = envelope('room.create', {
  name: z.string().trim().min(1).max(64),
  memberIds: z.array(id).max(LIMITS.membersPerRoomMax).default([]),
  /** Chosen by hand at creation (product rule); no implicit default beyond `mentions`. */
  replyMode: z.enum(REPLY_MODES).default('mentions'),
  designatedBotId: id.optional(),
  defaultWorkingDir: z.string().optional(),
})
export const PostCommandSchema = envelope('room.post', {
  roomId: id,
  text: z.string().max(LIMITS.postTextMax),
  /** The bot reply this post quotes (「引用」); the host refuses anything but a bot message of the same room. */
  replyToPostId: id.optional(),
})
/**
 * Design 002: deletes a room and everything under it (posts, turns, items, mails, dispatch records);
 * running turns and workers are cancelled first. Throws RoomNotFound. Never enters the executor —
 * the API calls the Facade directly (like `room.markRead`).
 */
export const RemoveRoomCommandSchema = envelope('room.remove', { roomId: id })
/**
 * Design 004 K2: clears a room's chat history the Orca way — nothing is deleted, the room gets a clear point
 * (`Room.clearPoint`), the client folds what came before it and the bots' catch-up only reads what comes after.
 * Running turns and workers are cancelled first, every member's session of this room is closed and forgotten.
 * Throws RoomNotFound. Never enters the executor — the API calls the Facade directly (like `room.remove`).
 * There is no undo: a fresh commandId per click is the only defence (the confirm layer).
 */
export const ClearRoomHistoryCommandSchema = envelope('room.clearHistory', { roomId: id })
/**
 * Design 002: deletes a bot's record, backend session and approval allowlist; its home directory
 * (SOUL / MEMORY / skills) and history posts stay. Throws BotNotFound / BotInRoom (a member of any
 * room cannot be removed). The message of a `BotInRoom` lists the room names.
 */
export const RemoveBotCommandSchema = envelope('bot.remove', { botId: id })
export const MarkReadCommandSchema = envelope('room.markRead', { roomId: id })
export const AddMemberCommandSchema = envelope('room.addMember', {
  roomId: id,
  botId: id,
  /** The room's setting for this member at join time; absent = inherit (the same as joining without one). */
  permission: MemberPermissionSchema.optional(),
})
export const RemoveMemberCommandSchema = envelope('room.removeMember', { roomId: id, botId: id })
/**
 * The room's permission setting for one member bot (inherit / send nothing / send these). `{ inherit: true }` is
 * also how a setting is cleared: an inheriting member is stored like one that never had a setting. Throws
 * RoomNotFound / NotMember / invalidRequest.
 */
export const SetMemberPermissionCommandSchema = envelope('room.setMemberPermission', {
  roomId: id,
  botId: id,
  permission: MemberPermissionSchema,
})
export const SetReplyModeCommandSchema = envelope('room.setReplyMode', {
  roomId: id,
  mode: z.enum(REPLY_MODES),
  designatedBotId: id.optional(),
})
export const SetDefaultWorkingDirCommandSchema = envelope('room.setDefaultWorkingDir', {
  roomId: id,
  path: z.string().optional(),
})

export const RetryTurnCommandSchema = envelope('turn.retry', { operationId: id })
export const RetryHandoffCommandSchema = envelope('handoff.retry', { turnOpId: id })
/**
 * A human stops one running turn from the stream (#27): a delivered turn is aborted through the backend (its
 * turn-finished carries `cancelled by user`, the 「已取消」 notice and — for a hand-off — the receipt to the asker,
 * design 009), a reserved one settles `cancelled` at once. Same id as `turn.retry`. Throws TurnNotFound.
 */
export const CancelTurnCommandSchema = envelope('turn.cancel', { operationId: id })

/** A human creates a work item for a bot owner; the bot-side `bot-rooms_item_*` tools are the L4 mirror. */
export const CreateItemCommandSchema = envelope('item.create', {
  roomId: id,
  ownerBotId: id,
  title: z.string().trim().min(1).max(LIMITS.itemTitleMax),
  doneMeans: z.string().max(LIMITS.itemTextMax).optional(),
})
/**
 * A human's answer to a question card: exactly one entry per question of the ask, in question
 * order (so the bound is the question bound). Single choice → the label; multi choice → the chosen
 * labels joined by 「、」; with more than one question each entry is `prompt → choices`
 * (`quickReplyText`, `answerEntries` in `shared/domain/items.ts`). The card's `answer` and the
 * item's `commented` event carry the same list.
 *
 * S2 (backward compatible): `itemId` names an item question card; `postId` names a turn question
 * card (a ccb-dev / claude-code AskUserQuestion, no item behind it). Exactly one of them. A turn
 * card also carries `choices` (the raw picks per question, so the agent gets the labels unmunged)
 * and may be dismissed (`reject`) instead of answered.
 */
export const AnswerQuestionCommandSchema = envelope('item.answer', {
  itemId: id.optional(),
  postId: id.optional(),
  answers: z.array(z.string().min(1)).max(LIMITS.askQuestionsMax).default([]),
  /** Raw picks per question, in question order (same shape as the card's choices); a multi-choice answer is an array of labels. */
  choices: z.array(z.array(z.string().min(1)).min(1).max(LIMITS.askOptionsMax)).max(LIMITS.askQuestionsMax).optional(),
  /** The human dismissed a turn question card: the agent is denied, with `reason` when given. */
  reject: z.boolean().optional(),
  reason: z.string().max(LIMITS.itemTextMax).optional(),
}).refine((value) => (value.itemId === undefined) !== (value.postId === undefined), { message: 'exactly one of itemId / postId', path: ['postId'] })
  .refine((value) => value.itemId === undefined || (value.reject !== true && value.choices === undefined && value.reason === undefined), { message: 'reject / choices / reason name a turn question card (postId)', path: ['reject'] })
  .refine((value) => value.reject === true || value.answers.length > 0, { message: 'answers must hold one entry per question', path: ['answers'] })
  .refine((value) => value.reject === true || value.reason === undefined, { message: 'reason goes with reject', path: ['reason'] })
/**
 * F26 / F32 「重发」: a wake the pump gave up on (`mail.state === 'failed'`) is owed again with
 * `attempts = 0`, so the pump retries it up to `mailRetryMax` more times. Only a failed mail can be
 * resent (anything else answers `invalidRequest`), which keeps one click = one bounded round.
 */
export const ResendItemWakeCommandSchema = envelope('item.resend', {
  itemId: id,
  eventId: id,
})
export const TransitionItemCommandSchema = envelope('item.transition', {
  itemId: id,
  to: z.enum(['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled']),
  note: z.string().max(LIMITS.itemTextMax).optional(),
  force: z.boolean().optional(),
})
export const DecideApprovalCommandSchema = envelope('approval.decide', {
  callId: id,
  decision: z.enum(APPROVAL_DECISIONS),
  alwaysAllow: z.boolean().optional(),
})
/**
 * A human ends a running dispatch from its worker card: the worker is cancelled (its process ends,
 * nothing is reported for it), the dispatch becomes `failed` with the reason and the card `terminated`
 * — the F12 settlement, by hand. A dispatch that already settled answers `AlreadyReported`.
 */
export const CancelDispatchCommandSchema = envelope('dispatch.cancel', {
  dispatchId: id,
  reason: z.string().max(LIMITS.itemTextMax).optional(),
})

// Design 010 R1: there is no human follow-up command. A person revises by quoting the worker card and @-mentioning the
// dispatching bot, which calls bot-rooms_dispatch_follow_up (or the CLI verb) in its own turn with the mode it chooses.

export const CommandDtoSchema = z.discriminatedUnion('type', [
  CreateBotCommandSchema, UpdateBotCommandSchema, ImportBotCommandSchema,
  CreateRoomCommandSchema, PostCommandSchema, MarkReadCommandSchema, AddMemberCommandSchema,
  RemoveMemberCommandSchema, SetReplyModeCommandSchema, SetDefaultWorkingDirCommandSchema, SetMemberPermissionCommandSchema,
  RemoveRoomCommandSchema, RemoveBotCommandSchema, ClearRoomHistoryCommandSchema,
  RetryTurnCommandSchema, RetryHandoffCommandSchema, CancelDispatchCommandSchema, CancelTurnCommandSchema,
  CreateItemCommandSchema, AnswerQuestionCommandSchema, ResendItemWakeCommandSchema, TransitionItemCommandSchema, DecideApprovalCommandSchema,
])
export type CommandDto = z.infer<typeof CommandDtoSchema>
export type CommandType = CommandDto['type']

/** Result kinds a command may return; `post` returns the full post result, most others return void. */
export const CommandResultSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('void') }),
  z.object({ type: z.literal('bot'), id }),
  z.object({ type: z.literal('room'), id, degraded: z.boolean().optional() }),
  z.object({ type: z.literal('item'), id }),
  z.object({ type: z.literal('post'), postId: id, audience: z.array(id), paused: z.array(id), turns: z.array(z.object({ operationId: id, botId: id })) }),
])
export type CommandResult = z.infer<typeof CommandResultSchema>

/** `POST /cmd` body and response (design 3.4 `host/api` HTTP row). */
export const CommandRequestSchema = z.object({ command: CommandDtoSchema })
export type CommandRequest = z.infer<typeof CommandRequestSchema>
export const CommandResponseSchema = z.object({ ok: z.literal(true), commandId, result: CommandResultSchema })
export type CommandResponse = z.infer<typeof CommandResponseSchema>

/* ---------------------------------------------------------------------------------------------
 * Host-internal executor commands (never on the wire)
 * ------------------------------------------------------------------------------------------- */

/** Approval request as the backend sink raises it; the resolver lives in `host/turns` (I19). */
export interface ApprovalRequestInfo {
  readonly toolName: string
  readonly reason?: string | undefined
}

export type RoomCommand =
  | { readonly type: 'post'; readonly commandId: string; readonly roomId: string; readonly authorId: string; readonly text: string; readonly replyToPostId?: string | undefined }
  /** Scheduler side: a delivered turn reached a terminal state. `output` is set only on success. */
  | { readonly type: 'turn-finished'; readonly roomId: string; readonly turnOpId: string; readonly output?: string | undefined; readonly error?: string | undefined; readonly state?: 'failed' | 'cancelled' | undefined }
  /** Inline continuation, startup scan (system) or browser retry (user) — one handler (I5, F34). */
  | { readonly type: 'handoff-eval'; readonly roomId: string; readonly turnOpId: string }
  | { readonly type: 'handoff-result'; readonly roomId: string; readonly mailId: string }
  /** Items pump → wake the owner bot of an item event (F26 / F32). */
  | { readonly type: 'wake'; readonly roomId: string; readonly itemId: string; readonly eventId: string; readonly botId: string }
  /**
   * Design 009 DW1 / DW7: `host/dispatch` settled a worker without success → the executor reserves the `worker_failed`
   * receipt turn for `botId` (= the dispatch's bot) and appends the receipt line; `cardPostId` anchors the clear-point
   * guard and is absent for a dispatch that never got a card (WF6 / WF21). Never throws.
   */
  | { readonly type: 'worker-failed'; readonly roomId: string; readonly dispatchId: string; readonly botId: string; readonly cardPostId?: string | undefined; readonly outcome: 'failed' | 'cancelled' | 'unknown'; readonly task: string }
  /** The only write path for card state: executor applies `posts.mutateCard` (ADR-5). */
  | { readonly type: 'card-patch'; readonly roomId: string; readonly postId: string; readonly patch: CardPatchInfo }
  /**
   * A backend raised a permission request. Turn card: `turnOpId` names the turn (the resolver lives in
   * `host/turns`, I19). Worker card (backward compatible): `dispatchId` names the dispatch the card attaches to
   * and `turnOpId` is empty (the resolver lives in `host/dispatch`).
   */
  | { readonly type: 'approval-requested'; readonly roomId: string; readonly callId: string; readonly turnOpId: string; readonly botId: string; readonly request: ApprovalRequestInfo; readonly dispatchId?: string | undefined }
  /** `dispatchId` set → the card belongs to a worker dispatch (`host/dispatch` resolves it), else to a turn. */
  | { readonly type: 'approval-resolved'; readonly roomId: string; readonly callId: string; readonly outcome: ApprovalOutcomeInfo; readonly dispatchId?: string | undefined }
  /** A host-authored notice (step-3 failure, degraded reply mode, unreadable reply after a restart). Resolves to the post id. `notice` marks the posts that offer a retry (F31 / F26). */
  | { readonly type: 'system-post'; readonly roomId: string; readonly text: string; readonly notice?: SystemNoticeDto | undefined }
  /** Items pump: append the question card of `items.ask` (design 1.5 ask row). Resolves to the post id. */
  | { readonly type: 'item-ask'; readonly roomId: string; readonly itemId: string; readonly questions: readonly QuestionInfo[] }
  /** Dispatch: append the worker progress card of a new dispatch (design 4.3 "worker 进度"). Resolves to the post id. */
  | { readonly type: 'worker-card'; readonly roomId: string; readonly dispatchId: string; readonly task: string; readonly branch: string; readonly botId: string }
  /** Browser answer: `items.answer` → patch the card → append a mailed event so the pump wakes the owner. */
  | { readonly type: 'item-answer'; readonly roomId: string; readonly itemId: string; readonly answers: readonly string[] }
  /**
   * S2: a backend raised `sink.onQuestion` for a running turn (ccb-dev / claude-code AskUserQuestion through
   * the prompt channel) — the executor appends a question card attached to that turn, no item needed. Resolves to the post id.
   */
  | { readonly type: 'question-requested'; readonly roomId: string; readonly callId: string; readonly turnOpId: string; readonly botId: string; readonly title: string; readonly questions: readonly QuestionInfo[] }
  /** Browser answer / dismissal of a turn question card: resolve the question in turns, then patch the card. */
  | { readonly type: 'question-answer'; readonly roomId: string; readonly postId: string; readonly callId: string; readonly answers: readonly string[]; readonly choices: readonly (readonly string[])[]; readonly reject: boolean; readonly reason?: string | undefined }

export type RoomCommandType = RoomCommand['type']

export type ApprovalOutcomeInfo = (typeof APPROVAL_OUTCOMES)[number]

/** One question of a question card (design 2.4 `Card.questions`). */
export interface QuestionInfo {
  readonly prompt: string
  readonly options: readonly string[]
  readonly multi?: boolean | undefined
  readonly recommended?: number | undefined
  /** Per-option descriptions in `options` order (an AskUserQuestion carries them); absent when none. */
  readonly descriptions?: readonly string[] | undefined
  /** Short chip label above the prompt (AskUserQuestion `header`). */
  readonly header?: string | undefined
}

/** Mutable card fields per design 2.4 / 4.5; validated by `domain.cardTransition`. */
export type CardPatchInfo = Partial<z.infer<typeof CardDtoSchema>>

/** Actor attached to item writes routed through the executor. */
export type ItemActorInfo = z.infer<typeof ItemActorDtoSchema>
export type ItemLinkInfo = z.infer<typeof ItemLinkDtoSchema>
