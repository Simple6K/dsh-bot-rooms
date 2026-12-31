/**
 * Facade — the only public surface of L3 (design 3.2 / 3.4). Each row of the 3.4 contract table
 * lands here as a TypeScript signature with its precondition and failure semantics. Only `rooms`
 * (the executor) calls the leaves synchronously; leaves reach the executor through
 * `rooms.enqueue` (async). Every method throws `BotRoomsError` with the listed code — nothing is
 * swallowed (errors bubble to host/api → HTTP `{code}`).
 */
import type { ApprovalDecision, ApprovalOutcome, ReplyMode } from '../shared/protocol/enums.ts'
import type { RoomCommand } from '../shared/protocol/commands.ts'
import type { TurnActivityDto } from '../shared/protocol/dto.ts'
import type { ProgressStep } from './ports.ts'
import type { TurnLine } from './turns/lines.ts'
import type {
  AgentPermissionSettings, AgentRef, Bot, BotItem, Card, Dispatch, FollowUpOpened, ItemActor, ItemEvent, ItemLink, ItemQuestion, ItemTitleSource, MemberPermission, Post, PreviousRound, Room, Turn, TurnState, TurnTrigger,
  WorkerDoneInput,
} from '../shared/domain/types.ts'
import type { FollowUpMode } from '../shared/domain/dispatch-lineage.ts'

/* ---------------------------------------------------------------------------------------------
 * bots — table `bots` + home directory files (design 2.2 host/bots; I9, I13)
 * ------------------------------------------------------------------------------------------- */

export interface BotPatch {
  readonly name?: string | undefined
  readonly avatarColor?: string | undefined
  readonly workingDirs?: readonly string[] | undefined
  readonly paused?: boolean | undefined
  readonly agent?: AgentRef | undefined
  /** `null` clears the bot-level permission setting; absent leaves it. Throws invalidRequest for an invalid one. */
  readonly permission?: AgentPermissionSettings | null | undefined
}

export interface BotImportPack {
  readonly soul?: string | undefined
  readonly memory?: string | undefined
  readonly skills?: readonly { readonly name: string; readonly content: string }[] | undefined
}

export interface BotsFacade {
  get(botId: string): Bot | undefined
  list(): readonly Bot[]
  /** Throws NameTaken (case-insensitive, I9) / TooManyBots / invalidRequest (an invalid `permission`). Creates `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/`. */
  create(input: {
    readonly name: string
    readonly avatarColor?: string | undefined
    readonly workingDirs?: readonly string[] | undefined
    readonly agent?: AgentRef | undefined
    /** The bot-level permission setting; an empty one stores nothing (the default). */
    readonly permission?: AgentPermissionSettings | null | undefined
  }): Promise<Bot>
  /** Throws BotNotFound / NameTaken / invalidRequest. */
  update(botId: string, patch: BotPatch): Promise<Bot>
  /**
   * Throws BotNotFound / BotInRoom (a member of any room cannot be removed; the message lists the room
   * names — design 002). Semantics extended by design 002: the record goes, then the bot's running turns
   * and workers are cancelled, its backend session / agent is disposed, its allowlist row and session
   * row go. The home directory (SOUL / MEMORY / skills) and its history posts stay.
   */
  remove(botId: string): Promise<void>
  readSoul(botId: string): Promise<string>
  /** Throws SoulTooLong (> LIMITS.soulMax code units); the only SOUL.md writer. */
  writeSoul(botId: string, soul: string): Promise<void>
  readMemory(botId: string): Promise<string>
  /** The single MEMORY.md write entry (I13): per-bot serial queue of LIMITS.memoryQueueMax; `(botId, opKey)` idempotent. Throws MemoryWriteFailed when the queue is full or after 3 retries. */
  appendMemory(botId: string, delta: string, opKey: string): Promise<void>
  /** Reserved import surface (no templates in v1): writes SOUL / MEMORY / skills through the same serial queue. */
  importPack(botId: string, pack: BotImportPack): Promise<void>
}

/* ---------------------------------------------------------------------------------------------
 * rooms — table `rooms`, `commands`; the room executor (design 3.4, I10, I18, I21)
 * ------------------------------------------------------------------------------------------- */

