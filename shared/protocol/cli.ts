/**
 * `bot-rooms` CLI wire shapes (design 3.4 `host/cli` route row, 3.5 tool reach, ADR-13): the
 * private file the host writes for the subprocess, the request body of every verb, and the
 * response envelope. The token never appears in any body or log line — it travels only in the
 * `x-bot-rooms-token` header.
 */
import { z } from 'zod'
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
    itemId: id,
    to: z.enum(['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled']).optional(),
    note: z.string().max(LIMITS.itemTextMax).optional(),
    comment: text(LIMITS.itemTextMax).optional(),
    title: text(LIMITS.itemTitleMax).optional(),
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
    itemId: id,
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

/** Parses one verb body; throws `BotRoomsError('invalidRequest')` with the zod message. */
export function parseCliRequest(verb: CliVerb, body: unknown): CliRequest {
  const parsed = CLI_REQUEST_SCHEMAS[verb].safeParse(body)
  if (!parsed.success) throw new BotRoomsError('invalidRequest', parsed.error.message)
  return { ...parsed.data, type: verb } as CliRequest
}

export function isCliVerb(value: string): value is CliVerb {
  return (CLI_VERBS as readonly string[]).includes(value)
}
