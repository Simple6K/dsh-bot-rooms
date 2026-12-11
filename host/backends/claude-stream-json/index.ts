/**
 * `BotBackend` adapter for the Claude Code–family CLIs over the stream-json print protocol (design
 * 3.5; I2): `kind:'claude-code'` (default command `claude`) and `kind:'ccb-dev'` (default command
 * `ccb-dev`). One backend serves both kinds — the kind is read off the bot and only decides which
 * `backends` row the session id lives in (`knownSession` / `onSession`); the protocol is the same.
 * Orca's `claude-stream-json` connection is the reference (docs/ref/evidence/orca-algorithms.json).
 *
 * One process per turn: `<command> [user args] --print --output-format stream-json --verbose
 * --input-format stream-json --append-system-prompt <persona> [--resume <session id>]`, one `user`
 * message on stdin, then EOF. The agent runs the turn, writes a `result` frame and exits by itself
 * (`/Users/<user>/Desktop/claude-code/src/cli/print.ts:4346-4362` closes the stream on stdin EOF,
 * `:995-997` shuts down after the last result). The `system/init` frame's `session_id` is what the next turn resumes. Verified
 * on a real ccb-dev 2.7.1 (`DECISIONS.md` I2): init → assistant (text / thinking blocks, one per
 * line) → result, exit 0; `--resume` + `--append-system-prompt` both take effect.
 *
 * No tool or permission flag is ever added: the agent keeps its own tools, MCP servers and
 * permission policy — except the prompt channel (S2, `docs/ref/evidence/ccb-dev-prompt-channel.md`):
 * `--mcp-config <private json> --permission-prompt-tool mcp__bot_rooms_prompt__bot_rooms_prompt`.
 * In print mode `AskUserQuestion` has nowhere to go unless the CLI is given an MCP tool to ask
 * through; every child gets one instance of the bundled `prompt-server.mjs`, which forwards each
 * request to the host's `prompt` CLI verb with the child's own token. `AskUserQuestion` becomes a
 * question card on the turn (`sink.onQuestion`), anything else an approval card (`sink.onApproval`);
 * nothing is ever allowed without the human. A `control_request` on stdout stays unanswered (stdin
 * is at EOF); without the channel the agent's own policy decides (`result.permission_denials`).
 */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLI_ENV, PROMPT_ENV, type CliPromptReply } from '../../../shared/protocol/cli.ts'
import { CLI_PREFIX } from '../../../shared/protocol/constants.ts'
import { LIMITS } from '../../../shared/protocol/limits.ts'
import { CLAUDE_STREAM_JSON_KINDS, type ApprovalOutcome, type ClaudeStreamJsonKind } from '../../../shared/protocol/enums.ts'
import { askText } from '../../../shared/domain/items.ts'
import type { Bot, ExternalAgentRef, Question } from '../../../shared/domain/types.ts'
import { newId } from '../../ids.ts'
import {
  BackendOpenError, TurnCancelled, TurnFailed,
  type BackendSession, type BackendSink, type BotBackend, type BotBackendInput, type DisposableBackend, type ProbeReply, type QuestionOutcome, type TurnInput, type TurnOutput, type WorkerInput, type WorkerSession,
} from '../../ports.ts'
import { cliSection } from '../cli-prompt.ts'
import { readNdjson } from '../ndjson.ts'
import { causeOf, isRecord, spawnEnvOf, stripInvisible, toError, type EnvSource, type Log, type SpawnLike, type SubprocessHandleLike, type SubprocessOutcomeLike } from '../process.ts'

/** Transport-owned flags in the order they are appended after the user's args (print.ts:800-802: stream-json output needs --verbose). */
export const STREAM_JSON_TRANSPORT_FLAGS = ['--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json'] as const

/** Boolean user flags the transport owns; a user arg repeating one is dropped. */
const OWNED_BOOLEAN_FLAGS: ReadonlySet<string> = new Set(['--print', '-p', '--verbose'])
/** Value-taking user flags the transport owns (the value that follows is dropped with them). */
const OWNED_VALUE_FLAGS: ReadonlySet<string> = new Set(['--output-format', '--input-format', '--resume', '-r', '--session-id', '--append-system-prompt'])
/** S2: the two flags the prompt channel owns while it is on (a user-supplied `--mcp-config` would be replaced, so it is dropped and logged). */
const PROMPT_OWNED_FLAGS: ReadonlySet<string> = new Set(['--mcp-config', '--permission-prompt-tool'])
/**
 * The CLI's single-value user flags (`src/main.tsx` option chain: `--model <model>`, `--effort <level>` …). Their value is
 * whatever token follows, so `--model --print` means "model named --print" to the CLI: such a value is kept, not dropped
 * as a transport flag (dropping it would leave a dangling `--model` and an unclear error).
 */
const USER_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-d', '--debug', '--debug-file', '--json-schema', '--thinking', '--max-thinking-tokens', '--max-turns', '--max-budget-usd', '--task-budget',
  '--system-prompt', '--system-prompt-file', '--append-system-prompt-file', '--permission-mode', '--model', '--effort', '--agent',
  '--fallback-model', '--workload', '--settings', '-n', '--name', '--agents', '--setting-sources', '--plugin-dir',
])

/** S2: the MCP server name and tool name of the bundled prompt server, and the flag value — the tool's *full* name (a short one is "not found", evidence §2 C). */
export const PROMPT_SERVER_NAME = 'bot_rooms_prompt'
export const PROMPT_TOOL_NAME = 'bot_rooms_prompt'
export const PERMISSION_PROMPT_TOOL = `mcp__${PROMPT_SERVER_NAME}__${PROMPT_TOOL_NAME}`
/** The CLI asks through this tool for `AskUserQuestion` and nothing else (`packages/builtin-tools/src/tools/AskUserQuestionTool/AskUserQuestionTool.tsx:240-246`); every other tool name is an approval. */
export const ASK_USER_QUESTION_TOOL = 'AskUserQuestion'
/** The zero-dependency stdio MCP server shipped beside the bundle (`tsdown.config.ts` copies it into `lib/`). */
export const PROMPT_SERVER_PATH = fileURLToPath(new URL('./prompt-server.mjs', import.meta.url))

/** result subtypes the CLI reports with `is_error:true` (Orca `claude-stream-json-frame-schema.ts:2-54`; anything else is judged by `is_error`). */
export const RESULT_ERROR_SUBTYPES = ['error_during_execution', 'error_max_turns', 'error_max_budget_usd', 'error_max_structured_output_retries'] as const

/** The CLI's own text for a `--resume` id that has no transcript (`DECISIONS.md` E2 probe (d)); the turn then runs again on a fresh session. */
export const RESUME_NOT_FOUND = 'No conversation found with session ID'