/** RoomIndex entry (host memory, design 4.3); rebuilt from tail chunks at startup. */
export interface RoomSummary {
  readonly id: string
  readonly name: string
  readonly memberCount: number
  readonly replyMode: ReplyMode
  readonly designatedBotId: string | undefined
  readonly defaultWorkingDir: string | undefined
  readonly unread: number
  readonly postCount: number
  readonly lastSeq: number
  readonly lastAt: number | undefined
}

export interface RoomScheduler {
  /**
   * user queue < 64, system queue < 16. The system kind must never be awaited from inside this
   * room's executor (I18) — continue inline instead. `user` full → throws RoomQueueFull (429);
   * `system` full → blocks the caller until a slot frees; executor errors propagate unchanged.
   */
  enqueue(cmd: RoomCommand, kind: 'user' | 'system'): Promise<unknown>
}

export interface RoomsFacade extends RoomScheduler {
  get(roomId: string): Room | undefined
  list(): readonly Room[]
  /** Throws RoomNameTaken / TooManyRooms / BotNotFound / NotMember (member or designated bot) / RoomFull (> 10 members). */
  create(input: {
    readonly name: string
    readonly memberIds: readonly string[]
    readonly replyMode: ReplyMode
    readonly designatedBotId?: string | undefined
    readonly defaultWorkingDir?: string | undefined
  }): Promise<Room>
  /**
   * Steps 1 → 1.5 → 2 → 3 → 4 of design 4.1, all inside the executor. Throws RoomNotFound /
   * MentionInvalid / MentionAmbiguous / TextTooLong / HistoryUnreadable / GlobalTurnQueueFull (1.5,
   * nothing written) / RoomQueueFull. Step 3 failure: turn records removed, post kept, 1.5
   * reservation released, system post "未唤醒任何成员，请重新 @", throws InternalError (HTTP 500).
   * A thrown command never writes the `commands` table; a repeated `commandId` returns the first result (F22).
   * `replyToPostId` quotes a bot message (「引用」): the quoted bot is addressed like an `@`. Throws
   * PostNotFound / invalidRequest (a post of another room, or not a bot message); nothing written.
   */
  post(cmd: { readonly roomId: string; readonly authorId: string; readonly text: string; readonly commandId: string; readonly replyToPostId?: string | undefined }): Promise<PostResult>
  /** Throws RoomNotFound. Clears the unread counter of the current room only. */
  markRead(roomId: string): void
  /** Throws RoomNotFound / BotNotFound / invalidRequest (already a member — `NotMember` keeps meaning "is not a member"; an invalid `permission`) / RoomFull. */
  addMember(roomId: string, botId: string, permission?: MemberPermission | undefined): Promise<void>
  /**
   * The room's permission setting for one member bot (the room level of the three-level rule in
   * `shared/domain/permissions.ts`): inherit, send nothing, or send these. `{ inherit: true }` clears it — an
   * inheriting member is stored like one that never had a setting. Throws RoomNotFound / NotMember / invalidRequest.
   */
  setMemberPermission(roomId: string, botId: string, permission: MemberPermission): Promise<void>
  /**
   * Throws RoomNotFound / NotMember. When `replyMode='bot'` and `designatedBotId=botId`, the same
   * command sets `replyMode='mentions'`, clears `designatedBotId`, writes one system post and
   * returns `degraded:true` (decision 11, I10). Never re-selects another member. The member's
   * permission setting leaves with it.
   */
  removeMember(roomId: string, botId: string): Promise<{ readonly degraded: boolean }>
  /** Throws RoomNotFound / NotMember (`mode='bot'` requires a member); no implicit fallback. */
  setReplyMode(roomId: string, mode: ReplyMode, designatedBotId?: string | undefined): Promise<void>
  /** Writes the `rooms` table only — never a member's `workingDirs` (I21). Path must be absolute or undefined. */
  setDefaultWorkingDir(roomId: string, path: string | undefined): Promise<void>
  /**
   * Design 002 R1–R6 (added): deletes the room and everything under it — its posts, turns, items, mails
   * and dispatch records; running turns are settled `cancelled` and running workers cancelled first.
   * Throws RoomNotFound. A failure after the room row is gone leaves orphans that the startup sweep
   * removes; the command is idempotent per commandId like every command (F22).
   */
  remove(roomId: string): Promise<void>
  /**
   * Design 004 C1–C6 (added): clears the room's chat history without deleting anything. Every live turn of
   * the room is settled `cancelled('history cleared')` and its running workers cancelled first, then every
   * member's (bot, room) session of this room is closed and forgotten (design 003 N7), then the clear point
   * `Room.clearPoint { seq, at }` is written (the commit point: `seq` = the room's `lastSeq` inside the write
   * chain). Posts, items, dispatch records, settings and members stay. Throws RoomNotFound. Idempotent per
   * commandId like every command (F22); there is no undo and a new commandId moves the point forward.
   */
  clearHistory(roomId: string): Promise<void>
  summaries(): readonly RoomSummary[]
  /** `RoomIndex.subscribe` (C18): api pushes each summary into the SSE ring as `kind='room'`. */
  subscribe(listener: (summary: RoomSummary) => void): () => void
}

