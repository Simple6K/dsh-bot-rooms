/**
 * `bot-rooms` CLI wire shapes (design 3.4 `host/cli` route row, 3.5 tool reach, ADR-13): the
 * private file the host writes for the subprocess, the request body of every verb, and the
 * response envelope. The token never appears in any body or log line — it travels only in the
 * `x-bot-rooms-token` header.
 */
import { z } from 'zod'
import { FOLLOW_UP_MODES } from './enums.ts'
import { BotRoomsError } from './errors.ts'
import { LIMITS } from './limits.ts'
import { CLI_VERBS, type CliVerb } from './routes.ts'

export const CLI_TOKEN_HEADER = 'x-bot-rooms-token'
/** `$DSH_HOME/<this>`: written at startup with mode 0600, removed on unload. */
export const CLI_TOKEN_FILE = 'dsh-bot-rooms/cli.json'
/** Environment names the host injects into an ACP subprocess (explicit env merges after the scrub). */
export const CLI_ENV = {
  token: 'DSH_BOT_ROOMS_TOKEN',
  url: 'DSH_BOT_ROOMS_CLI_URL',
  script: 'DSH_BOT_ROOMS_CLI',
  botId: 'DSH_BOT_ROOMS_BOT_ID',
  dispatchId: 'DSH_BOT_ROOMS_DISPATCH_ID',
} as const

const id = z.string().min(1).max(200)
const text = (max: number): z.ZodType<string> => z.string().min(1).max(max)

export const CliTokenFileSchema = z.object({
  /** Origin of the dsh webserver, e.g. `http://127.0.0.1:3080`; the CLI posts to `<url><CLI_PREFIX>/<verb>`. Absent when the host wrote the file before the listener bound. */
  url: z.string().min(1).optional(),
  token: z.string().min(16),
})
export type CliTokenFile = z.infer<typeof CliTokenFileSchema>

export const CLI_REQUEST_SCHEMAS = {
  'progress': z.object({
    dispatchId: id,
    text: text(LIMITS.itemTextMax),
    state: z.enum(['running', 'done', 'failed']).optional(),
  }),
  'worker-done': z.object({
    dispatchId: id,
    subject: text(LIMITS.itemTitleMax),
    body: z.string().max(LIMITS.itemDescriptionMax),
    /** Absent or `succeeded` = success; anything else fails the dispatch (`domain.validateWorkerDone`). */
    outcome: z.string().max(40).optional(),
  }),
  'item-update': z.object({
    botId: id,
    itemId: id.optional(),
    to: z.enum(['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled']).optional(),
    note: z.string().max(LIMITS.itemTextMax).optional(),
    comment: text(LIMITS.itemTextMax).optional(),
    title: text(LIMITS.itemTitleMax).optional(),
    description: z.string().max(LIMITS.itemDescriptionMax).optional(),
  }),
  /**
   * #32: what `bot-rooms_item_add` does for a dsh-agent — the caller's own item in a room, `planned`, from the first event on.
   * `roomId` is the room's id or its exact name (the turn body tells the agent the name, like `dispatch`); the caller must sit
   * in the room (`NotMember`). The answer is the item DTO, like `item-update`'s.
   */
  'item-add': z.object({
    botId: id,
    roomId: id,
    title: text(LIMITS.itemTitleMax),
    description: z.string().max(LIMITS.itemDescriptionMax).optional(),
  }),
  'memory-write': z.object({
    botId: id,
    delta: text(LIMITS.memoryDeltaMax),
    /** Idempotency key of the per-bot memory queue (I13); the CLI mints one per call unless retrying. */
    opKey: id.optional(),
  }),
  'item-ask': z.object({
    botId: id,
    itemId: id.optional(),
    questions: z.array(z.object({
      prompt: text(LIMITS.itemTextMax),
      options: z.array(text(LIMITS.itemTitleMax)).max(LIMITS.askOptionsMax),
      multi: z.boolean().optional(),
      recommended: z.number().int().min(0).optional(),
    })).min(1).max(LIMITS.askQuestionsMax),
  }),
  'handoff-reply': z.object({
    botId: id,
    handoffId: id,
    accept: z.boolean(),
    reason: z.string().max(LIMITS.itemTextMax).optional(),
  }),
  /**
   * S2: what the per-child prompt MCP server (`--permission-prompt-tool mcp__bot_rooms_prompt__bot_rooms_prompt`)
   * forwards — Claude Code calls it with exactly `{tool_name, input, tool_use_id}` (`print.ts:4433-4442`).
   * The body carries no identity: the token of the child decides whose turn answers (`CliIdentity.botId`).
   */
  'prompt': z.object({
    tool_name: z.string().min(1).max(200),
    input: z.record(z.string(), z.unknown()),
    tool_use_id: id.optional(),
  }),
  /**
   * Start a worker for the caller's own bot (what `bot-rooms_worker_start` does for a dsh-agent): `roomId` is the
   * room's id or its exact name (the turn body tells the agent the name), `repo` one of the bot's working
   * directories — absent → the room's default. `itemId` links the dispatch to a work item like the tool's `item_id`:
   * the item's owner is woken when the worker reports. A worker's token may not call it (a worker does not dispatch workers).
   */
  'dispatch': z.object({
    botId: id,
    roomId: id,
    repo: z.string().min(1).max(4096).optional(),
    task: text(LIMITS.itemTextMax),
    itemId: id.optional(),
  }),
  /**
   * Design 010 §4.1 ①' (R2): open the next round of the caller's own lineage, on the same worktree and branch — what
   * `bot-rooms_dispatch_follow_up` does for a dsh-agent. `revision` is the new round's task; `dispatchId` names the
   * lineage's tip; `mode` is required: `resume` the previous round's worker session or open a `fresh` one (the answer's
   * `mode` says which one ran). Like `dispatch`, a worker's token may not call it.
   */
  'dispatch-follow-up': z.object({
    botId: id,
    dispatchId: id,
    revision: text(LIMITS.itemTextMax),
    mode: z.enum(FOLLOW_UP_MODES),
  }),
  /**
   * Design 010 §4.2: the facts of the calling worker's previous round (task, report, last steps, commits). The body
   * only repeats the dispatch the worker's token is bound to; the previous round is read from the record's `followUpOf`.
   */
  'prev-round': z.object({
    dispatchId: id,
  }),
} as const