export interface ClaudeStreamJsonLimits {
  /** Idle dispose of a bot's session binding (the bot's pending turns are checked first). */
  readonly idleDisposeMs: number
  /** Re-check interval when the idle dispose was skipped because work is pending. */
  readonly idleRecheckMs: number
  /** After the last frame: how long the child may take to exit on its own before it is terminated. */
  readonly exitGraceMs: number
  /** Grace after `terminate()` (cancel, dispose, a frame budget spent) before the teardown is reported failed. */
  readonly terminateGraceMs: number
  /** One stdout line longer than this is dropped and counted as a bad frame. */
  readonly maxLineBytes: number
  /** Frames per turn past which the turn fails and the child is terminated. */
  readonly maxFramesPerTurn: number
  /** Bad frames in a row past which the turn fails and the child is terminated. */
  readonly maxConsecutiveBadFrames: number
  /** How much of the child's stderr is kept for a failure reason. */
  readonly stderrTailMaxChars: number
  /** S2: how long one prompt request may wait for the room; past it the agent is denied (the turn timer itself is paused while a card waits). */
  readonly promptWaitMs: number
  /** S2: prompt requests one turn may raise (each is a card); past it every further request is denied. */
  readonly maxPromptsPerTurn: number
  /** S2: how much of an approval request's summary reaches the card. */
  readonly promptSummaryMaxChars: number
  /**
   * S6: UTF-8 bytes one question card may cost its post (the card's questions as JSON + the post text), well under
   * `postBytesMax` (64 KiB) so the post's own metadata and a non-ASCII script never push it over.
   */
  readonly askCardMaxBytes: number
}

export const CLAUDE_STREAM_JSON_LIMITS: ClaudeStreamJsonLimits = {
  idleDisposeMs: 30 * 60_000,
  idleRecheckMs: 60_000,
  exitGraceMs: 5_000,
  terminateGraceMs: 3_000,
  maxLineBytes: 4 * 1024 * 1024,
  maxFramesPerTurn: 50_000,
  maxConsecutiveBadFrames: 10,
  stderrTailMaxChars: 4_096,
  promptWaitMs: 3 * 60 * 60_000,
  maxPromptsPerTurn: 64,
  promptSummaryMaxChars: 600,
  askCardMaxBytes: 48 * 1024,
}

export interface ClaudeStreamJsonBackendOptions {
  /** Serve only this kind; default: both `CLAUDE_STREAM_JSON_KINDS` (the kind is read off the bot). */
  readonly kind?: ClaudeStreamJsonKind | undefined
  /** `ctx.subprocess.spawn`; undefined → every open fails `BackendOpenError('no-factory')`. */
  readonly spawn?: SpawnLike | undefined
  /** Explicit env merged after the seam's scrub (`DSH_BOT_ROOMS_TOKEN`, `…_CLI_URL`, `…_CLI`); a function is read at every spawn. */
  readonly env?: EnvSource | undefined
  /** SOUL.md of the bot — the head of the appended system prompt. */
  readonly readSoul: (botId: string) => Promise<string>
  /** MEMORY.md of the bot; appended to the system prompt when non-empty (the process is new every turn, so nothing else carries it). */
  readonly readMemory?: ((botId: string) => Promise<string>) | undefined
  /** Last session id of the bot (`backends` table row of the bot's own kind, weak): resumed before a fresh session. */
  readonly knownSession?: ((botId: string) => string | undefined) | undefined
  readonly onSession?: ((botId: string, sessionId: string) => void) | undefined
  /** Whether the bot has queued or running turns; an idle dispose is postponed while true. */
  readonly hasPending?: ((botId: string) => boolean) | undefined
  /** cwd for a bot without working dirs (never the home directory, R6); absent and no cwd → `BackendOpenError('config')`. */
  readonly fallbackCwd?: ((bot: Bot) => string) | undefined
  /** Mints the CLI token of one child, bound to the bot session (`host/cli` `CliIdentityRegistry`); revoked when the child exits. */
  readonly issueToken?: ((identity: { readonly botId: string; readonly dispatchId: string | undefined }) => string) | undefined
  readonly revokeToken?: ((token: string) => void) | undefined
  /**
   * S6: the room's allowlist (`host/approval` `isAllowed` — a tool the human ticked 「总是允许此工具」 for on this bot). An
   * approval request naming such a tool is allowed without a card, like cli-acp and dsh-agent do; it is a recorded human
   * decision, never a default. Absent → every request is a card.
   */
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
  /** Absolute path of the `bot-rooms` script told to the agent; omitted from the prompt when absent. */
  readonly cliPath?: string | undefined
  /** Receives the child's stderr (an inherited stderr would reach the console); default `process.stderr.write`. */
  readonly forwardStderr?: ((chunk: string) => void) | undefined
  readonly now?: (() => number) | undefined
  readonly sleep?: ((ms: number) => Promise<void>) | undefined
  readonly log?: Log | undefined
  readonly limits?: Partial<ClaudeStreamJsonLimits> | undefined
  /**
   * S2: the prompt channel (`--mcp-config` + `--permission-prompt-tool`, the bundled MCP server). Default on; it needs
   * a minted token (`issueToken`) and the CLI url in the child env — without either the child runs without it and asks fail
   * in the CLI itself. Off → neither flag is added and a user's own `--mcp-config` is left alone.
   */
  readonly promptChannel?: boolean | undefined
  /** S2: path of the prompt MCP server; default the `prompt-server.mjs` beside this module (tests may point elsewhere). */
  readonly promptServerPath?: string | undefined
}

/** S2: one forwarded permission-prompt request (`host/cli` `prompt` verb). `toolUseId` dedups inside the turn. */
export interface PromptRequestInfo {
  readonly toolName: string
  readonly input: Readonly<Record<string, unknown>>
  readonly toolUseId: string | undefined
}

export interface ClaudeStreamJsonBackend extends BotBackend, DisposableBackend {
  /** Plugin unload: every in-flight child is terminated; failures aggregate. */
  dispose(): Promise<void>
  /**
   * S2: the `prompt` verb of `botId`'s child. No running turn → denied at once. A repeated `toolUseId` within the turn
   * returns the first reply (one card per call). Every reply is settled by the turn's end, cancel, exit or unload.
   */
  prompt(botId: string, request: PromptRequestInfo): Promise<CliPromptReply>
}

/** The agent ref as this adapter reads it: an external kind with a command and args. */
export type StreamJsonAgentRef = Readonly<Pick<ExternalAgentRef, 'command' | 'args'>>

export type TurnVerdict =
  | { readonly kind: 'success'; readonly text: string }
  | { readonly kind: 'failure'; readonly reason: string }
  | { readonly kind: 'cancelled'; readonly cause: string }

interface Binding {
  readonly botId: string
  readonly kind: ClaudeStreamJsonKind
  agent: StreamJsonAgentRef
  botName: string
  cwd: string
  /** Session id of the bot: from the `backends` row or the last `system/init` frame; undefined → the next turn starts fresh. */
  sessionId: string | undefined
  /** The system prompt appended for the current turn (persona + memory), rebuilt per turn. */
  persona: string
  /** Whether the last child printed a `system/init` (a `--resume` that found no transcript prints none). */
  lastSawInit: boolean
  sink: BackendSink
  /** The in-flight turn (one at a time per bot; turns' slot already guarantees it, this is the defence in depth). */
  inflight: AbortController | undefined
  /** Settles when the in-flight turn ends, whichever way. */
  settled: Promise<void> | undefined
  child: SubprocessHandleLike | undefined
  idleTimer: ReturnType<typeof setTimeout> | undefined
  disposed: boolean
  /** operationId of the in-flight turn (the question / approval card attaches to it); undefined between turns. */
  operationId: string | undefined
  /** S2: the in-flight turn's prompt requests: one reply Promise per tool call, settled no later than the turn. */
  prompts: PromptQueue | undefined
}