export interface PostResult {
  readonly post: Post
  readonly audience: readonly string[]
  readonly paused: readonly string[]
  readonly turns: readonly { readonly operationId: string; readonly botId: string }[]
}

/* ---------------------------------------------------------------------------------------------
 * posts — table `posts`; the single writer (I14, I16)
 * ------------------------------------------------------------------------------------------- */

export interface PostsFacade {
  /** Caller must be the room executor. Throws PostTooLarge; storage failures per F15. Chunk policy: existing chunk → `KvTable.update`; full (200) or first post → new key `put`. */
  append(roomId: string, post: Omit<Post, 'seq'>): Promise<Post>
  /** Caller must be the room executor (card-patch / approval-* commands). Throws PostNotFound / InvalidCardTransition (unchanged). */
  mutateCard(postId: string, patch: Partial<Card>): Promise<void>
  /** Newest-last page ending before `beforeSeq`; in-memory read. */
  page(roomId: string, opts?: { readonly beforeSeq?: number | undefined; readonly limit?: number | undefined }): Promise<readonly Post[]>
  get(postId: string): Post | undefined
  /**
   * Design 002 R5 (added): deletes every post chunk of the room and the in-memory `postId → room` index.
   * Returns the number of chunk records deleted; 0 for a room without posts.
   */
  removeRoom(roomId: string): Promise<number>
}

/* ---------------------------------------------------------------------------------------------
 * turns — table `turns` + slot map + pending counter + FIFOs + approval resolvers (I2, I17, I19, I20)
 * ------------------------------------------------------------------------------------------- */

export interface ReserveOptions {
  /** true (post path): the executor already added the global count; reserve only asserts. */
  readonly preReserved?: boolean | undefined
  /**
   * The depth written into every turn this call creates (`DECISIONS.md` O-1). The hand-off paths reserve BEFORE the mail
   * `turnDepth` reads is committed, so they pass it from the handing / failing turn they hold; absent → `turnDepth(trigger)`
   * (the stored mail's source turn). A replayed reserve of an existing turn is still a no-op: its stored depth stays.
   */
  readonly depth?: number | undefined
}

export type TurnSettlement =
  | { readonly kind: 'done'; readonly text: string }
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'cancelled'; readonly reason: string }
  | { readonly kind: 'unknown'; readonly reason: string }