export type CliRequest = { [V in CliVerb]: z.infer<(typeof CLI_REQUEST_SCHEMAS)[V]> & { readonly type: V } }[CliVerb]

export interface CliOk<T = unknown> {
  readonly ok: true
  readonly result: T
}

export interface CliFailure {
  readonly ok: false
  /** `BotRoomsError` code; `invalidRequest` for a body that fails its schema. */
  readonly code: string
  readonly message?: string | undefined
}

/**
 * S2: the `prompt` verb's result — the text the MCP server hands back to Claude Code, i.e. its
 * `PermissionAllowResult` / `PermissionDenyResult` (`claude-code/src/utils/permissions/PermissionPromptToolResultSchema.ts:44-73`).
 * Allow must carry an `updatedInput` (an empty object would be replaced by the original input, `:110-111`).
 */
export const CliPromptReplySchema = z.discriminatedUnion('behavior', [
  z.object({ behavior: z.literal('allow'), updatedInput: z.record(z.string(), z.unknown()) }),
  z.object({ behavior: z.literal('deny'), message: z.string() }),
])
export type CliPromptReply = z.infer<typeof CliPromptReplySchema>

/** Env names of the per-child prompt MCP server (`--mcp-config` `env`): where to call back and with which token. */
export const PROMPT_ENV = {
  url: 'BOT_ROOMS_PROMPT_URL',
  token: 'BOT_ROOMS_PROMPT_TOKEN',
  timeoutMs: 'BOT_ROOMS_PROMPT_TIMEOUT_MS',
} as const

/** Parses one verb body; throws `BotRoomsError('invalidRequest')` with the zod message. */
export function parseCliRequest(verb: CliVerb, body: unknown): CliRequest {
  const parsed = CLI_REQUEST_SCHEMAS[verb].safeParse(body)
  if (!parsed.success) throw new BotRoomsError('invalidRequest', parsed.error.message)
  return { ...parsed.data, type: verb } as CliRequest
}

export function isCliVerb(value: string): value is CliVerb {
  return (CLI_VERBS as readonly string[]).includes(value)
}