/** S2: the per-turn prompt queue (bounded by `maxPromptsPerTurn`); `end()` settles every pending request with a deny. */
interface PromptQueue {
  readonly pending: Map<string, Promise<CliPromptReply>>
  readonly ended: Promise<void>
  readonly redact: (text: string) => string
  end(): void
}

/**
 * The user's args minus the transport-owned flags (they would break the only channel we read)
 * and anything from `--` on (a positional prompt would race the stdin message). A token that is the
 * value of a single-value user flag is kept even when it spells an owned flag (`onKeep`).
 */
export function userArgsOf(
  args: readonly string[],
  onDrop?: (flag: string) => void,
  extraOwned: ReadonlySet<string> = new Set(),
  onKeep?: ((flag: string, of: string) => void) | undefined,
): string[] {
  const kept: string[] = []
  let valueOf: string | undefined = undefined
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string
    if (arg === '--') break
    if (valueOf !== undefined) {
      // The value of the previous flag, whatever it spells.
      const owner = valueOf
      valueOf = undefined
      const spelled = arg.includes('=') ? (arg.slice(0, arg.indexOf('=')) as string) : arg
      if (OWNED_BOOLEAN_FLAGS.has(spelled) || OWNED_VALUE_FLAGS.has(spelled) || extraOwned.has(spelled)) onKeep?.(spelled, owner)
      kept.push(arg)
      continue
    }
    const name = arg.includes('=') ? (arg.slice(0, arg.indexOf('=')) as string) : arg
    if (OWNED_BOOLEAN_FLAGS.has(name)) {
      onDrop?.(name)
      continue
    }
    if (OWNED_VALUE_FLAGS.has(name) || extraOwned.has(name)) {
      onDrop?.(name)
      if (!arg.includes('=')) index += 1
      continue
    }
    if (USER_VALUE_FLAGS.has(name) && !arg.includes('=')) valueOf = name
    kept.push(arg)
  }
  return kept
}

export function buildStreamJsonArgs(parts: {
  readonly command: string
  readonly userArgs: readonly string[]
  readonly persona: string
  readonly sessionId: string | undefined
  /** S2: the private `--mcp-config` file; defined → the prompt channel flags are added and a user's own pair is dropped. */
  readonly promptConfig?: string | undefined
  readonly onDrop?: ((flag: string) => void) | undefined
  readonly onKeep?: ((flag: string, of: string) => void) | undefined
}): string[] {
  const prompt = parts.promptConfig === undefined ? [] : ['--mcp-config', parts.promptConfig, '--permission-prompt-tool', PERMISSION_PROMPT_TOOL]
  return [
    parts.command,
    ...userArgsOf(parts.userArgs, parts.onDrop, parts.promptConfig === undefined ? new Set() : PROMPT_OWNED_FLAGS, parts.onKeep),
    ...STREAM_JSON_TRANSPORT_FLAGS,
    ...prompt,
    '--append-system-prompt', parts.persona,
    ...(parts.sessionId === undefined ? [] : ['--resume', parts.sessionId]),
  ]
}

/* ------------------------------------------------------------------ prompt channel (S2) */

/** The `--mcp-config` JSON: one stdio server, the bundled script under the running node, with the callback address and the child's own token. */
export function promptConfigOf(parts: { readonly serverPath: string; readonly nodePath: string; readonly url: string; readonly token: string; readonly timeoutMs: number }): Record<string, unknown> {
  return {
    mcpServers: {
      [PROMPT_SERVER_NAME]: {
        type: 'stdio', command: parts.nodePath, args: [parts.serverPath],
        env: { [PROMPT_ENV.url]: `${parts.url}${CLI_PREFIX}/prompt`, [PROMPT_ENV.token]: parts.token, [PROMPT_ENV.timeoutMs]: String(parts.timeoutMs) },
      },
    },
  }
}

/** One string field of the request, invisible characters removed, cut to `max` code units with an ellipsis (a card is read by a human, not parsed). */
function cut(text: unknown, max: number): string {
  const value = typeof text === 'string' ? stripInvisible(text).trim() : ''
  return value.length <= max ? value : `${value.slice(0, Math.max(1, max - 1))}…`
}

/**
 * `AskUserQuestion` input → the card's questions (`question` → prompt, `header`, `options[].label` / `.description`,
 * `multiSelect`; `AskUserQuestionTool.tsx:41-67`), or undefined when the shape is not one we can show. Labels are cut to
 * `itemTitleMax`, the prompt to `itemTextMax`; the `answers` keys use the *cut* prompt, which is what the card shows.
 * The whole card is then held to `askCardMaxBytes` (UTF-8, counted the way the room's post guard counts it — the card's
 * questions as JSON plus the post text built from them): a card that reached the room must also fit a post (`postBytesMax`),
 * so past the budget the option descriptions go first, then every remaining text is cut until it fits.
 */
export function askQuestionsOf(input: unknown, askCardMaxBytes: number = CLAUDE_STREAM_JSON_LIMITS.askCardMaxBytes): { readonly title: string; readonly questions: readonly Question[] } | undefined {
  if (!isRecord(input) || !Array.isArray(input.questions) || input.questions.length === 0 || input.questions.length > LIMITS.askQuestionsMax) return undefined
  const questions: Question[] = []
  for (const raw of input.questions) {
    if (!isRecord(raw) || !Array.isArray(raw.options) || raw.options.length === 0 || raw.options.length > LIMITS.askOptionsMax) return undefined
    const prompt = cut(raw.question, LIMITS.itemTextMax)
    if (prompt.length === 0) return undefined
    const labels: string[] = []
    const descriptions: string[] = []
    let described = false
    for (const option of raw.options) {
      if (!isRecord(option)) return undefined
      const label = cut(option.label, LIMITS.itemTitleMax)
      if (label.length === 0) return undefined
      labels.push(label)
      const description = cut(option.description, LIMITS.itemTextMax)
      descriptions.push(description)
      described ||= description.length > 0
    }
    const header = cut(raw.header, LIMITS.itemTitleMax)
    questions.push({
      prompt, options: labels, ...(raw.multiSelect === true ? { multi: true } : {}),
      ...(described ? { descriptions } : {}), ...(header.length === 0 ? {} : { header }),
    })
  }
  const headers = questions.flatMap((question) => (question.header === undefined ? [] : [question.header]))
  const title = cut(headers.join(' / '), LIMITS.itemTitleMax) || ASK_USER_QUESTION_TOOL
  // The title is on the post twice too (its text and the card).
  return { title, questions: fitCard(questions, askCardMaxBytes - 2 * Buffer.byteLength(title, 'utf8'), (list) => cardBytes(title, list)) }
}

/** The bytes the card costs a post: the questions as the card's JSON plus the post text `askText` builds from them. */
function cardBytes(title: string, questions: readonly Question[]): number {
  // The room writes `multi: q.multi, recommended: q.recommended` (an undefined one drops out of the JSON) — same normalisation here.
  const stored = questions.map((question) => ({ prompt: question.prompt, options: [...question.options], multi: question.multi, recommended: question.recommended, ...(question.descriptions === undefined ? {} : { descriptions: [...question.descriptions] }), ...(question.header === undefined ? {} : { header: question.header }) }))
  return Buffer.byteLength(JSON.stringify(stored), 'utf8') + Buffer.byteLength(askText(title, stored), 'utf8')
}