export interface TurnsFacade {
  /**
   * Throws NotMember (room missing or bot not a member, I20); returns existing turns for a
   * repeated trigger (idempotent, I3). Global reservation (I17): without `preReserved` the entry
   * atomically adds `botIds.length` and throws GlobalTurnQueueFull (> 100, nothing written) on
   * overflow, rolling its own add back on write failure; with `preReserved:true` it only asserts
   * the count and throws InternalError otherwise, never subtracting — the executor releases.
   * `snapshots` omitted → computed from the room's last 40 posts (wake / handoff); empty for
   * `handoff_result`; required when `preReserved`. `opts.depth` is the created turns' chain depth
   * (`ReserveOptions`; absent → derived from the trigger's mail).
   */
  reserve(trigger: TurnTrigger, botIds: readonly string[], snapshots?: ReadonlyMap<string, string> | undefined, opts?: ReserveOptions): Promise<readonly Turn[]>
  /** Every turn already `reserved`; a failed count assertion is an implementation error → InternalError + release. */
  pushFifo(turns: readonly Turn[]): Promise<void>
  /** Step 1.5 atomic add on behalf of the post path; false → caller throws GlobalTurnQueueFull, nothing written. */
  addPending(count: number): boolean
  /** Releases a reservation the caller made through `addPending` (step 2 / 3 failure or after delivery). */
  releasePending(count: number): void
  /**
   * Terminal transition (F1 / F2 / F5 / F18): writes state, settles pending approval resolvers with
   * `cancelled` (F9), frees the slot. A turn still `reserved` gives its global reservation back
   * here — the one settlement entry for every path that never delivered (I17). Resolves false when
   * nothing was written (already terminal, record gone, or the module's `onlyReserved` guard, #27).
   */
  settle(operationId: string, settlement: TurnSettlement): Promise<boolean>
  /** Single-record atomic write of `handedTo` (append-only) and `handoffEvaluated=true`; idempotent; throws TurnNotFound. */
  markHanded(operationId: string, handedTo: readonly string[]): Promise<void>
  /** Throws UnknownApproval / AlreadyResolved; calls the resolver exactly once. */
  resolveApproval(callId: string, outcome: ApprovalOutcome): Promise<void>
  /** Listener errors are warned and counted, never rethrown at storage (F30). */
  subscribe(listener: (turnOpId: string, state: TurnState) => void): () => void
  /** false while the bot already runs a `delivered` turn in that room (I2 per (bot, room), design 003 N3). */
  acquireSlot(botId: string, roomId: string): boolean
  /** Human retry (F1): allowed while `attempts < 3`; rebuilds the snapshot with `contextVersion+1`. Throws TurnNotFound / InternalError. */
  retry(operationId: string): Promise<void>
  /** Human cancel: aborts the delivered turn through the backend; throws TurnNotFound. */
  cancel(operationId: string): Promise<void>
  /**
   * Design 008 K5 / K6: the turn's activity ring — live while `delivered`, frozen once terminal — for the board
   * entry's `activity`. `undefined` for a turn that never signalled, whose ring was evicted (N7), or after a
   * restart (N3): the ring lives in host memory only.
   */
  activityOf(operationId: string): TurnActivityDto | undefined
  /**
   * The record's last `updatedAt` (host clock) — `Turn` carries no clock, and the SSE exit's board entry
   * (`updatedAt`, the client's refetch base) must read the stored one, not the push time. `undefined` once the
   * record is gone; the exit then falls back to its own clock.
   */
  updatedAtOf(operationId: string): number | undefined
  /**
   * Design 011 N3 / F7: the line-dependent keys of the turn's board entry — `fork` for a turn on a fork line,
   * `queuedReason` for a reserved turn waiting behind a busy trunk. Host memory only (`lineOf`), derived at push
   * time, never on the record; `undefined` when neither applies (and always after a restart).
   */
  lineOf(operationId: string): TurnLine | undefined
  /**
   * Design 011 N7 / L13 (read by `host/session-row.ts` when a session id lands): the worktree this process prepared
   * for the (bot, room) whose id has not landed yet — the row write carries it with the id; `undefined` = none.
   * `worktreeRecorded` ends that window; `worktreeRecordFailed` (L13) gives the directory back, closes the cached
   * session and keeps the (bot, room) on the room directory until the session is replaced.
   */
  preparedWorktreeOf(botId: string, roomId: string): string | undefined
  worktreeRecorded(botId: string, roomId: string): void
  worktreeRecordFailed(botId: string, roomId: string): Promise<void>
  /**
   * Design 011 L1: the trunk's session id landed in the row (`host/session-row.ts`, after the write, with or without a
   * worktree) — the trunk became forkable for the adapters whose id arrives late, so the queued reserved turns are
   * re-pushed and the head is judged again.
   */
  sessionIdLanded(botId: string, roomId: string): void
  get(operationId: string): Turn | undefined
  list(roomId?: string | undefined): readonly Turn[]
}

/* ---------------------------------------------------------------------------------------------
 * handoff — table `mails` (I5, C1, C7)
 * ------------------------------------------------------------------------------------------- */

export interface HandoffPlan {
  readonly targets: readonly { readonly botId: string; readonly start: number }[]
  readonly mails: readonly { readonly mailId: string; readonly toBotId: string }[]
}

export interface HandoffFacade {
  factsOf(mailId: string): { readonly srcTurnOpId: string; readonly fromBotId: string; readonly toBotId: string } | undefined
  /** Precondition: turn `done`, `handoffEvaluated=false`, depth < 3, targets are members of `post.roomId`. Empty targets → `{targets: []}` (caller still commits). */
  plan(post: Post, turn: Turn): Promise<HandoffPlan>
  /** Precondition: every target reserved and `mails(sent)` written. Orchestration only: calls `turns.markHanded`, then writes `mails`; idempotent. */
  commit(turnOpId: string, handedTo: readonly string[]): Promise<void>
  /**
   * `botId` is the caller bound by the tool's scope (not forgeable). Precondition: caller is the
   * mail's target and the target turn exists and is unanswered. `accept=true` only marks the mail
   * answered. `accept=false` marks it, writes a `handoff_result` mail (`owed`, source room) and
   * enqueues `handoff-result` (user); enqueue failure leaves the mail `owed` and throws. Throws
   * NotAddressee / AlreadyAnswered (the same `accept` again is idempotent).
   */
  reply(botId: string, handoffId: string, accept: boolean, reason?: string | undefined): Promise<void>
}

/* ---------------------------------------------------------------------------------------------
 * items — table `items` (I6, I7, ADR-8, C10)
 * ------------------------------------------------------------------------------------------- */

export interface ItemEventInput {
  readonly kind: ItemEvent['kind']
  readonly data: Readonly<Record<string, unknown>>
  /** Whether the event owes the owner a wake (ADR-8). */
  readonly mail: boolean
}

/** Field changes of `ItemsFacade.edit`; `addLink` appends a link (Orca `linked` event). */
export interface ItemPatch {
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly doneMeans?: string | undefined
  readonly addLink?: Exclude<ItemLink, { type: 'handoff' }> | undefined
}

/** What `ItemsFacade.detail` reads: the record fields `BotItem` does not carry plus the events. */
export interface ItemDetail {
  readonly item: BotItem
  readonly number: number
  readonly description: string | undefined
  readonly doneMeans: string | undefined
  readonly closedBy: ItemActor | undefined
  readonly events: readonly ItemEvent[]
}

export interface ItemsFacade {
  readonly autoCreate: boolean
  itemIdOfEvent(eventId: string): string | undefined
  get(itemId: string): BotItem | undefined
  /** Full record view for readers (`item_show`); undefined when the item does not exist. */
  detail(itemId: string): ItemDetail | undefined
  list(roomId?: string | undefined): readonly BotItem[]
  events(itemId: string): readonly ItemEvent[]
  /** Throws BotNotFound / RoomNotFound. */
  create(input: {
    readonly roomId: string
    readonly ownerBotId: string
    readonly sourcePostId?: string | undefined
    readonly titleSource?: ItemTitleSource | undefined
    readonly mail?: boolean | undefined
    readonly title: string
    readonly description?: string | undefined
    readonly doneMeans?: string | undefined
    readonly actor: ItemActor
  }): Promise<BotItem>
  /** Throws ItemNotFound / ItemClosed / NotOwner (bot ≠ owner, I7) / ItemHasOpenWork. The first event of an action group carries `mail='owed'`. */
  append(itemId: string, event: ItemEventInput, actor: ItemActor): Promise<BotItem>
  /** Status change through `domain.itemTransition` + `domain.closeGuard`; same throws as `append`. */
  transition(itemId: string, to: BotItem['status'], actor: ItemActor, note?: string | undefined, force?: boolean | undefined): Promise<BotItem>
  /**
   * Title / description / doneMeans change (`edited` event) and / or one appended link (`linked`
   * event), in one record write. Precondition: the item is open for `actor` (same throws as
   * `append`); an empty patch or an over-long field throws invalidRequest.
   */
  edit(itemId: string, patch: ItemPatch, actor: ItemActor): Promise<BotItem>
  /** Precondition: open item, 1–5 questions, ≤ 8 options each. Returns the question-card post id. Opening times out after 30 s; card write retries 3× (5 / 15 / 45 s) via the items pump; exhausted → `ask.state='failed'` + system post. */
  ask(itemId: string, questions: readonly ItemQuestion[], actor: ItemActor): Promise<string>
  /** Precondition: `ask.state='open'`; throws AskClosed. The executor then reserves the wake turn and patches the card. */
  answer(itemId: string, answers: readonly string[], actor: ItemActor): Promise<void>
  /** Single-record atomic; `attempts ≥ 5` → `{state:'failed'}` + system post (F32). Called by the wake executor when `reserve` fails. */
  markOwed(itemId: string, eventId: string, mail: { readonly attempts: number; readonly nextAt: number } | 'failed'): Promise<void>
}

/* ---------------------------------------------------------------------------------------------
 * dispatch — table `dispatches` (I8, C18)
 * ------------------------------------------------------------------------------------------- */