/** Descriptions go first; if the card is still too large, every prompt / header / label is cut, halving the share until it fits (bounded passes). */
function fitCard(questions: readonly Question[], budget: number, bytes: (list: readonly Question[]) => number): Question[] {
  if (bytes(questions) <= budget) return [...questions]
  const bare = questions.map(({ descriptions: _descriptions, ...question }) => question)
  if (bytes(bare) <= budget) return bare
  let part = (text: string): string => text
  // Five halvings of the longest text bring any card under the budget; the ellipsis keeps one code unit of every text.
  for (let pass = 0; pass < 5 && bytes(shrunk(bare, part)) > budget; pass += 1) {
    const share = Math.floor(budget / Math.max(1, bare.reduce((count, question) => count + 2 + question.options.length, 0)) / 2 ** (pass + 1))
    part = (text: string): string => (text.length <= share ? text : `${text.slice(0, Math.max(1, share - 1))}…`)
  }
  return shrunk(bare, part)
}

function shrunk(questions: readonly Question[], part: (text: string) => string): Question[] {
  return questions.map((question) => ({
    prompt: part(question.prompt), options: question.options.map(part),
    ...(question.multi === true ? { multi: true } : {}), ...(question.header === undefined ? {} : { header: part(question.header) }),
  }))
}

/** The approval card's summary: the fields a human recognises (the command, the file…), else the JSON; cut, never HTML. */
export function approvalSummaryOf(toolName: string, input: unknown, maxChars: number): string {
  const known = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'prompt', 'description', 'note']
  const parts: string[] = []
  if (isRecord(input)) {
    for (const key of known) {
      const value = input[key]
      if (typeof value === 'string' && value.trim().length > 0) parts.push(`${key}: ${value.trim()}`)
    }
  }
  const text = parts.length > 0 ? parts.join('\n') : `${toolName} ${JSON.stringify(input) ?? ''}`
  // Control and bidi characters would only scramble — or reorder — what the human reads before allowing; the text is rendered as text, so nothing is escaped as HTML here.
  const flat = stripInvisible(text).trim()
  return flat.length <= maxChars ? flat : `${flat.slice(0, Math.max(1, maxChars - 1))}…`
}

export function allowReply(input: Readonly<Record<string, unknown>>, extra: Readonly<Record<string, unknown>> = {}): CliPromptReply {
  // An empty updatedInput would be replaced by the original input on the CLI side (`PermissionPromptToolResultSchema.ts:110-111`), so the input always rides along.
  return { behavior: 'allow', updatedInput: { ...input, ...extra } }
}

export function denyReply(message: string): CliPromptReply {
  return { behavior: 'deny', message }
}

/** What the room decided → the CLI's permission result. An answered question carries `answers: { question: label }` — multi-select labels joined with `", "`, the CLI's own format (`AskUserQuestionPermissionRequest.tsx:334`). */
export function promptOutcomeReply(request: PromptRequestInfo, outcome: ApprovalOutcome | QuestionOutcome, shown: { readonly questions: readonly Question[] } | undefined = askQuestionsOf(request.input)): CliPromptReply {
  if (typeof outcome === 'string') {
    if (outcome === 'allowed-once') return allowReply(request.input)
    return denyReply(outcome === 'rejected'
      ? 'the human rejected the request'
      : outcome === 'unavailable' ? 'no live turn could decide the request' : 'the turn ended before the request was decided')
  }
  if (outcome.kind === 'denied') return denyReply(outcome.message)
  const asked = shown
  if (asked === undefined) return denyReply('the question input is no longer readable')
  const answers: Record<string, string> = {}
  asked.questions.forEach((question, index) => {
    const picked = (outcome.choices[index] ?? []).filter((label) => question.options.includes(label))
    answers[question.prompt] = picked.join(', ')
  })
  return allowReply(request.input, { answers })
}

/** The one stdin message of a turn (Orca `claude-structured-dispatch.ts:178-192`; `SDKUserMessageSchema`, coreSchemas.ts:1300-1305). */
export function userMessage(text: string, sessionId: string | undefined): Record<string, unknown> {
  return {
    type: 'user', uuid: randomUUID(),
    message: { role: 'user', content: text },
    parent_tool_use_id: null,
    ...(sessionId === undefined ? {} : { session_id: sessionId }),
  }
}

/** Persona appended to the agent's own system prompt: SOUL, memory, the room-member note, the CLI reach. */
export function personaPrompt(parts: { readonly soul: string; readonly memory: string; readonly botName: string; readonly botId: string; readonly cli: string | undefined }): string {
  const sections: string[] = []
  if (parts.soul.trim().length > 0) sections.push(parts.soul.trim())
  if (parts.memory.trim().length > 0) sections.push(`## Persistent memory (MEMORY.md — change it only through the bot-rooms CLI)\n${parts.memory.trim()}`)
  sections.push([
    `You are "${parts.botName}", a member of a bot room in dsh-bot-rooms: several bots and a human share one room, and a turn of yours starts from a room message or a hand-off in it.`,
    'Create and update work items, answer hand-offs, remember things and report worker progress / results through the bundled bot-rooms CLI (verbs: item-update, worker-done, memory-write, progress, handoff-reply, item-ask). '
      + 'The CLI is already authenticated for you: its token is in the environment variable DSH_BOT_ROOMS_TOKEN and the script path in DSH_BOT_ROOMS_CLI. Never print, quote or log the token.',
    'A hand-off names its handoff_id in the turn text: answer it with the handoff-reply verb (accept or decline) rather than only in prose.',
  ].join('\n'))
  if (parts.cli !== undefined) sections.push(parts.cli)
  return sections.join('\n\n')
}

/** Root frames only: a child agent's frames carry a `parent_tool_use_id` (Orca `claude-turn-opening.ts:44-46`). */
export function isRootFrame(frame: Record<string, unknown>): boolean {
  return typeof frame.parent_tool_use_id !== 'string'
}

/** Text blocks of one turn joined: a block that ends in a newline runs on, otherwise a paragraph break. */
export function joinTextBlocks(blocks: readonly string[]): string {
  let text = ''
  for (const block of blocks) {
    if (text.length > 0 && !text.endsWith('\n')) text += '\n\n'
    text += block
  }
  return text
}

/**
 * A root `result` frame → the turn's verdict (Orca `claude-result-outcome.ts:5-25`): an aborted
 * turn cancels, `is_error:true` fails with the CLI's own text (`errors[]`, else `result`), anything
 * else succeeds on the assistant text blocks (falling back to the frame's `result` text).
 */
export function resultVerdict(frame: Record<string, unknown>, textBlocks: readonly string[]): TurnVerdict {
  const terminal = frame.terminal_reason
  if (typeof terminal === 'string' && terminal.startsWith('aborted')) return { kind: 'cancelled', cause: `agent aborted the turn (${terminal})` }
  const subtype = typeof frame.subtype === 'string' ? frame.subtype : 'unknown'
  if (frame.is_error === true) {
    const errors = Array.isArray(frame.errors) ? frame.errors.filter((item: unknown): item is string => typeof item === 'string') : []
    const detail = errors.length > 0 ? errors.join(' | ') : typeof frame.result === 'string' ? frame.result.trim() : ''
    return { kind: 'failure', reason: `${subtype}${detail.length > 0 ? `: ${detail}` : ''}` }
  }
  const text = joinTextBlocks(textBlocks).trim()
  if (text.length > 0) return { kind: 'success', text }
  const fallback = typeof frame.result === 'string' ? frame.result.trim() : ''
  return fallback.length > 0 ? { kind: 'success', text: fallback } : { kind: 'failure', reason: `${subtype}: the agent finished its turn without a text reply` }
}

/** `code 1` / `signal SIGTERM` for a failure reason (Orca `claude-stream-json-exit-error.ts:32-81`). */
export function exitStatus(outcome: SubprocessOutcomeLike | undefined): string {
  if (outcome === undefined) return 'without exiting'
  if (outcome.exitCode !== null) return `code ${String(outcome.exitCode)}`
  return outcome.signal === null ? 'an unknown exit status' : `signal ${outcome.signal}`
}

export function createClaudeStreamJsonBackend(options: ClaudeStreamJsonBackendOptions): ClaudeStreamJsonBackend {
  const limits: ClaudeStreamJsonLimits = { ...CLAUDE_STREAM_JSON_LIMITS, ...options.limits }
  const kinds: readonly ClaudeStreamJsonKind[] = options.kind === undefined ? CLAUDE_STREAM_JSON_KINDS : [options.kind]
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) }))
  const log = options.log ?? (() => undefined)
  const forwardStderr = options.forwardStderr ?? ((chunk: string) => { process.stderr.write(chunk) })
  const bindings = new Map<string, Binding>()
  const outputs = new Map<string, string>()
  const cliSections = new Map<string, string>()

  const cliFor = (botId: string): string | undefined => {
    if (options.cliPath === undefined) return undefined
    let section = cliSections.get(botId)
    if (section === undefined) {
      section = cliSection(botId, options.cliPath)
      cliSections.set(botId, section)
    }
    return section
  }
  const revoke = (token: string | undefined): void => {
    if (token !== undefined) options.revokeToken?.(token)
  }
  /** The minted token never reaches a reason text, a log line or the console, even if the agent prints it. */
  const redactor = (token: string | undefined): ((text: string) => string) => (text) => (token === undefined || token.length === 0 ? text : text.split(token).join('[token]'))
  const reportTeardownFailures = (botId: string, redact: (text: string) => string, failures: readonly Error[]): void => {
    for (const failure of failures) log('backend.teardownFailed', { botId, reason: redact(String(failure)) })
  }
  const reportProgress = (target: Binding, text: string): void => {
    void target.sink.onProgress({ at: now(), text }).catch((error: unknown) => { log('backend.progressSinkFailed', { botId: target.botId, reason: causeOf(error) }) })
  }

  /* ------------------------------------------------------------------ teardown ladder */

  /** stdin EOF (already the case mid-turn) → `terminate()` → a bounded wait for the managed range. */
  async function terminateChild(child: SubprocessHandleLike): Promise<Error[]> {
    const failures: Error[] = []
    child.stdin?.end()
    child.terminate()
    try {
      if (!await child.waitForExit(AbortSignal.timeout(limits.terminateGraceMs))) {
        failures.push(new Error(`the child did not exit within ${String(limits.terminateGraceMs)} ms after terminate()`))
      }
    } catch (error) {
      failures.push(toError(error))
    }
    return failures
  }

  async function teardown(target: Binding): Promise<Error[]> {
    if (target.disposed) return []
    target.disposed = true
    if (target.idleTimer !== undefined) clearTimeout(target.idleTimer)
    target.idleTimer = undefined
    bindings.delete(target.botId)
    const child = target.child
    target.child = undefined
    const failures = child === undefined ? [] : await terminateChild(child)
    log('backend.closed', { botId: target.botId, kind: target.kind, clean: failures.length === 0 })
    return failures
  }

  /* ------------------------------------------------------------------ idle dispose */

  function scheduleIdle(target: Binding, delay = limits.idleDisposeMs): void {
    if (target.disposed) return
    if (target.idleTimer !== undefined) clearTimeout(target.idleTimer)
    const timer = setTimeout(() => {
      target.idleTimer = undefined
      if (target.disposed) return
      if (target.inflight !== undefined || options.hasPending?.(target.botId) === true) {
        scheduleIdle(target, limits.idleRecheckMs)
        return
      }
      log('backend.idleDispose', { botId: target.botId, kind: target.kind })
      void teardown(target).then((failures) => { reportTeardownFailures(target.botId, (text) => text, failures) })
    }, delay)
    timer.unref?.()
    target.idleTimer = timer
  }

  /* ------------------------------------------------------------------ prompt channel (S2) */

  interface PromptChannel {
    readonly dir: string
    readonly configPath: string
  }

  /**
   * The private `--mcp-config` of one child: a fresh 0700 directory under the temp dir, the JSON written 0600, holding the
   * child's own token and the callback. Off (switch, no token, no CLI url) or unwritable → undefined and a log line; the
   * turn still runs, the CLI then fails an `AskUserQuestion` by itself (evidence §2 A) instead of the room seeing it.
   */
  const PROMPT_DIR_PREFIX = 'dsh-bot-rooms-prompt-'
  /** A config file that outlived its child by more than this is a leftover of a killed host (a live prompt waits ≤ `promptWaitMs`, far less). */
  const STALE_PROMPT_DIR_MS = 24 * 60 * 60_000

  /**
   * Leftovers of a host that was killed before its `finally` ran: a `dsh-bot-rooms-prompt-*` directory under the temp dir,
   * owned by this uid and untouched for over a day, holds a token that died with that host — removed. Only our prefix is
   * looked at, and a removal failure is logged, never thrown (the turn does not depend on it).
   */
  async function sweepStalePromptDirs(): Promise<void> {
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
    let entries: string[]
    try {
      entries = await readdir(tmpdir())
    } catch (error) {
      log('backend.promptSweepFailed', { reason: causeOf(error) })
      return
    }
    const cutoff = Date.now() - STALE_PROMPT_DIR_MS
    for (const name of entries) {
      if (!name.startsWith(PROMPT_DIR_PREFIX)) continue
      const dir = join(tmpdir(), name)
      try {
        const info = await stat(dir)
        // Someone else's directory (another uid) is not ours to remove; neither is a fresh one.
        if ((uid !== undefined && info.uid !== uid) || info.mtimeMs > cutoff) continue
        await rm(dir, { recursive: true, force: true })
        log('backend.promptStaleRemoved', { path: dir })
      } catch (error) {
        log('backend.promptSweepFailed', { path: dir, reason: causeOf(error) })
      }
    }
  }
  let swept = false

  async function preparePromptChannel(target: Binding, spawned: ReturnType<typeof spawnEnvOf>): Promise<PromptChannel | undefined> {
    const botId = target.botId
    const skip = (reason: string): undefined => { log('backend.promptChannelOff', { botId, kind: target.kind, reason }); return undefined }
    if (options.promptChannel === false) return skip('disabled')
    if (spawned.token === undefined) return skip('no token')
    const url = spawned.env[CLI_ENV.url]
    if (url === undefined || url.trim().length === 0) return skip('no cli url')
    if (!swept) {
      swept = true
      await sweepStalePromptDirs()
    }
    let dir: string | undefined
    try {
      dir = await mkdtemp(join(tmpdir(), PROMPT_DIR_PREFIX))
      const configPath = join(dir, 'mcp.json')
      const config = promptConfigOf({
        serverPath: options.promptServerPath ?? PROMPT_SERVER_PATH, nodePath: process.execPath, url: url.trim(), token: spawned.token,
        // The server gives up a little after the backend would; the backend's deny is the one that counts.
        timeoutMs: limits.promptWaitMs + 60_000,
      })
      await writeFile(configPath, `${JSON.stringify(config)}\n`, { mode: 0o600 })
      return { dir, configPath }
    } catch (error) {
      // The directory (and a half-written file in it) holds the child's token: it goes with the failure.
      if (dir !== undefined) await removePromptChannel(botId, { dir, configPath: join(dir, 'mcp.json') })
      log('backend.promptConfigFailed', { botId, kind: target.kind, reason: redactor(spawned.token)(causeOf(error)) })
      return undefined
    }
  }

  async function removePromptChannel(botId: string, channel: PromptChannel | undefined): Promise<void> {
    if (channel === undefined) return
    try {
      await rm(channel.dir, { recursive: true, force: true })
    } catch (error) {
      log('backend.promptConfigRemoveFailed', { botId, path: channel.dir, reason: causeOf(error) })
    }
  }

  const PROMPT_ENDED = Symbol('turn ended')
  const PROMPT_TIMED_OUT = Symbol('prompt wait timed out')

  /** Raises one forwarded request on the turn's sink and settles it no later than the turn (`ended`) or `promptWaitMs`. */
  async function raisePrompt(target: Binding, queue: PromptQueue, key: string, request: PromptRequestInfo): Promise<CliPromptReply> {
    const isQuestion = request.toolName === ASK_USER_QUESTION_TOOL
    const asked = isQuestion ? askQuestionsOf(request.input, limits.askCardMaxBytes) : undefined
    const onQuestion = target.sink.onQuestion
    let raised: Promise<ApprovalOutcome | QuestionOutcome>
    // Every text that reaches the room as a card goes through the redactor first: the agent may have printed the token
    // into its own question. The reply keeps the unredacted questions — the CLI matches `answers` keys against its own text;
    // a label that was redacted on the card then matches no option and is dropped (fail closed, like any unknown label).
    const shown = asked === undefined ? undefined : {
      title: queue.redact(asked.title),
      questions: asked.questions.map((question) => ({
        prompt: queue.redact(question.prompt), options: question.options.map(queue.redact),
        ...(question.multi === true ? { multi: true } : {}), ...(question.descriptions === undefined ? {} : { descriptions: question.descriptions.map(queue.redact) }),
        ...(question.header === undefined ? {} : { header: queue.redact(question.header) }),
      })),
    }
    if (isQuestion) {
      if (shown === undefined) return denyReply(`the ${ASK_USER_QUESTION_TOOL} request has no showable questions`)
      if (onQuestion === undefined) return denyReply('this room cannot take questions from the agent')
      raised = onQuestion({ callId: key, toolName: request.toolName, title: shown.title, questions: shown.questions, turnOpId: target.operationId ?? '' })
    } else if (options.isAllowed?.(target.botId, request.toolName) === true) {
      // S6: the human ticked 「总是允许此工具」 for this tool on this bot — a recorded decision, not a default.
      log('backend.promptAllowedByAllowlist', { botId: target.botId, kind: target.kind, toolName: request.toolName })
      return allowReply(request.input)
    } else {
      raised = target.sink.onApproval({
        callId: key, toolName: request.toolName, reason: queue.redact(approvalSummaryOf(request.toolName, request.input, limits.promptSummaryMaxChars)), turnOpId: target.operationId ?? '',
      })
    }
    log('backend.prompt', { botId: target.botId, kind: target.kind, toolName: request.toolName, question: isQuestion })
    // The wait timer is unref'd: a card nobody answers yet must never be what keeps a process alive.
    const outcome = await Promise.race([
      raised,
      queue.ended.then((): typeof PROMPT_ENDED => PROMPT_ENDED),
      new Promise<typeof PROMPT_TIMED_OUT>((resolve) => { setTimeout(() => { resolve(PROMPT_TIMED_OUT) }, limits.promptWaitMs).unref() }),
    ])
    if (outcome === PROMPT_TIMED_OUT) log('backend.promptTimedOut', { botId: target.botId, kind: target.kind, toolName: request.toolName })
    return outcome === PROMPT_ENDED
      ? denyReply('the turn ended before the room decided')
      : outcome === PROMPT_TIMED_OUT ? denyReply('the room did not decide in time') : promptOutcomeReply(request, outcome, asked)
  }

  /* ------------------------------------------------------------------ one turn = one child */

  /** Spawns the child, writes the turn, reads stdout to its end and settles on the `result` frame (or the exit). */
  async function runTurn(target: Binding, operationId: string, prompt: string, resumeId: string | undefined, controller: AbortController): Promise<string> {
    const botId = target.botId
    const kind = target.kind
    if (options.spawn === undefined) throw new BackendOpenError('no-factory', false, 'ctx.subprocess is not available (load a subprocess plugin)')
    const spawned = spawnEnvOf(options.env, CLI_ENV, { botId, dispatchId: undefined }, options.issueToken)
    const redact = redactor(spawned.token)
    const revokeToken = (): void => { revoke(spawned.token) }
    const channel = await preparePromptChannel(target, spawned)
    const argv = buildStreamJsonArgs({
      command: target.agent.command, userArgs: target.agent.args, persona: target.persona, sessionId: resumeId, promptConfig: channel?.configPath,
      onDrop: (flag) => { log('backend.ownedFlagDropped', { botId, kind, flag }) },
      onKeep: (flag, of) => { log('backend.ownedFlagKeptAsValue', { botId, kind, flag, of }) },
    })
    const ended = Promise.withResolvers<void>()
    const queue: PromptQueue = { pending: new Map(), ended: ended.promise, redact, end: () => { ended.resolve() } }
    target.prompts = queue
    target.operationId = operationId
    let child: SubprocessHandleLike
    try {
      child = options.spawn({ argv, cwd: target.cwd, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: limits.terminateGraceMs, env: spawned.env })
    } catch (error) {
      revokeToken()
      await removePromptChannel(botId, channel)
      throw new TurnFailed(`spawning ${target.agent.command} failed: ${redact(causeOf(error))}`)
    }
    // The token belongs to this child only: it goes when the child does, however it goes.
    void child.done.then(revokeToken, revokeToken)
    target.child = child
    target.lastSawInit = false
    let stderrTail = ''
    // The forwarded copy is redacted per line: a token split across two chunks would slip through a per-chunk replace.
    let stderrCarry = ''
    const forwardStderrLine = (text: string): void => {
      const at = text.lastIndexOf('\n')
      if (at === -1) {
        stderrCarry += text
        return
      }
      const complete = `${stderrCarry}${text.slice(0, at + 1)}`
      stderrCarry = text.slice(at + 1)
      forwardStderr(redact(complete))
    }
    const flushStderr = (): void => {
      if (stderrCarry.length === 0) return
      const rest = stderrCarry
      stderrCarry = ''
      forwardStderr(redact(rest))
    }
    let terminating: Promise<Error[]> | undefined
    const aborted = Promise.withResolvers<void>()
    const onAbort = (): void => {
      aborted.resolve()
      terminating ??= terminateChild(child)
      void terminating.then((failures) => { reportTeardownFailures(botId, redact, failures) })
    }
    controller.signal.addEventListener('abort', onAbort, { once: true })
    if (controller.signal.aborted) onAbort()
    try {
      if (child.stdin === undefined || child.stdout === undefined) throw new TurnFailed('subprocess implementation dropped a piped protocol stream')
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString()
        stderrTail = `${stderrTail}${text}`.slice(-limits.stderrTailMaxChars)
        forwardStderrLine(text)
      })
      child.stderr?.on('end', flushStderr)
      child.stderr?.on('close', flushStderr)
      child.stderr?.on('error', (error: Error) => { log('backend.stderrFailed', { botId, reason: causeOf(error) }) })
      child.stdin.on('error', (error: Error) => { log('backend.stdinFailed', { botId, reason: redact(causeOf(error)) }) })
      log('backend.spawn', { botId, kind, resumed: resumeId !== undefined })

      const textBlocks: string[] = []
      const state = { result: undefined as Record<string, unknown> | undefined, badConsecutive: 0, badTotal: 0, failure: undefined as Error | undefined }
      const countBad = (message: string): boolean => {
        state.badTotal += 1
        state.badConsecutive += 1
        log('backend.badFrame', { botId, kind, message: redact(message), consecutive: state.badConsecutive })
        if (state.badConsecutive < limits.maxConsecutiveBadFrames) return true
        state.failure = new TurnFailed(`${String(state.badConsecutive)} consecutive bad stream-json frames: ${redact(message)}`)
        return false
      }
      const reading = readNdjson(child.stdout, {
        maxLineBytes: limits.maxLineBytes,
        maxLines: limits.maxFramesPerTurn,
        onLine: (line) => {
          if (state.result !== undefined) return true
          if (line.oversize) return countBad(`a frame exceeds ${String(limits.maxLineBytes)} bytes`)
          let frame: unknown
          try {
            frame = JSON.parse(line.text)
          } catch (error) {
            return countBad(`unparseable JSON: ${causeOf(error)}`)
          }
          if (!isRecord(frame)) return countBad('a frame is not a JSON object')
          // Only a frame we could read clears the streak (same rule as cli-acp's F6a).
          state.badConsecutive = 0
          if (frame.type === 'system' && frame.subtype === 'init' && isRootFrame(frame)) {
            const sessionId = frame.session_id
            if (typeof sessionId === 'string' && sessionId.length > 0) {
              target.lastSawInit = true
              if (target.sessionId !== sessionId) {
                target.sessionId = sessionId
                options.onSession?.(botId, sessionId)
              }
            }
          } else if (frame.type === 'assistant' && isRootFrame(frame)) {
            const content = isRecord(frame.message) && Array.isArray(frame.message.content) ? frame.message.content : []
            for (const block of content) {
              if (!isRecord(block)) continue
              if (block.type === 'text' && typeof block.text === 'string') textBlocks.push(block.text)
              else if (block.type === 'tool_use') reportProgress(target, `tool: ${typeof block.name === 'string' ? block.name : 'other'}`)
            }
          } else if (frame.type === 'result' && isRootFrame(frame)) {
            state.result = frame
            log('backend.result', { botId, kind, subtype: typeof frame.subtype === 'string' ? frame.subtype : 'unknown', isError: frame.is_error === true, ...(typeof frame.num_turns === 'number' ? { numTurns: frame.num_turns } : {}) })
          } else if (frame.type === 'control_request') {
            // Only `--permission-prompt-tool stdio` produces these (S2 uses the MCP channel instead); stdin is at EOF, so the CLI treats the request as closed.
            log('backend.controlRequest', { botId, kind, subtype: isRecord(frame.request) && typeof frame.request.subtype === 'string' ? frame.request.subtype : 'unknown' })
            reportProgress(target, 'permission request received (not answered by the room)')
          }
          return true
        },
      }).then((read) => {
        if (read.truncated && state.failure === undefined) state.failure = new TurnFailed(`stream-json frame budget exceeded (${String(limits.maxFramesPerTurn)} frames)`)
      }).catch((error: unknown) => {
        // A stdout destroyed by a cancel is expected; anything else is the turn's failure.
        if (!controller.signal.aborted && state.failure === undefined) state.failure = toError(error)
      })
      // The one message of this child, then EOF: the agent runs the turn and exits (print.ts:4346-4362).
      child.stdin.write(`${JSON.stringify(userMessage(prompt, resumeId))}\n`)
      child.stdin.end()

      const end = await Promise.race([
        reading.then(async (): Promise<{ readonly kind: 'read'; readonly exit: SubprocessOutcomeLike | undefined }> => {
          if (state.failure !== undefined) {
            reportTeardownFailures(botId, redact, await (terminating ?? terminateChild(child)))
            return { kind: 'read', exit: undefined }
          }
          return { kind: 'read', exit: await Promise.race([child.done, sleep(limits.exitGraceMs).then(() => undefined)]) }
        }),
        aborted.promise.then(() => ({ kind: 'aborted' as const, exit: undefined })),
      ]).catch((error: unknown) => {
        throw new TurnFailed(`spawning ${target.agent.command} failed: ${redact(causeOf(error))}`)
      })
      if (end.kind === 'aborted' || controller.signal.aborted) {
        reportTeardownFailures(botId, redact, await (terminating ?? []))
        throw new TurnCancelled(causeOf(controller.signal.reason))
      }
      if (state.failure !== undefined) throw state.failure
      let exit = end.exit
      if (exit === undefined) {
        // The frames are in but the child lingers on: the result stands, the child does not.
        log('backend.exitForced', { botId, kind })
        reportTeardownFailures(botId, redact, await terminateChild(child))
      } else if (state.result === undefined || exit.exitCode !== 0) {
        log(state.result === undefined ? 'backend.exitWithoutResult' : 'backend.exitNonZero', { botId, kind, exitCode: exit.exitCode, signal: exit.signal })
      }
      if (state.result !== undefined) {
        const verdict = resultVerdict(state.result, textBlocks)
        if (verdict.kind === 'failure') throw new TurnFailed(redact(verdict.reason))
        if (verdict.kind === 'cancelled') throw new TurnCancelled(redact(verdict.cause))
        // The reply becomes a room post: the token is replaced even here (it would otherwise sit in a persisted post).
        return redact(verdict.text)
      }
      const tail = redact(stderrTail).trim()
      throw new TurnFailed(`claude stream-json exited ${exitStatus(exit)} without a result frame${tail.length > 0 ? `: ${tail}` : ''}`)
    } finally {
      // A child torn down mid-line leaves the rest of its last stderr line here; it is still the console's to see (redacted).
      flushStderr()
      controller.signal.removeEventListener('abort', onAbort)
      target.child = undefined
      // S2: the turn is over either way — every pending prompt request settles with a deny, and the config file (with the child's token) goes.
      queue.end()
      if (target.prompts === queue) target.prompts = undefined
      await removePromptChannel(botId, channel)
    }
  }

  let unloaded = false

  /**
   * The binding a cached session delivers through. turns keeps one `BackendSession` per bot for the
   * plugin's lifetime, so after an idle dispose the next turn rebuilds the binding from the stored
   * session (`knownSession`) instead of failing on the disposed one.
   */
  function liveBinding(previous: Binding): Binding {
    if (!previous.disposed) return previous
    const target: Binding = {
      ...previous, sessionId: options.knownSession?.(previous.botId), persona: '', lastSawInit: false,
      inflight: undefined, settled: undefined, child: undefined, idleTimer: undefined, disposed: false,
      operationId: undefined, prompts: undefined,
    }
    bindings.set(target.botId, target)
    scheduleIdle(target)
    return target
  }

  function sessionOf(snapshot: Binding): BackendSession {
    return {
      async deliver(turn: TurnInput, signal: AbortSignal): Promise<TurnOutput> {
        if (unloaded) throw new TurnFailed(`the ${snapshot.kind} backend is disposed`)
        const target = liveBinding(snapshot)
        if (target.inflight !== undefined) throw new TurnFailed(`another turn of bot ${target.botId} is already running on the ${target.kind} backend`)
        const controller = new AbortController()
        target.inflight = controller
        const settled = Promise.withResolvers<void>()
        target.settled = settled.promise
        const onLinked = (): void => { controller.abort(signal.reason) }
        signal.addEventListener('abort', onLinked, { once: true })
        try {
          const soul = await options.readSoul(target.botId)
          const memory = options.readMemory === undefined ? '' : await options.readMemory(target.botId)
          if (signal.aborted) throw new TurnCancelled(causeOf(signal.reason))
          target.persona = personaPrompt({ soul, memory, botName: target.botName, botId: target.botId, cli: cliFor(target.botId) })
          const resumeId = target.sessionId ?? options.knownSession?.(target.botId)
          target.sessionId = resumeId
          let text: string
          try {
            text = await runTurn(target, turn.operationId, turn.body, resumeId, controller)
          } catch (error) {
            // Like cli-acp's load/resume → session/new fallback (S7-2): the stored transcript is gone, so the turn runs once more on a fresh session.
            const missedResume = error instanceof TurnFailed && resumeId !== undefined && !target.lastSawInit && error.reason.includes(RESUME_NOT_FOUND)
            if (!missedResume || signal.aborted) throw error
            log('backend.resumeFallback', { botId: target.botId, kind: target.kind })
            target.sessionId = undefined
            text = await runTurn(target, turn.operationId, turn.body, undefined, controller)
          }
          // Bounded: the newest `globalPendingTurnsMax` replies are what F18 can still be asked about.
          if (outputs.size >= LIMITS.globalPendingTurnsMax) outputs.delete(outputs.keys().next().value as string)
          outputs.set(turn.operationId, text)
          return { text }
        } finally {
          signal.removeEventListener('abort', onLinked)
          target.inflight = undefined
          settled.resolve()
          scheduleIdle(target)
        }
      },
      async cancel(cause) {
        const inflight = bindings.get(snapshot.botId)?.inflight
        if (inflight === undefined) return
        inflight.abort(cause)
        await Promise.race([bindings.get(snapshot.botId)?.settled ?? Promise.resolve(), sleep(limits.terminateGraceMs + 50)])
      },
    }
  }

  /* ------------------------------------------------------------------ Facade */

  return {
    async open(input, sink): Promise<BackendSession> {
      const bot = input.bot
      const botId = bot.id
      const agent: ExternalAgentRef | { readonly kind: 'dsh-agent' } = bot.agent
      if (!('command' in agent) || !kinds.includes(agent.kind as ClaudeStreamJsonKind)) {
        throw new BackendOpenError('config', false, `bot ${botId} is not a ${kinds.join(' / ')} bot`)
      }
      if (options.spawn === undefined) throw new BackendOpenError('no-factory', false, 'ctx.subprocess is not available (load a subprocess plugin)')
      if (agent.command.trim().length === 0) throw new BackendOpenError('config', false, `bot ${botId} has an empty ${agent.kind} command`)
      const existing = bindings.get(botId)
      if (existing !== undefined) {
        // The bot's command / args / cwd may have been edited since the first open.
        existing.sink = sink
        existing.agent = { command: agent.command, args: agent.args }
        existing.botName = bot.name
        if (input.cwd !== undefined) existing.cwd = input.cwd
        return sessionOf(existing)
      }
      const cwd = input.cwd ?? options.fallbackCwd?.(bot)
      if (cwd === undefined) throw new BackendOpenError('config', false, `bot ${botId} has no working directory and no fallback cwd is configured`)
      try {
        await mkdir(cwd, { recursive: true })
      } catch (error) {
        throw new BackendOpenError('config', false, `working directory ${cwd}: ${causeOf(error)}`)
      }
      const target: Binding = {
        botId, kind: agent.kind as ClaudeStreamJsonKind, agent: { command: agent.command, args: agent.args }, botName: bot.name, cwd,
        sessionId: options.knownSession?.(botId), persona: '', lastSawInit: false,
        sink, inflight: undefined, settled: undefined, child: undefined, idleTimer: undefined, disposed: false,
        operationId: undefined, prompts: undefined,
      }
      bindings.set(botId, target)
      scheduleIdle(target)
      log('backend.open', { botId, kind: target.kind })
      return sessionOf(target)
    },

    async openWorker(_input: BotBackendInput, _worker: WorkerInput): Promise<WorkerSession> {
      // v1: a worker needs its own session and a 2 h run; the per-turn process model here does not carry it yet.
      throw new BackendOpenError('config', false, 'claude stream-json workers are not supported yet')
    },

    async probeReply(_bot, operationId): Promise<ProbeReply> {
      // In-process outputs only: the transcript on disk is the agent's own format → `unreadable` (F18 asks the human).
      const text = outputs.get(operationId)
      return text === undefined ? { kind: 'unreadable' } : { kind: 'text', text }
    },

    async prompt(botId, request) {
      const target = bindings.get(botId)
      const queue = target?.prompts
      // No running turn (or one that already ended): nothing can show a card for it — denied, never a default allow.
      if (target === undefined || queue === undefined) return denyReply(`no ${target?.kind ?? 'claude-code / ccb-dev'} turn of this bot is running`)
      const key = request.toolUseId !== undefined && request.toolUseId.trim().length > 0 ? request.toolUseId : newId('prompt')
      // One card per tool call: a repeated tool_use_id waits on (or gets) the first reply.
      const standing = queue.pending.get(key)
      if (standing !== undefined) return standing
      if (queue.pending.size >= limits.maxPromptsPerTurn) return denyReply(`more than ${String(limits.maxPromptsPerTurn)} permission requests in one turn`)
      // A sink that throws still answers the child with a deny (never an unhandled rejection, never a hang).
      const reply = raisePrompt(target, queue, key, request).catch((error: unknown): CliPromptReply => {
        log('backend.promptFailed', { botId, kind: target.kind, toolName: request.toolName, reason: queue.redact(causeOf(error)) })
        return denyReply('the room could not show the request')
      })
      queue.pending.set(key, reply)
      return reply
    },

    async dispose(): Promise<void> {
      unloaded = true
      const failures: Error[] = []
      for (const target of [...bindings.values()]) {
        target.inflight?.abort('plugin disposed')
        if (target.settled !== undefined) await Promise.race([target.settled, sleep(limits.terminateGraceMs + 50)])
        failures.push(...await teardown(target))
      }
      if (failures.length === 1) throw failures[0] as Error
      if (failures.length > 1) throw new AggregateError(failures, 'claude-stream-json teardown failed')
    },
  }
}