export interface DispatchFacade {
  get(dispatchId: string): Dispatch | undefined
  list(botId?: string | undefined): readonly Dispatch[]
  /**
   * `roomId` selects the room whose `defaultWorkingDir` applies when `repo` is omitted (decision 12).
   * Explicit `repo` must be the room's working directory or below it, or one of the bot's `workingDirs` or
   * below it (design 003 N4). Throws TooManyWorkers (3 / bot, 8 global) /
   * WorktreeFailed / NotYourRepo / NoDefaultWorkingDir / BotNotFound / RoomNotFound.
   */
  start(botId: string, input: { readonly roomId: string; readonly repo?: string | undefined; readonly task: string; readonly itemId?: string | undefined }): Promise<Dispatch>
  /** Precondition: dispatch `running`; `worker_done` takes effect once per dispatchId (I8). Throws AlreadyReported / UnknownDispatch / InvalidOutcome. */
  report(dispatchId: string, workerDone: WorkerDoneInput): Promise<void>
  /** Precondition: dispatch `running`. Throws UnknownDispatch / AlreadyReported. Written via `rooms.enqueue(system: card-patch)`, coalesced ≥ 1 s per card; a full system queue blocks the caller. */
  progress(dispatchId: string, step: ProgressStep): Promise<void>
  /**
   * Design 010 §4.1 (D1 / D2 / D4, R2): a new round on the named dispatch's lineage — same worktree, branch and `baseCommit`,
   * `followUpOf` = the tip; the bot's `mode` decides how the worker continues (`resume` the tip's session with the revision as
   * its next message, or `fresh` with a pointer brief) and the answer's `mode` is the one that ran (a `resume` that could not
   * be restored opened `fresh`). A `running` tip is cancelled silently first, and every refusing guard runs before that cancel.
   * Throws UnknownDispatch / NotOwner (another bot's dispatch) / invalidRequest (blank revision, unknown mode, corrupt chain,
   * not the tip, a follow-up already starting) / FollowUpLimit / TooManyWorkers / WorktreeFailed (round 1's worktree is gone) /
   * NotYourRepo / ItemNotFound / BackendUnavailable / BotNotFound / RoomNotFound; the open's own failures after the record
   * exists leave a `failed` round and rethrow.
   */
  followUp(botId: string, input: { readonly dispatchId: string; readonly revision: string; readonly mode: FollowUpMode }): Promise<FollowUpOpened>
  /**
   * Design 010 §4.2 (D3): the previous round of the dispatch's lineage — its task, state, report body, last card steps and
   * the `baseCommit..HEAD` commits; undefined for a round 1 or a missing predecessor. A failing git is logged, never thrown.
   */
  previousRound(dispatchId: string): Promise<PreviousRound | undefined>
}

/* ---------------------------------------------------------------------------------------------
 * approval — table `allowlist` + in-memory pending table (I19, C12, ADR-12)
 * ------------------------------------------------------------------------------------------- */

export interface ApprovalMeta {
  readonly callId: string
  /** Empty for a worker card (`dispatchId` names it instead). */
  readonly turnOpId: string
  readonly postId: string
  readonly botId: string
  /** Set for a worker's permission request: the dispatch the card attaches to; its resolver lives in `host/dispatch`. */
  readonly dispatchId?: string | undefined
}

export interface ApprovalFacade {
  /** Called by the executor inside `approval-requested`. Throws DuplicateApproval. */
  record(callId: string, meta: ApprovalMeta): void
  /** Called by the executor inside `approval-resolved`; taking removes. Throws UnknownApproval (never swallowed). */
  take(callId: string): ApprovalMeta
  pending(): readonly ApprovalMeta[]
  /** Precondition: card `pending`. Throws AlreadyDecided. Enqueues `approval-resolved`; `alwaysAllow` writes the `allowlist` table (per bot + tool name). */
  decide(callId: string, decision: ApprovalDecision, alwaysAllow?: boolean | undefined): Promise<void>
  isAllowed(botId: string, toolName: string): boolean
}

/** The L3 public surface. `api`, `tools` and `cli` depend on this type only. */
export interface Facade {
  readonly bots: BotsFacade
  readonly rooms: RoomsFacade
  readonly posts: PostsFacade
  readonly turns: TurnsFacade
  readonly handoff: HandoffFacade
  readonly items: ItemsFacade
  readonly dispatch: DispatchFacade
  readonly approval: ApprovalFacade
}
