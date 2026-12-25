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
 * No tool flag is ever added: the agent keeps its own tools and MCP servers. Permission flags come only from the
 * structured setting (B, `DECISIONS.md`): the host hands in the three-level result (`effectivePermission`, room →
 * bot → nothing) and `settings` becomes `--permission-mode <mode>` / `--allowedTools <rules, comma-joined>` (evidence
 * §7); `none` sends nothing and the agent runs on its own local configuration — the default. The same flags written
 * by hand in the user args are dropped like every transport-owned flag. The prompt channel (S2,
 * `docs/ref/evidence/ccb-dev-prompt-channel.md`) is `--mcp-config <private json> --permission-prompt-tool
 * mcp__bot_rooms_prompt__bot_rooms_prompt`: in print mode `AskUserQuestion` has nowhere to go unless the CLI is given
 * an MCP tool to ask through; every child gets one instance of the bundled `prompt-server.mjs`, which forwards each
 * request to the host's `prompt` CLI verb with the child's own token. On a turn, `AskUserQuestion` becomes a question
 * card (`sink.onQuestion`), anything else an approval card (`sink.onApproval`); nothing is ever allowed without the
 * human (or the bot's allowlist, a recorded human decision). A `control_request` on stdout stays unanswered (stdin
 * is at EOF); without the channel the agent's own policy decides (`result.permission_denials`).
 *
 * Workers (I · workers): one worker = one such print-mode child that runs a single long turn in the worktree —
 * `openWorker` starts `<command> [user args] <transport flags> <prompt channel> <permission flags>
 * --append-system-prompt <worker prompt>`, the task is the one stdin message, `tool_use` / sub-agent frames become
 * progress and the `result` frame ends the run. Design 010 R2 / R3: the init frame's session id is reported through
 * `WorkerInput.onSession`, and a follow-up round may spawn its child with `--resume <previous round's id>` — the open waits
 * for the first verdict (init / "No conversation found", bounded) and re-spawns fresh on `freshBrief` when the resume did
 * not take. The child's CLI token is minted for
 * `{botId, dispatchId}`, so `bot-rooms worker-done` accepts only this worker — and a prompt request arriving with that
 * token is a worker's (B): a question is denied outright (a worker cannot ask), any other tool is an approval card on
 * the dispatch (`sink.onApproval` with `dispatchId`, `host/dispatch` resolves it) unless the allowlist already allows
 * it; run end, cancel, timeout and unload deny every pending one. `host/dispatch` owns the F12 budget and the
 * settlement; this adapter only starts the run, reports progress and tells the sink how the run ended (`ports.ts`
 * `WorkerInput.sink`) — an abort (budget, cancel, dispose) ends the child and reports nothing.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLI_ENV, PROMPT_ENV, type CliPromptReply } from '../../../shared/protocol/cli.ts'
import { CLI_PREFIX } from '../../../shared/protocol/constants.ts'
import { LIMITS } from '../../../shared/protocol/limits.ts'
import { CLAUDE_STREAM_JSON_KINDS, CLAUDE_STREAM_JSON_REFUSED_FLAGS, PERMISSION_SETTINGS_KINDS, type ApprovalOutcome, type ClaudeStreamJsonKind } from '../../../shared/protocol/enums.ts'
import { askText } from '../../../shared/domain/items.ts'
import type { EffectivePermission } from '../../../shared/domain/permissions.ts'
import type { Bot, ExternalAgentRef, Question } from '../../../shared/domain/types.ts'
import { newId } from '../../ids.ts'
import {
  BackendOpenError, TurnCancelled, TurnFailed,
  type BackendSession, type BackendSink, type BackendStatus, type BotBackend, type BotBackendInput, type DisposableBackend, type ProbeReply, type ProgressStep, type QuestionOutcome, type SessionRecorder, type TurnActivityEvent, type TurnInput, type TurnOutput, type WorkerInput, type WorkerSession,
} from '../../ports.ts'
import { cliSection, workerCliSection } from '../cli-prompt.ts'
import { readNdjson } from '../ndjson.ts'
import { causeOf, isPromiseLike, isRecord, redactor, spawnEnvOf, stripInvisible, toError, type EnvSource, type Log, type SpawnIdentity, type SpawnLike, type SubprocessHandleLike, type SubprocessOutcomeLike } from '../process.ts'
import { sessionKey } from '../session-key.ts'
import { progressLine, toolDetailOf } from '../tool-detail.ts'
import { createForkSessions } from './fork.ts'

/** Transport-owned flags in the order they are appended after the user's args (print.ts:800-802: stream-json output needs --verbose). */
export const STREAM_JSON_TRANSPORT_FLAGS = ['--print', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json'] as const

/** Boolean user flags the transport owns; a user arg repeating one is dropped. `--fork-session` is here (design 011): only a fork's child gets it, from `buildStreamJsonArgs`, never a person's args. */
const OWNED_BOOLEAN_FLAGS: ReadonlySet<string> = new Set(['--print', '-p', '--verbose', '--fork-session'])
/** Value-taking user flags the transport owns (the value that follows is dropped with them). */
const OWNED_VALUE_FLAGS: ReadonlySet<string> = new Set(['--output-format', '--input-format', '--resume', '-r', '--session-id', '--append-system-prompt'])
/** S2: the two flags the prompt channel owns while it is on (a user-supplied `--mcp-config` would be replaced, so it is dropped and logged). */
const PROMPT_OWNED_FLAGS: ReadonlySet<string> = new Set(['--mcp-config', '--permission-prompt-tool'])
/**
 * B: the permission flags the backend owns on every child, turn or worker. They are spelled only from the structured
 * setting (`permissionFlagsOf`), never from the user args — a hand-written `--permission-mode bypassPermissions` would
 * be a second, invisible door next to the one the editor shows — so a user arg naming one is dropped and logged
 * whatever the setting is (the save-time refusal in `host/bots` is the first fence; this is the second).
 */
export const PERMISSION_OWNED_FLAGS: ReadonlySet<string> = new Set(['--permission-mode', '--allowedTools', '--allowed-tools'])
/**
 * The rest of what `host/bots` refuses at save time, for the same second fence: a record edited by hand must not be a
 * third door. The two skip flags are booleans; `--settings` would load a settings file that can grant the same.
 */
const REFUSED_BOOLEAN_FLAGS: ReadonlySet<string> = new Set(CLAUDE_STREAM_JSON_REFUSED_FLAGS.filter((flag) => !PERMISSION_OWNED_FLAGS.has(flag) && flag !== '--settings'))
const REFUSED_VALUE_FLAGS: ReadonlySet<string> = new Set(['--settings'])
/**
 * The CLI's single-value user flags (`src/main.tsx` option chain: `--model <model>`, `--effort <level>` …). Their value is
 * whatever token follows, so `--model --print` means "model named --print" to the CLI: such a value is kept, not dropped
 * as a transport flag (dropping it would leave a dangling `--model` and an unclear error).
 */
const USER_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-d', '--debug', '--debug-file', '--json-schema', '--thinking', '--max-thinking-tokens', '--max-turns', '--max-budget-usd', '--task-budget',
  '--system-prompt', '--system-prompt-file', '--append-system-prompt-file', '--model', '--effort', '--agent',
  '--fallback-model', '--workload', '--settings', '-n', '--name', '--agents', '--setting-sources', '--plugin-dir',
])

/**
 * The effective permission setting → argv (evidence §7: `--permission-mode <mode>`; `--allowedTools` takes one argv
 * element, the rules comma-joined; `bypassPermissions` needs no `--allow-dangerously-skip-permissions`, and that flag
 * and `--dangerously-skip-permissions` are never sent). `none` sends nothing at all — the default state is byte-identical
 * to a child started before the setting existed.
 */
export function permissionFlagsOf(permission: EffectivePermission | undefined): string[] {
  if (permission === undefined || permission.kind !== 'settings') return []
  const mode = permission.mode === undefined ? [] : ['--permission-mode', permission.mode]
  const allow = permission.allow === undefined || permission.allow.length === 0 ? [] : ['--allowedTools', permission.allow.join(',')]
  return [...mode, ...allow]
}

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
  /**
   * A worker's run budget (F12). `host/dispatch` owns the budget and the settlement (failed + terminated); this
   * adapter's own timer only makes sure the child is ended at the same point and never reports for it.
   */
  readonly workerRunMaxMs: number
  /** A worker's frames per run past which the run fails and the child is terminated (a long run emits far more than a turn). */
  readonly maxFramesPerWorker: number
  /** Progress lines of a worker are merged into one card step at most this often (the card's own patch coalesce is the second stage). */
  readonly workerProgressMinIntervalMs: number
  /** Code units of one merged progress step; the rest is cut with an ellipsis. */
  readonly workerProgressMaxChars: number
  /** Progress steps one worker may write in total: a card is one post, so its steps cannot grow with a 2 h run. */
  readonly maxProgressPerWorker: number
  /**
   * UTF-8 bytes all progress steps of one worker may cost its card together (each step as the card's JSON), on top of
   * `maxProgressPerWorker`: 200 × 600 code units of CJK would be well past `postBytesMax`, and `patchCard` does not
   * enforce it. `progressByteBudget(task)` derives the per-worker figure from the card's task text.
   */
  readonly maxProgressBytesPerWorker: number
  /** Bytes `progressByteBudget` keeps free for the card's own fields and the post's metadata. */
  readonly progressCardReserveBytes: number
  /**
   * Design 010 R2 (L34): how long a resumed worker's first verdict (`system/init` or the CLI's "no conversation found" result)
   * may take before the resume counts as failed and the worker is re-spawned fresh — the same bound the host waits for the
   * previous round's exit, so the follow-up's own `--timeout-ms` hint covers both.
   */
  readonly workerRetireWaitMs: number
  /**
   * Design 011: how long a fork's `open` stays quiet before accepting a child that has not exited (a real ccb-dev 2.7.1 fork child
   * prints no `system/init` until the first stdin message; a refused one exits 1 within ~2 s). Must exceed the refusal exit; the
   * turn's 008 timers only start at `markDelivered`, so a stuck child needs this bound.
   */
  readonly forkHandshakeMs: number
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
  workerRunMaxMs: LIMITS.workerRunMaxMs,
  maxFramesPerWorker: 500_000,
  workerProgressMinIntervalMs: LIMITS.progressCoalesceMs,
  workerProgressMaxChars: 600,
  maxProgressPerWorker: 200,
  maxProgressBytesPerWorker: 40 * 1024,
  progressCardReserveBytes: 8 * 1024,
  workerRetireWaitMs: LIMITS.workerRetireWaitMs,
  /** Design 011: how long a fork's `open` stays quiet before accepting a live child (the refusal exit is ~2 s). */
  forkHandshakeMs: 5_000,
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
  readonly knownSession?: ((botId: string, roomId: string | undefined) => string | undefined) | undefined
  readonly onSession?: SessionRecorder | undefined
  /** Whether the bot has queued or running turns; an idle dispose is postponed while true. */
  readonly hasPending?: ((botId: string, roomId: string | undefined) => boolean) | undefined
  /** cwd for a bot without working dirs (never the home directory, R6); absent and no cwd → `BackendOpenError('config')`. */
  readonly fallbackCwd?: ((bot: Bot) => string) | undefined
  /** Mints the CLI token of one child, bound to the bot session (`host/cli` `CliIdentityRegistry`); revoked when the child exits. */
  readonly issueToken?: ((identity: SpawnIdentity) => string) | undefined
  readonly revokeToken?: ((token: string) => void) | undefined
  /**
   * S6: the room's allowlist (`host/approval` `isAllowed` — a tool the human ticked 「总是允许此工具」 for on this bot). An
   * approval request naming such a tool is allowed without a card, like cli-acp and dsh-agent do; it is a recorded human
   * decision, never a default. Absent → every request is a card.
   */
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
  /**
   * B: the three-level permission setting of a child (`shared/domain/permissions.ts` `effectivePermission` over the bot
   * and the room's setting for it), read at every spawn — a turn passes its trigger's room, a worker the dispatch's
   * room. Only `PERMISSION_SETTINGS_KINDS` are sent it (this adapter serves exactly those). Absent → `none`: no
   * permission flag, the agent runs on its own local configuration (the default).
   */
  readonly effectivePermission?: ((botId: string, roomId: string | undefined) => EffectivePermission | undefined) | undefined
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

/**
 * S2: one forwarded permission-prompt request (`host/cli` `prompt` verb). `toolUseId` dedups inside the turn.
 * B: `dispatchId` set → the token was a worker's (bound to that dispatch) and the request is routed to the worker's child.
 */
export interface PromptRequestInfo {
  readonly toolName: string
  readonly input: Readonly<Record<string, unknown>>
  readonly toolUseId: string | undefined
  readonly dispatchId?: string | undefined
  /** The room the asking child is a turn session of (design 003 N2; from the token). Absent for a worker's child or a token minted before rooms were bound. */
  readonly roomId?: string | undefined
  /** Design 011 N6: the fork turn the asking child was opened for (from the token) — the request is raised on that fork's sink and queue, never the trunk's. */
  readonly turnOpId?: string | undefined
}

export interface ClaudeStreamJsonBackend extends BotBackend, DisposableBackend {
  /** Plugin unload: every in-flight child is terminated; failures aggregate. */
  dispose(): Promise<void>
  /** Design 002 S4 (`bot.remove`): the bot's binding (its in-flight child) and its workers are ended, tokens revoked; never throws. */
  disposeBot(botId: string): Promise<void>
  /**
   * S2: the `prompt` verb of `botId`'s child. No running turn → denied at once. A repeated `toolUseId` within the turn
   * returns the first reply (one card per call). Every reply is settled by the turn's end, cancel, exit or unload.
   * B: a request carrying `dispatchId` is the worker's: a question is denied, a permission request becomes an approval card
   * on the dispatch (or is allowed by the allowlist); run end, cancel, timeout and unload deny every pending one.
   */
  prompt(botId: string, request: PromptRequestInfo): Promise<CliPromptReply>
}

/** The agent ref as this adapter reads it: an external kind with a command and args. */
export type StreamJsonAgentRef = Readonly<Pick<ExternalAgentRef, 'command' | 'args'>>

export type TurnVerdict =
  | { readonly kind: 'success'; readonly text: string }
  | { readonly kind: 'failure'; readonly reason: string }
  | { readonly kind: 'cancelled'; readonly cause: string }

/** Exported for `./fork.ts` (design 011): a fork is a second binding of the trunk's identity with its own sink, child and prompts. */
export interface Binding {
  readonly botId: string
  /** The room this session is the bot's session of (design 003 N2). */
  readonly roomId: string | undefined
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

/**
 * One print-mode child from its spawn to its exit (`startChild`). The trunk writes its message at once (`runTurn`); a fork (design 011,
 * `./fork.ts`) keeps the child waiting until `deliver`, its `open` having run the fork handshake — an init frame, the child's exit, or
 * the quiet window `forkHandshakeMs` (a real ccb-dev fork child prints no init until the message) — which is why the fork action lives
 * in `open` and not in `deliver`.
 */
export interface ChildRun {
  /** The session id of the first root `system/init` frame; undefined once the child ended (or was aborted) without one. */
  readonly init: Promise<string | undefined>
  /** The turn's redacted reply; rejects with TurnFailed / TurnCancelled, and settles only after the child is gone and its channel removed. */
  readonly done: Promise<string>
  /** The one stdin message, then EOF. */
  send(prompt: string, sessionId: string | undefined): void
  /** The child's stderr so far (redacted) — the reason of a refusal before any message was sent. */
  stderrTail(): string
}

/** S2: the per-turn prompt queue (bounded by `maxPromptsPerTurn`); `end()` settles every pending request with a deny. */
interface PromptQueue {
  readonly pending: Map<string, Promise<CliPromptReply>>
  readonly ended: Promise<void>
  readonly redact: (text: string) => string
  end(): void
}

/**
 * The user's args minus the transport-owned flags (they would break the only channel we read), the permission flags
 * (B: spelled only from the structured setting), the other flags `host/bots` refuses at save time (dropped here too,
 * whatever a hand-edited record says) and anything from `--` on (a positional prompt would race the stdin message). A
 * token that is the value of a single-value user flag is kept even when it spells an owned flag (`onKeep`).
 */
export function userArgsOf(
  args: readonly string[],
  onDrop?: (flag: string) => void,
  extraOwned: ReadonlySet<string> = new Set(),
  onKeep?: ((flag: string, of: string) => void) | undefined,
): string[] {
  const ownedValue = (flag: string): boolean =>
    OWNED_VALUE_FLAGS.has(flag) || PERMISSION_OWNED_FLAGS.has(flag) || REFUSED_VALUE_FLAGS.has(flag) || extraOwned.has(flag)
  const ownedBoolean = (flag: string): boolean => OWNED_BOOLEAN_FLAGS.has(flag) || REFUSED_BOOLEAN_FLAGS.has(flag)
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
      if (ownedBoolean(spelled) || ownedValue(spelled)) onKeep?.(spelled, owner)
      kept.push(arg)
      continue
    }
    const name = arg.includes('=') ? (arg.slice(0, arg.indexOf('=')) as string) : arg
    if (ownedBoolean(name)) {
      onDrop?.(name)
      continue
    }
    if (ownedValue(name)) {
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
  /**
   * A worker run: a user's own `--mcp-config` / `--permission-prompt-tool` is dropped all the same (the channel of a
   * worker is the host's, never the user's — they would hand the worker its own MCP tools).
   */
  readonly worker?: boolean | undefined
  /** B: the effective permission setting of this child (turn: the turn's room; worker: the dispatch's room); absent / `none` → no flag. */
  readonly permission?: EffectivePermission | undefined
  /**
   * Design 011 F7: a fork's child — `--resume <trunk id> --fork-session`, the CLI copies the transcript so far into a new session
   * (verified on ccb-dev 2.7.1) instead of resuming the trunk's. Needs `sessionId`.
   */
  readonly fork?: boolean | undefined
  readonly onDrop?: ((flag: string) => void) | undefined
  readonly onKeep?: ((flag: string, of: string) => void) | undefined
}): string[] {
  const prompt = parts.promptConfig === undefined ? [] : ['--mcp-config', parts.promptConfig, '--permission-prompt-tool', PERMISSION_PROMPT_TOOL]
  return [
    parts.command,
    ...userArgsOf(parts.userArgs, parts.onDrop, parts.promptConfig === undefined && parts.worker !== true ? new Set() : PROMPT_OWNED_FLAGS, parts.onKeep),
    ...STREAM_JSON_TRANSPORT_FLAGS,
    ...prompt,
    ...permissionFlagsOf(parts.permission),
    '--append-system-prompt', parts.persona,
    ...(parts.sessionId === undefined ? [] : ['--resume', parts.sessionId]),
    ...(parts.fork === true ? ['--fork-session'] : []),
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
  if (frame.is_error === true) return { kind: 'failure', reason: resultErrorReason(frame) }
  const text = joinTextBlocks(textBlocks).trim()
  if (text.length > 0) return { kind: 'success', text }
  const fallback = typeof frame.result === 'string' ? frame.result.trim() : ''
  return fallback.length > 0 ? { kind: 'success', text: fallback } : { kind: 'failure', reason: `${typeof frame.subtype === 'string' ? frame.subtype : 'unknown'}: the agent finished its turn without a text reply` }
}

/** The CLI's own text of an error `result`: `errors[]`, else the frame's `result` (`Orca claude-result-outcome.ts:5-25`). */
function resultErrorReason(frame: Record<string, unknown>): string {
  const subtype = typeof frame.subtype === 'string' ? frame.subtype : 'unknown'
  const errors = Array.isArray(frame.errors) ? frame.errors.filter((item: unknown): item is string => typeof item === 'string') : []
  const detail = errors.length > 0 ? errors.join(' | ') : typeof frame.result === 'string' ? frame.result.trim() : ''
  return `${subtype}${detail.length > 0 ? `: ${detail}` : ''}`
}

export type WorkerVerdict = { readonly kind: 'idle' } | { readonly kind: 'error'; readonly reason: string }

/**
 * How a worker's run ended, for `sink.onStatus` (`ports.ts` `WorkerInput.sink`): a clean `result` is
 * `idle` — the run ended, and whether a `worker_done` landed is `host/dispatch`'s to know (a status
 * after a report is a no-op there). An aborted / error result, or a non-zero exit after one, is an
 * error with the CLI's own text.
 */
export function workerVerdict(frame: Record<string, unknown>, exit: SubprocessOutcomeLike | undefined): WorkerVerdict {
  const terminal = frame.terminal_reason
  if (typeof terminal === 'string' && terminal.startsWith('aborted')) return { kind: 'error', reason: `agent aborted the run (${terminal})` }
  if (frame.is_error === true) return { kind: 'error', reason: resultErrorReason(frame) }
  if (exit !== undefined && exit.exitCode !== 0) return { kind: 'error', reason: `claude stream-json exited ${exitStatus(exit)} after its result frame` }
  return { kind: 'idle' }
}

/**
 * The appended system prompt of a worker. The bot's name is the whole persona (no SOUL, no memory:
 * a worker is not the bot), the worker rules come next — a worker cannot ask a question (denied), a
 * permission request reaches the human as an approval card on its dispatch — then the CLI verbs with
 * the dispatch id the child's token is bound to. The task is the stdin message, so it is not repeated here.
 */
export function workerPrompt(parts: { readonly botName: string; readonly worktreePath: string; readonly cliPath: string | undefined; readonly dispatchId: string }): string {
  return [
    `You are "${parts.botName}", a member of a bot room in dsh-bot-rooms, dispatched here as a worker. Work only inside the current working directory (a git worktree prepared for this task: ${parts.worktreePath}).`,
    'You are a worker: you cannot ask the human any question — do not use AskUserQuestion (it is denied); when a step needs a decision, say so in your report and continue another way. A permission request for a tool reaches the human as an approval card on your dispatch and waits for it: allowed means go on, rejected means continue another way and report it. Do not dispatch other workers.',
    parts.cliPath === undefined
      ? 'When finished (or failed) report exactly once in your final reply, as the last thing you do: the outcome (succeeded or failed) and in three sentences what you did, what you found, what remains.'
      : workerCliSection(parts.cliPath, parts.dispatchId),
  ].join('\n\n')
}

/** Text of a `tool_result` content (a string, or the CLI's content blocks). */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(isRecord).filter((block) => block.type === 'text' && typeof block.text === 'string').map((block) => block.text as string).join(' ')
}

/**
 * The progress lines one root or sub-agent frame contributes to a worker's card: `tool_use` (with
 * the recognisable input field), the agent's own narration, a failed `tool_result`, a permission
 * request nobody answers. Root text is the agent's narration; a sub-agent's frames (they carry a
 * `parent_tool_use_id`) are marked as such so the card never reads like the worker itself.
 */
export function workerProgressLines(frame: Record<string, unknown>, maxChars: number = CLAUDE_STREAM_JSON_LIMITS.workerProgressMaxChars): string[] {
  const lines: string[] = []
  const content = isRecord(frame.message) && Array.isArray(frame.message.content) ? frame.message.content : []
  const root = isRootFrame(frame)
  if (frame.type === 'assistant') {
    for (const block of content) {
      if (!isRecord(block)) continue
      if (block.type === 'tool_use') {
        const name = typeof block.name === 'string' && block.name.length > 0 ? block.name : 'other'
        // The worker card redacts after this cut (the coalescer, an existing issue design 008 F5 does not copy), so the identity.
        const detail = toolDetailOf(block.input, 160, (text) => text)
        lines.push(`${root ? 'tool' : 'sub-agent tool'}: ${name}${detail.length > 0 ? ` · ${detail}` : ''}`)
      } else if (block.type === 'text' && typeof block.text === 'string') {
        const text = progressLine(block.text, maxChars)
        if (text.length > 0) lines.push(root ? text : `sub-agent: ${text}`)
      }
    }
  } else if (frame.type === 'user') {
    for (const block of content) {
      if (!isRecord(block) || block.type !== 'tool_result' || block.is_error !== true) continue
      const text = progressLine(toolResultText(block.content), maxChars)
      if (text.length > 0) lines.push(`${root ? 'tool error' : 'sub-agent tool error'}: ${text}`)
    }
  } else if (frame.type === 'control_request') {
    lines.push('permission request received (not answered by the room)')
  }
  return lines
}

/**
 * One line naming every tool the CLI's own policy refused during the run (`result.permission_denials`), with its
 * count: these never reached the room (the mode or a deny rule settled them before the prompt tool was asked).
 */
export function denialLine(frame: Record<string, unknown>): string | undefined {
  const denials = Array.isArray(frame.permission_denials) ? frame.permission_denials.filter(isRecord) : []
  if (denials.length === 0) return undefined
  const counts = new Map<string, number>()
  for (const denial of denials) {
    const name = typeof denial.tool_name === 'string' && denial.tool_name.length > 0 ? denial.tool_name : 'other'
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return `permission refused by the CLI before the room was asked: ${[...counts].map(([name, count]) => `${name} ×${String(count)}`).join(', ')}`
}

export interface ProgressCoalescer {
  /** Buffers one line; the next emit is at most `minIntervalMs` after the previous one. */
  push(text: string): void
  /** Emits what is buffered now (called by the timer and before the run's end is reported). */
  flush(): Promise<void>
  /** Steps emitted so far. */
  readonly steps: number
}

/**
 * The UTF-8 bytes one step costs its card as the card's JSON (`{at,text}` plus the comma): what `postBytesMax` counts
 * once the card is part of a post.
 */
function stepBytes(step: ProgressStep): number {
  return Buffer.byteLength(JSON.stringify(step), 'utf8') + 1
}

/** Cuts a step's text to `maxChars` code units, then to `maxBytes` UTF-8 bytes, each cut marked with an ellipsis. */
export function cutProgressText(text: string, maxChars: number, maxBytes: number): string {
  const byChars = text.length <= maxChars ? text : `${text.slice(0, Math.max(1, maxChars - 1))}…`
  if (Buffer.byteLength(byChars, 'utf8') <= maxBytes) return byChars
  // At most `maxBytes` code units can fit `maxBytes` bytes; walk back to a whole character, leaving room for the ellipsis.
  let end = Math.max(0, maxBytes)
  while (end > 0 && Buffer.byteLength(`${byChars.slice(0, end)}…`, 'utf8') > maxBytes) end -= 1
  return end === 0 ? '…' : `${byChars.slice(0, end)}…`
}

/**
 * The byte budget of one worker's progress steps: `postBytesMax` minus what the card's task text costs the post twice
 * (the post text and the card's `task`) and a reserve for the post's metadata and the card's other fields. A task that
 * nearly fills a post by itself leaves the floor; the steps past the budget are cut, then dropped with one log line.
 */
export function progressByteBudget(task: string, limits: Pick<ClaudeStreamJsonLimits, 'maxProgressBytesPerWorker' | 'progressCardReserveBytes'> = CLAUDE_STREAM_JSON_LIMITS, postBytesMax: number = LIMITS.postBytesMax): number {
  return Math.max(4 * 1024, Math.min(limits.maxProgressBytesPerWorker, postBytesMax - 2 * Buffer.byteLength(task, 'utf8') - limits.progressCardReserveBytes))
}

/**
 * Bounded progress for a long run (design 4.3 "worker 进度", A4.1): lines buffered within one
 * interval become one card step; every step is cut to `maxChars` and to the bytes still free under
 * `maxBytes`; past `maxSteps` or `maxBytes` the rest is dropped with one log line — a card is one
 * post (64 KiB) and a 2 h run must not be able to outgrow it. A sink that rejects (the dispatch
 * already settled) is logged, never thrown into the reader loop, and steps are emitted in order.
 */
export function createProgressCoalescer(options: {
  readonly emit: (step: ProgressStep) => Promise<void>
  readonly minIntervalMs: number
  readonly maxChars: number
  readonly maxSteps: number
  /** UTF-8 bytes every emitted step may cost together (as the card's JSON; see `progressByteBudget`). */
  readonly maxBytes: number
  readonly now?: (() => number) | undefined
  readonly onDropped?: ((reason: string) => void) | undefined
}): ProgressCoalescer {
  const now = options.now ?? (() => Date.now())
  let buffer: string[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let steps = 0
  let bytes = 0
  let capped = false
  let chain: Promise<void> = Promise.resolve()
  const flush = async (): Promise<void> => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    if (buffer.length === 0) { await chain; return }
    const texts = buffer
    buffer = []
    // What this step may spend on its text: the budget less the steps so far and this step's own JSON (less than the ellipsis → nothing fits).
    const free = options.maxBytes - bytes - stepBytes({ at: now(), text: '' })
    const cap = steps >= options.maxSteps
      ? `more than ${String(options.maxSteps)} progress steps in one worker run; the rest is not shown`
      : free < Buffer.byteLength('…', 'utf8') ? `the progress of this worker run reached ${String(options.maxBytes)} bytes on its card; the rest is not shown` : undefined
    if (cap !== undefined) {
      if (!capped) {
        capped = true
        options.onDropped?.(cap)
      }
      await chain
      return
    }
    steps += 1
    const at = now()
    const step: ProgressStep = { at, text: cutProgressText(texts.join('\n'), options.maxChars, free) }
    bytes += stepBytes(step)
    chain = chain
      .then(() => options.emit(step))
      .catch((error: unknown) => { options.onDropped?.(`the progress sink rejected a step: ${causeOf(error)}`) })
    await chain
  }
  return {
    push(text) {
      if (capped) return
      buffer.push(text)
      if (timer === undefined) {
        timer = setTimeout(() => { timer = undefined; void flush() }, options.minIntervalMs)
        timer.unref?.()
      }
    },
    flush,
    get steps() { return steps },
  }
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
  /** Live workers by dispatch id: one long child each; gone from here when the run ended. */
  const workers = new Map<string, WorkerLive>()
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
  const reportTeardownFailures = (botId: string, redact: (text: string) => string, failures: readonly Error[]): void => {
    for (const failure of failures) log('backend.teardownFailed', { botId, reason: redact(String(failure)) })
  }
  const reportProgress = (target: Binding, text: string): void => {
    void target.sink.onProgress({ at: now(), text }).catch((error: unknown) => { log('backend.progressSinkFailed', { botId: target.botId, reason: causeOf(error) }) })
  }
  /** Design 008 K4: `onActivity` is synchronous and must not throw, but a sink is still the host's guest — one bad sink must not fail the turn. */
  const reportActivity = (target: Binding, event: TurnActivityEvent): void => {
    try {
      target.sink.onActivity?.(event)
    } catch (error) {
      log('backend.activitySinkFailed', { botId: target.botId, reason: causeOf(error) })
    }
  }
  /**
   * B: the permission flags of one child. Only the kinds the CLI family takes them for are sent a setting (any other
   * kind this adapter is configured for would get `none`); the resolver's failure is a logged `none`, never a
   * turn failure — the default state is exactly what a missing setting produces.
   */
  const permissionFor = (botId: string, kind: string, roomId: string | undefined): EffectivePermission => {
    if (!(PERMISSION_SETTINGS_KINDS as readonly string[]).includes(kind) || options.effectivePermission === undefined) return { kind: 'none' }
    try {
      return options.effectivePermission(botId, roomId) ?? { kind: 'none' }
    } catch (error) {
      log('backend.permissionUnreadable', { botId, kind, reason: causeOf(error) })
      return { kind: 'none' }
    }
  }

  /* ------------------------------------------------------------------ teardown ladder */

  /**
   * How long a teardown may take at most: the spawn seam sends SIGKILL `terminateGraceMs` after `terminate()`
   * (`deepseek-harness packages/subprocess/subprocess-local/src/spawn.ts:372-375`), so the wait must outlast that
   * escalation for the kill to be observed instead of reported as a failure the moment it lands.
   */
  const teardownWaitMs = limits.terminateGraceMs * 2

  /** stdin EOF (already the case mid-turn) → `terminate()` → a bounded wait that covers the seam's SIGKILL escalation. */
  async function terminateChild(child: SubprocessHandleLike): Promise<Error[]> {
    const failures: Error[] = []
    child.stdin?.end()
    child.terminate()
    try {
      if (!await child.waitForExit(AbortSignal.timeout(teardownWaitMs))) {
        failures.push(new Error(`the child did not exit within ${String(teardownWaitMs)} ms after terminate()`))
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
    bindings.delete(sessionKey(target.botId, target.roomId))
    const child = target.child
    target.child = undefined
    const failures = child === undefined ? [] : await terminateChild(child)
    log('backend.closed', { botId: target.botId, roomId: target.roomId, kind: target.kind, clean: failures.length === 0 })
    return failures
  }

  /* ------------------------------------------------------------------ idle dispose */

  function scheduleIdle(target: Binding, delay = limits.idleDisposeMs): void {
    if (target.disposed) return
    if (target.idleTimer !== undefined) clearTimeout(target.idleTimer)
    const timer = setTimeout(() => {
      target.idleTimer = undefined
      if (target.disposed) return
      // Only this room's turns keep this session alive (design 003 N2).
      if (target.inflight !== undefined || options.hasPending?.(target.botId, target.roomId) === true) {
        scheduleIdle(target, limits.idleRecheckMs)
        return
      }
      log('backend.idleDispose', { botId: target.botId, roomId: target.roomId, kind: target.kind })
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

  async function preparePromptChannel(child: { readonly botId: string; readonly kind: ClaudeStreamJsonKind; readonly dispatchId?: string | undefined }, spawned: ReturnType<typeof spawnEnvOf>): Promise<PromptChannel | undefined> {
    const botId = child.botId
    const scope = { botId, kind: child.kind, ...(child.dispatchId === undefined ? {} : { dispatchId: child.dispatchId }) }
    const skip = (reason: string): undefined => { log('backend.promptChannelOff', { ...scope, reason }); return undefined }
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
      log('backend.promptConfigFailed', { ...scope, reason: redactor(spawned.token)(causeOf(error)) })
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

  const PROMPT_ENDED = Symbol('child ended')
  const PROMPT_TIMED_OUT = Symbol('prompt wait timed out')

  /** Whose child asks: a turn (the running turn's operation id) or a worker (its dispatch id). */
  interface PromptTarget {
    readonly botId: string
    readonly kind: ClaudeStreamJsonKind
    readonly sink: BackendSink
    readonly redact: (text: string) => string
    readonly operationId: string | undefined
    readonly dispatchId: string | undefined
  }

  /**
   * Raises one forwarded request on the child's sink and settles it no later than the child (`ended`) or `promptWaitMs`.
   * B: a worker's `AskUserQuestion` is denied without a card (a worker cannot ask); its other tools take the same
   * allowlist shortcut and the same approval card as a turn's, attached to the dispatch instead of the turn.
   */
  async function raisePrompt(target: PromptTarget, queue: PromptQueue, key: string, request: PromptRequestInfo): Promise<CliPromptReply> {
    const scope = { botId: target.botId, kind: target.kind, ...(target.dispatchId === undefined ? {} : { dispatchId: target.dispatchId }) }
    const isQuestion = request.toolName === ASK_USER_QUESTION_TOOL
    const isWorker = target.dispatchId !== undefined
    if (isQuestion && isWorker) {
      log('backend.promptDenied', { ...scope, toolName: request.toolName, reason: 'a worker cannot ask' })
      return denyReply('a worker cannot ask the human; report the open decision in your final reply and continue another way')
    }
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
      // S6: the human ticked 「总是允许此工具」 for this tool on this bot — a recorded decision, not a default. The allowlist
      // is the bot's, so a worker's request for the same tool is allowed the same way (B).
      log('backend.promptAllowedByAllowlist', { ...scope, toolName: request.toolName })
      return allowReply(request.input)
    } else {
      raised = target.sink.onApproval({
        callId: key, toolName: request.toolName, reason: queue.redact(approvalSummaryOf(request.toolName, request.input, limits.promptSummaryMaxChars)), turnOpId: target.operationId ?? '',
        ...(target.dispatchId === undefined ? {} : { dispatchId: target.dispatchId }),
      })
    }
    log('backend.prompt', { ...scope, toolName: request.toolName, question: isQuestion })
    // The wait timer is unref'd: a card nobody answers yet must never be what keeps a process alive.
    const outcome = await Promise.race([
      raised,
      queue.ended.then((): typeof PROMPT_ENDED => PROMPT_ENDED),
      new Promise<typeof PROMPT_TIMED_OUT>((resolve) => { setTimeout(() => { resolve(PROMPT_TIMED_OUT) }, limits.promptWaitMs).unref() }),
    ])
    if (outcome === PROMPT_TIMED_OUT) log('backend.promptTimedOut', { ...scope, toolName: request.toolName })
    return outcome === PROMPT_ENDED
      ? denyReply(isWorker ? 'the worker run ended before the room decided' : 'the turn ended before the room decided')
      : outcome === PROMPT_TIMED_OUT ? denyReply('the room did not decide in time') : promptOutcomeReply(request, outcome, asked)
  }

  /* ------------------------------------------------------------------ stderr of one child */

  /**
   * The child's stderr: forwarded to the console per line (redacted — a token split across two
   * chunks would slip through a per-chunk replace) and the tail kept for a failure reason. Both
   * the turn and the worker run read the same pipes this way.
   */
  function tapStderr(child: SubprocessHandleLike, context: { readonly botId: string; readonly redact: (text: string) => string }): { readonly tail: () => string; readonly flush: () => void } {
    let tail = ''
    let carry = ''
    const forward = (text: string): void => {
      const at = text.lastIndexOf('\n')
      if (at === -1) {
        carry += text
        return
      }
      const complete = `${carry}${text.slice(0, at + 1)}`
      carry = text.slice(at + 1)
      forwardStderr(context.redact(complete))
    }
    const flush = (): void => {
      if (carry.length === 0) return
      const rest = carry
      carry = ''
      forwardStderr(context.redact(rest))
    }
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      tail = `${tail}${text}`.slice(-limits.stderrTailMaxChars)
      forward(text)
    })
    child.stderr?.on('end', flush)
    child.stderr?.on('close', flush)
    child.stderr?.on('error', (error: Error) => { log('backend.stderrFailed', { botId: context.botId, reason: causeOf(error) }) })
    return { tail: () => tail, flush }
  }

  /* ------------------------------------------------------------------ one turn = one child */

  /** Spawns the child, writes the turn, reads stdout to its end and settles on the `result` frame (or the exit). */
  async function runTurn(target: Binding, operationId: string, roomId: string | undefined, prompt: string, resumeId: string | undefined, controller: AbortController): Promise<string> {
    const run = await startChild(target, operationId, roomId, resumeId, controller, false)
    run.send(prompt, resumeId)
    return await run.done
  }

  /** Spawns one child (`--resume <id> --fork-session` when `fork`), reads its stdout to the end and settles on the `result` frame or the exit; see `ChildRun`. */
  async function startChild(target: Binding, operationId: string, roomId: string | undefined, resumeId: string | undefined, controller: AbortController, fork: boolean): Promise<ChildRun> {
    const botId = target.botId
    const kind = target.kind
    if (options.spawn === undefined) throw new BackendOpenError('no-factory', false, 'ctx.subprocess is not available (load a subprocess plugin)')
    // The token names the room too (design 003 N2): a bot may run a turn in several rooms at once, and a prompt raised by this child must reach this room's session.
    // A fork's names its turn as well (design 011 N6): the room's session would be the trunk's.
    const spawned = spawnEnvOf(options.env, CLI_ENV, { botId, dispatchId: undefined, ...(target.roomId === undefined ? {} : { roomId: target.roomId }), ...(fork ? { turnOpId: operationId } : {}) }, options.issueToken)
    const redact = redactor(spawned.token)
    const revokeToken = (): void => { revoke(spawned.token) }
    const channel = await preparePromptChannel(target, spawned)
    const argv = buildStreamJsonArgs({
      command: target.agent.command, userArgs: target.agent.args, persona: target.persona, sessionId: resumeId, promptConfig: channel?.configPath,
      // B: read per turn — one session serves every room the bot is in, and the room level is the room of this turn's trigger.
      permission: permissionFor(botId, kind, roomId),
      fork,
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
    const stderrTap = tapStderr(child, { botId, redact })
    let terminating: Promise<Error[]> | undefined
    const aborted = Promise.withResolvers<void>()
    const onAbort = (): void => {
      aborted.resolve()
      terminating ??= terminateChild(child)
      void terminating.then((failures) => { reportTeardownFailures(botId, redact, failures) })
    }
    controller.signal.addEventListener('abort', onAbort, { once: true })
    if (controller.signal.aborted) onAbort()
    /** After the child is gone, however it went: the rest of its last stderr line to the console, the abort link off, the prompts denied, the channel file (with the token) removed. */
    const release = async (): Promise<void> => {
      // A child torn down mid-line leaves the rest of its last stderr line here; it is still the console's to see (redacted).
      stderrTap.flush()
      controller.signal.removeEventListener('abort', onAbort)
      target.child = undefined
      // S2: the turn is over either way — every pending prompt request settles with a deny, and the config file (with the child's token) goes.
      queue.end()
      if (target.prompts === queue) target.prompts = undefined
      await removePromptChannel(botId, channel)
    }
    if (child.stdin === undefined || child.stdout === undefined) {
      await release()
      throw new TurnFailed('subprocess implementation dropped a piped protocol stream')
    }
    child.stdin.on('error', (error: Error) => { log('backend.stdinFailed', { botId, reason: redact(causeOf(error)) }) })
    log('backend.spawn', { botId, kind, resumed: resumeId !== undefined, ...(fork ? { fork: true } : {}) })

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
    const initFrame = Promise.withResolvers<string | undefined>()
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
        // Design 008 §4.1 ①: every readable frame is output, a sub-agent's included (it is real work on stdout); a turn sink without `onActivity` sees nothing.
        reportActivity(target, { type: 'heartbeat' })
        // Design 004 §4.2 (K4): an init frame that lands after the abort belongs to a child the host is tearing down
        // (a CLI that handles SIGTERM flushes on its way out) — its id must not become the stored one the next turn resumes.
        if (frame.type === 'system' && frame.subtype === 'init' && isRootFrame(frame) && !controller.signal.aborted) {
          const sessionId = frame.session_id
          if (typeof sessionId === 'string' && sessionId.length > 0) {
            target.lastSawInit = true
            if (fork) {
              // Design 011 N4: a fork's id lives on its own binding only — `onSession` would put it in the row and displace the trunk's resume id.
              target.sessionId = sessionId
              initFrame.resolve(sessionId)
            } else if (target.sessionId !== sessionId) {
              target.sessionId = sessionId
              const recorded = options.onSession?.(botId, target.roomId, sessionId)
              if (isPromiseLike(recorded)) {
                // Design 011 L13 (stream-json shape): the id lands only now, after `markDelivered`, so a failed id + path write
                // ends this delivery — the host gave the worktree back and closed the binding, the child must not run on in it; the
                // turn fails retryably and the retry opens in the room directory (that attempt is the one that counts).
                void recorded.catch((error: unknown) => {
                  if (state.failure === undefined) state.failure = new TurnFailed(`the session could not be recorded: ${causeOf(error)}`)
                  terminating ??= terminateChild(child)
                  void terminating.then((failures) => { reportTeardownFailures(botId, redact, failures) })
                })
              }
            }
          }
        } else if (frame.type === 'assistant' && isRootFrame(frame)) {
          const content = isRecord(frame.message) && Array.isArray(frame.message.content) ? frame.message.content : []
          for (const block of content) {
            if (!isRecord(block)) continue
            if (block.type === 'text' && typeof block.text === 'string') textBlocks.push(block.text)
            else if (block.type === 'tool_use') {
              // Design 008 K9: the detail is redacted here, with this child's token, before any cut (F5); the ring assembles and cuts the line.
              const detail = toolDetailOf(block.input, LIMITS.turnActivityTextMax, redact)
              reportActivity(target, {
                type: 'tool-start', callId: typeof block.id === 'string' ? block.id : '', name: typeof block.name === 'string' && block.name.length > 0 ? block.name : 'other',
                ...(detail.length === 0 ? {} : { detail }),
              })
            }
          }
        } else if (frame.type === 'user' && isRootFrame(frame)) {
          // Design 008 K9: the `tool_result` block is the only end signal the stream-json transport has; its id pairs the line.
          const content = isRecord(frame.message) && Array.isArray(frame.message.content) ? frame.message.content : []
          for (const block of content) {
            if (!isRecord(block) || block.type !== 'tool_result') continue
            reportActivity(target, { type: 'tool-end', callId: typeof block.tool_use_id === 'string' ? block.tool_use_id : '', outcome: block.is_error === true ? 'failed' : 'done' })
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
    // The turn's end: the frames read to the child's exit (or the abort), the verdict, and — whichever way — the release after it.
    const done = (async (): Promise<string> => {
      try {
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
        const tail = redact(stderrTap.tail()).trim()
        throw new TurnFailed(`claude stream-json exited ${exitStatus(exit)} without a result frame${tail.length > 0 ? `: ${tail}` : ''}`)
      } finally {
        await release()
      }
    })()
    return {
      // The init verdict: the frame, or the child's end without one (a `--fork-session` the CLI refused exits before printing it).
      init: Promise.race([initFrame.promise, done.then(() => undefined, () => undefined)]),
      done,
      send: (prompt, sessionId) => {
        // The one message of this child, then EOF: the agent runs the turn and exits (print.ts:4346-4362). A child already gone (a
        // fork cancelled before its deliver) reads nothing; its end is what `done` reports.
        const stdin = child.stdin
        if (stdin === undefined || stdin.destroyed || stdin.writableEnded) return
        stdin.write(`${JSON.stringify(userMessage(prompt, sessionId))}\n`)
        stdin.end()
      },
      stderrTail: () => redact(stderrTap.tail()).trim(),
    }
  }

  let unloaded = false

  /* ------------------------------------------------------------------ forks (design 011) */

  // Design 011 §4.2 ③ / F7: a fork of the trunk session is a second child (`--resume <trunk id> --fork-session`) whose handshake (init
  // frame, exit, or quiet window) is the open's verdict; the table, the fork's `BackendSession` and its teardown live in `./fork.ts` over
  // this module's `startChild`.
  const forks = createForkSessions({
    log, bindings, knownSession: options.knownSession, startChild, remember: (operationId, text) => {
      if (outputs.size >= LIMITS.globalPendingTurnsMax) outputs.delete(outputs.keys().next().value as string)
      outputs.set(operationId, text)
    },
    personaOf: async (target) => {
      const soul = await options.readSoul(target.botId)
      const memory = options.readMemory === undefined ? '' : await options.readMemory(target.botId)
      return personaPrompt({ soul, memory, botName: target.botName, botId: target.botId, cli: cliFor(target.botId) })
    },
    sleep, teardownWaitMs, forkHandshakeMs: limits.forkHandshakeMs, isUnloaded: () => unloaded,
  })

  /* ------------------------------------------------------------------ worker = one long turn */

  interface WorkerLive {
    /** The bot the worker runs under: `disposeBot` finds a bot's workers by it (the map's key is the dispatch id). */
    readonly botId: string
    readonly controller: AbortController
    /** Settles when the run ended and its status was reported (or was withheld after a cancel). */
    readonly settled: Promise<void>
    /** B: the run's permission requests: one reply Promise per tool call, settled no later than the run. */
    readonly prompts: PromptQueue
    readonly kind: ClaudeStreamJsonKind
    /** The worker's sink (`host/dispatch`): its `onApproval` is the approval card on the dispatch. */
    readonly sink: BackendSink
  }

  /**
   * One forwarded request → one card per tool call: a repeated `tool_use_id` waits on (or gets) the first reply, the
   * per-run bound (`maxPromptsPerTurn`, turn or worker) denies the rest, and a sink that throws still answers the
   * child with a deny — never an unhandled rejection, never a hang.
   */
  function raiseOnce(target: PromptTarget, queue: PromptQueue, request: PromptRequestInfo): Promise<CliPromptReply> {
    const scope = { botId: target.botId, kind: target.kind, ...(target.dispatchId === undefined ? {} : { dispatchId: target.dispatchId }) }
    const key = request.toolUseId !== undefined && request.toolUseId.trim().length > 0 ? request.toolUseId : newId('prompt')
    const standing = queue.pending.get(key)
    if (standing !== undefined) return standing
    if (queue.pending.size >= limits.maxPromptsPerTurn) {
      log('backend.promptRefused', { ...scope, toolName: request.toolName, reason: `more than ${String(limits.maxPromptsPerTurn)} permission requests in one ${target.dispatchId === undefined ? 'turn' : 'worker run'}` })
      return Promise.resolve(denyReply(`more than ${String(limits.maxPromptsPerTurn)} permission requests in one ${target.dispatchId === undefined ? 'turn' : 'worker run'}`))
    }
    const reply = raisePrompt(target, queue, key, request).catch((error: unknown): CliPromptReply => {
      log('backend.promptFailed', { ...scope, toolName: request.toolName, reason: queue.redact(causeOf(error)) })
      return denyReply('the room could not show the request')
    })
    queue.pending.set(key, reply)
    return reply
  }

  /** Reads the worker child's stdout to its end and returns how the run ended; undefined after the budget, a cancel or a dispose (never reported). */
  async function runWorkerChild(live: WorkerLive, context: {
    readonly botId: string
    readonly kind: ClaudeStreamJsonKind
    readonly command: string
    readonly child: SubprocessHandleLike
    readonly task: string
    readonly coalescer: ProgressCoalescer
    readonly redact: (text: string) => string
    /** Design 010 R2: the session the child was spawned with `--resume` for (its stdin message names it); undefined = a fresh child. */
    readonly sessionId: string | undefined
    /**
     * Design 010 R3: the root `system/init` frame's session id (the same K4 guard as the turn path: an init after the abort belongs
     * to a child being torn down and is not reported). `onResumeMissed`: the CLI's own "No conversation found" result before any
     * init (R2) — the resume verdict `openWorker` waits for.
     */
    readonly onInit?: ((sessionId: string) => void) | undefined
    readonly onResumeMissed?: (() => void) | undefined
  }): Promise<BackendStatus | undefined> {
    const { botId, child, kind } = context
    let terminating: Promise<Error[]> | undefined
    const aborted = Promise.withResolvers<void>()
    const onAbort = (): void => {
      aborted.resolve()
      terminating ??= terminateChild(child)
      void terminating.then((failures) => { reportTeardownFailures(botId, context.redact, failures) })
    }
    live.controller.signal.addEventListener('abort', onAbort, { once: true })
    if (live.controller.signal.aborted) onAbort()
    const stderrTap = tapStderr(child, { botId, redact: context.redact })
    try {
      if (child.stdin === undefined || child.stdout === undefined) throw new TurnFailed('subprocess implementation dropped a piped protocol stream')
      child.stdin.on('error', (error: Error) => { log('backend.stdinFailed', { botId, reason: context.redact(causeOf(error)) }) })
      const state = { result: undefined as Record<string, unknown> | undefined, badConsecutive: 0, failure: undefined as Error | undefined, sawInit: false }
      const countBad = (message: string): boolean => {
        state.badConsecutive += 1
        log('backend.badFrame', { botId, kind, message: context.redact(message), consecutive: state.badConsecutive })
        if (state.badConsecutive < limits.maxConsecutiveBadFrames) return true
        state.failure = new TurnFailed(`${String(state.badConsecutive)} consecutive bad stream-json frames: ${context.redact(message)}`)
        return false
      }
      const reading = readNdjson(child.stdout, {
        maxLineBytes: limits.maxLineBytes,
        maxLines: limits.maxFramesPerWorker,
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
          state.badConsecutive = 0
          // Design 010 R3: the worker path keeps the init frame's session id the way the turn path does (K4 guard), so a later round can resume this worker.
          if (frame.type === 'system' && frame.subtype === 'init' && isRootFrame(frame) && !live.controller.signal.aborted) {
            if (typeof frame.session_id === 'string' && frame.session_id.length > 0) {
              state.sawInit = true
              context.onInit?.(frame.session_id)
            }
          }
          // Design 010 R2 (L29): a `--resume` whose transcript is gone ends the way the turn path's does (no init, `RESUME_NOT_FOUND`) — the resume verdict.
          if (frame.type === 'result' && isRootFrame(frame) && !state.sawInit && JSON.stringify(frame.errors ?? '').includes(RESUME_NOT_FOUND)) context.onResumeMissed?.()
          // Every text that reaches the room as a card goes through the redactor first: the worker may echo its token into its narration or a failed command.
          for (const text of workerProgressLines(frame, limits.workerProgressMaxChars)) context.coalescer.push(context.redact(text))
          if (frame.type === 'result' && isRootFrame(frame)) {
            state.result = frame
            log('backend.result', { botId, kind, subtype: typeof frame.subtype === 'string' ? frame.subtype : 'unknown', isError: frame.is_error === true, ...(typeof frame.num_turns === 'number' ? { numTurns: frame.num_turns } : {}) })
          }
          return true
        },
      }).then((read) => {
        if (read.truncated && state.failure === undefined) state.failure = new TurnFailed(`stream-json frame budget exceeded (${String(limits.maxFramesPerWorker)} frames)`)
      }).catch((error: unknown) => {
        // A stdout destroyed by a cancel is expected; anything else is the run's failure.
        if (!live.controller.signal.aborted && state.failure === undefined) state.failure = toError(error)
      })
      // The task is the one message of this child, then EOF: the worker runs its turn and exits (print.ts:4346-4362). A resumed
      // child's message names its session, as the turn path's does (R2).
      child.stdin.write(`${JSON.stringify(userMessage(context.task, context.sessionId))}\n`)
      child.stdin.end()
      const end = await Promise.race([
        reading.then(async (): Promise<{ readonly kind: 'read'; readonly exit: SubprocessOutcomeLike | undefined }> => {
          if (state.failure !== undefined) {
            reportTeardownFailures(botId, context.redact, await (terminating ?? terminateChild(child)))
            return { kind: 'read', exit: undefined }
          }
          return { kind: 'read', exit: await Promise.race([child.done, sleep(limits.exitGraceMs).then(() => undefined)]) }
        }),
        aborted.promise.then(() => ({ kind: 'aborted' as const, exit: undefined })),
      ]).catch((error: unknown) => {
        throw new TurnFailed(`spawning ${context.command} failed: ${context.redact(causeOf(error))}`)
      })
      if (end.kind === 'aborted' || live.controller.signal.aborted) {
        // Budget, cancel, dispose: the adapter only ends the child and reports nothing — `host/dispatch` owns the F12
        // settlement (failed + a terminated card) and a cancel is settled by the caller. The teardown is awaited first, so the
        // session's cancel() and dispose() resolve once the child is really gone, like the turn path does.
        reportTeardownFailures(botId, context.redact, await (terminating ?? []))
        return undefined
      }
      if (state.failure !== undefined) throw state.failure
      const exit = end.exit
      if (exit === undefined) {
        // The frames are in but the child lingers on: the result stands, the child does not.
        log('backend.exitForced', { botId, kind })
        reportTeardownFailures(botId, context.redact, await terminateChild(child))
      } else if (state.result === undefined || exit.exitCode !== 0) {
        log(state.result === undefined ? 'backend.exitWithoutResult' : 'backend.exitNonZero', { botId, kind, exitCode: exit.exitCode, signal: exit.signal })
      }
      if (state.result === undefined) {
        const tail = context.redact(stderrTap.tail()).trim()
        return { kind: 'error', reason: `claude stream-json exited ${exitStatus(exit)} without a result frame${tail.length > 0 ? `: ${tail}` : ''}` }
      }
      const denial = denialLine(state.result)
      if (denial !== undefined) context.coalescer.push(context.redact(denial))
      return workerVerdict(state.result, exit)
    } finally {
      // A child torn down mid-line leaves the rest of its last stderr line here; it is still the console's to see (redacted).
      stderrTap.flush()
      live.controller.signal.removeEventListener('abort', onAbort)
    }
  }

  /**
   * The binding a cached session delivers through. turns keeps one `BackendSession` per (bot, room) for
   * the plugin's lifetime, so after an idle dispose the next turn rebuilds the binding from the stored
   * session (`knownSession`) instead of failing on the disposed one.
   */
  function liveBinding(previous: Binding): Binding {
    if (!previous.disposed) return previous
    const target: Binding = {
      ...previous, sessionId: options.knownSession?.(previous.botId, previous.roomId), persona: '', lastSawInit: false,
      inflight: undefined, settled: undefined, child: undefined, idleTimer: undefined, disposed: false,
      operationId: undefined, prompts: undefined,
    }
    bindings.set(sessionKey(target.botId, target.roomId), target)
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
          const resumeId = target.sessionId ?? options.knownSession?.(target.botId, target.roomId)
          target.sessionId = resumeId
          let text: string
          try {
            text = await runTurn(target, turn.operationId, turn.trigger.roomId, turn.body, resumeId, controller)
          } catch (error) {
            // Like cli-acp's load/resume → session/new fallback (S7-2): the stored transcript is gone, so the turn runs once more on a fresh session.
            const missedResume = error instanceof TurnFailed && resumeId !== undefined && !target.lastSawInit && error.reason.includes(RESUME_NOT_FOUND)
            if (!missedResume || signal.aborted) throw error
            log('backend.resumeFallback', { botId: target.botId, kind: target.kind })
            target.sessionId = undefined
            text = await runTurn(target, turn.operationId, turn.trigger.roomId, turn.body, undefined, controller)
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
        const key = sessionKey(snapshot.botId, snapshot.roomId)
        const inflight = bindings.get(key)?.inflight
        if (inflight === undefined) return
        inflight.abort(cause)
        await Promise.race([bindings.get(key)?.settled ?? Promise.resolve(), sleep(teardownWaitMs + 50)])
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
      // Design 003 N2: the bot's session of this room; another room has its own process.
      const key = sessionKey(botId, input.roomId)
      // Design 011 §4.2 ③: a fork is opened off the trunk binding — never the trunk itself (its in-flight guard is not consulted), and
      // L20: a cwd other than the trunk's is refused for good (a fork across cwds exits 1 in the CLI, F7).
      if (input.fork !== undefined) {
        const trunk = bindings.get(key)
        if (trunk === undefined) throw new BackendOpenError('config', false, `bot ${botId} has no live ${kinds.join(' / ')} session in room ${input.roomId ?? '(none)'} to fork`)
        if (input.cwd !== undefined && input.cwd !== trunk.cwd) throw new BackendOpenError('config', false, `a fork of bot ${botId} must run on the trunk session's cwd ${trunk.cwd}, not ${input.cwd}`)
        return await forks.open(trunk, sink, input.fork.turnOpId)
      }
      const existing = bindings.get(key)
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
        botId, roomId: input.roomId, kind: agent.kind as ClaudeStreamJsonKind, agent: { command: agent.command, args: agent.args }, botName: bot.name, cwd,
        sessionId: options.knownSession?.(botId, input.roomId), persona: '', lastSawInit: false,
        sink, inflight: undefined, settled: undefined, child: undefined, idleTimer: undefined, disposed: false,
        operationId: undefined, prompts: undefined,
      }
      bindings.set(key, target)
      scheduleIdle(target)
      log('backend.open', { botId, roomId: input.roomId, kind: target.kind })
      return sessionOf(target)
    },

    async openWorker(input: BotBackendInput, worker: WorkerInput): Promise<WorkerSession> {
      const bot = input.bot
      const botId = bot.id
      const agent: ExternalAgentRef | { readonly kind: 'dsh-agent' } = bot.agent
      if (!('command' in agent) || !kinds.includes(agent.kind as ClaudeStreamJsonKind)) {
        throw new BackendOpenError('config', false, `bot ${botId} is not a ${kinds.join(' / ')} bot`)
      }
      if (options.spawn === undefined) throw new BackendOpenError('no-factory', false, 'ctx.subprocess is not available (load a subprocess plugin)')
      if (agent.command.trim().length === 0) throw new BackendOpenError('config', false, `bot ${botId} has an empty ${agent.kind} command`)
      // The dispatch id is the worker's identity: its CLI token is minted for it, so `worker-done` cannot be called for another dispatch.
      const dispatchId = worker.dispatchId
      if (dispatchId === undefined) throw new BackendOpenError('config', false, `a ${agent.kind} worker needs its dispatch id`)
      if (unloaded) throw new BackendOpenError('config', false, `the ${agent.kind} backend is disposed`)
      try {
        await mkdir(worker.worktreePath, { recursive: true })
      } catch (error) {
        throw new BackendOpenError('config', false, `working directory ${worker.worktreePath}: ${causeOf(error)}`)
      }
      // dispose() only ends the workers already in the map; an open that crossed the mkdir await while the plugin was
      // unloading must not spawn now (nothing would ever end that child). From here to `workers.set` there is no await.
      if (unloaded) throw new BackendOpenError('config', false, `the ${agent.kind} backend is disposed`)
      // Checked above; bound here because the spawn happens inside a nested closure, which the narrowing does not reach.
      const spawn = options.spawn
      /** R2 / R3: the report to `host/dispatch` — the mode that ran and the session id when there is one; a throwing sink-side callback is the log's, never the open's. */
      const report = (session: { readonly mode: 'resume' | 'fresh'; readonly sessionId: string | undefined }): void => {
        try { worker.onSession?.(session) } catch (error) { log('worker.sessionReportFailed', { botId, dispatchId, reason: causeOf(error) }) }
      }
      /** What the open learns about a `--resume` child: its init (resumed, with the id), or anything else (missed, with why when the child said). */
      type ResumeVerdict = { readonly kind: 'resumed'; readonly sessionId: string } | { readonly kind: 'missed'; readonly reason: string | undefined }
      /**
       * One child of the round: its own token, prompt channel, run and teardown (design 010 R2). `attempt` marks a resume
       * attempt whose resume has not taken yet: a missed or verdict-less attempt is cancelled by the open and its end is the
       * open's verdict, not the dispatch's (its "No conversation found" error status must not settle the round). The attempt
       * whose resume took is the child that runs the round, and from then on its end reaches host/dispatch like any child's (F14).
       */
      const spawnWorkerChild = async (parts: { readonly sessionId: string | undefined; readonly task: string; readonly attempt: boolean }): Promise<{
        readonly session: WorkerSession
        readonly verdict: Promise<ResumeVerdict>
      }> => {
        // One token for this child only: bound to the bot and the dispatch, revoked when the child exits.
        const spawned = spawnEnvOf(options.env, CLI_ENV, { botId, dispatchId }, options.issueToken)
        const redact = redactor(spawned.token)
        // B: the worker gets the prompt channel too (its token names the dispatch, so a request is known to be a worker's).
        const channel = await preparePromptChannel({ botId, kind: agent.kind as ClaudeStreamJsonKind, dispatchId }, spawned)
        // The channel's awaits are the window an unload can cross: nothing may spawn after it (nothing would end that child).
        if (unloaded) {
          revoke(spawned.token)
          await removePromptChannel(botId, channel)
          throw new BackendOpenError('config', false, `the ${agent.kind} backend is disposed`)
        }
        const argv = buildStreamJsonArgs({
          command: agent.command, userArgs: agent.args, sessionId: parts.sessionId, worker: true, promptConfig: channel?.configPath,
          persona: workerPrompt({ botName: bot.name, worktreePath: worker.worktreePath, cliPath: options.cliPath, dispatchId }),
          // B: the room level is the room the dispatch was started in (`WorkerInput.roomId`).
          permission: permissionFor(botId, agent.kind, worker.roomId),
          onDrop: (flag) => { log('backend.ownedFlagDropped', { botId, kind: agent.kind, flag }) },
          onKeep: (flag, of) => { log('backend.ownedFlagKeptAsValue', { botId, kind: agent.kind, flag, of }) },
        })
        let child: SubprocessHandleLike
        try {
          child = spawn({ argv, cwd: worker.worktreePath, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: limits.terminateGraceMs, env: spawned.env })
        } catch (error) {
          revoke(spawned.token)
          await removePromptChannel(botId, channel)
          throw new BackendOpenError('spawn', true, redact(causeOf(error)))
        }
        void child.done.then(() => revoke(spawned.token), () => revoke(spawned.token))
        const controller = new AbortController()
        const settled = Promise.withResolvers<void>()
        const endedQueue = Promise.withResolvers<void>()
        const prompts: PromptQueue = { pending: new Map(), ended: endedQueue.promise, redact, end: () => { endedQueue.resolve() } }
        const coalescer = createProgressCoalescer({
          emit: (step) => worker.sink.onProgress(step),
          minIntervalMs: limits.workerProgressMinIntervalMs,
          maxChars: limits.workerProgressMaxChars,
          maxSteps: limits.maxProgressPerWorker,
          maxBytes: progressByteBudget(parts.task, limits),
          now,
          onDropped: (reason) => { log('worker.progressDropped', { botId, dispatchId, reason: redact(reason) }) },
        })
        const live: WorkerLive = { botId, controller, settled: settled.promise, prompts, kind: agent.kind as ClaudeStreamJsonKind, sink: worker.sink }
        let ended = false
        // Set with the resumed verdict: the attempt is the round's child from then on, so its end is reported (F14).
        let resumed = false
        const finish = async (status: BackendStatus | undefined): Promise<void> => {
          if (ended) return
          ended = true
          clearTimeout(timer)
          // B: the run is over — every pending permission request settles with a deny, and the config file (with the token) goes.
          prompts.end()
          await removePromptChannel(botId, channel)
          // The last lines reach the card before the status settles it (host/dispatch flushes its own buffer the same way).
          await coalescer.flush()
          // By identity: a cancelled attempt whose finish outlived the open's bounded wait must not remove the fresh child that took its place.
          if (workers.get(dispatchId) === live) workers.delete(dispatchId)
          if (parts.attempt && !resumed) {
            // An attempt that ended without a verdict (a bad flag, an auth error, a crash before its init) is a missed resume now —
            // the open's bound stays for a CLI that hangs (L34).
            give({ kind: 'missed', reason: status === undefined ? undefined : status.kind === 'error' ? status.reason : 'the CLI ended its turn without an init frame' })
          } else if (status !== undefined) {
            try { worker.sink.onStatus(status) } catch (error) { log('worker.statusFailed', { botId, dispatchId, reason: redact(causeOf(error)) }) }
          }
          settled.resolve()
        }
        // F12 in the adapter too, like cli-acp and dsh-agent: host/dispatch owns the budget and the settlement, this only ends the
        // child at the same point — the abort is never reported (the run then returns undefined).
        const timer = setTimeout(() => { controller.abort(new TurnFailed(`worker run exceeded ${String(limits.workerRunMaxMs)} ms`)) }, limits.workerRunMaxMs)
        timer.unref?.()
        workers.set(dispatchId, live)
        log('worker.open', { botId, kind: agent.kind, dispatchId, ...(parts.sessionId === undefined ? {} : { resumeAttempt: true }) })
        // R2: a resume attempt resolves its verdict on the first init (resumed) or the CLI's own "no conversation found" result; a
        // fresh child reports its id as it lands (R3) — possibly after the open returned.
        const verdict = Promise.withResolvers<ResumeVerdict>()
        let verdictGiven = false
        const give = (value: ResumeVerdict): void => {
          if (verdictGiven) return
          verdictGiven = true
          verdict.resolve(value)
        }
        void (async () => {
          let status: BackendStatus | undefined
          try {
            status = await runWorkerChild(live, {
              botId, kind: agent.kind as ClaudeStreamJsonKind, command: agent.command, child, task: parts.task, coalescer, redact, sessionId: parts.sessionId,
              onInit: (sessionId) => {
                if (!parts.attempt) { report({ mode: 'fresh', sessionId }); return }
                resumed = true
                give({ kind: 'resumed', sessionId })
              },
              onResumeMissed: () => { if (parts.attempt) give({ kind: 'missed', reason: undefined }) },
            })
          } catch (error) {
            // A `TurnFailed` carries its own text (`TurnFailed: …` is only the Error wrapper's prefix).
            const reason = error instanceof TurnFailed ? error.reason : causeOf(error)
            log('worker.failed', { botId, dispatchId, reason: redact(reason) })
            status = controller.signal.aborted ? undefined : { kind: 'error', reason: redact(reason) }
          } finally {
            await finish(status)
          }
        })()
        return {
          session: {
            async cancel(cause) {
              clearTimeout(timer)
              controller.abort(new TurnCancelled(cause))
              // The run resolves after the child's teardown (bounded by the SIGKILL escalation), so a cancel outlives the child.
              await Promise.race([live.settled, sleep(teardownWaitMs + 50)])
            },
            // Design 010 L13: `finish` resolves it after the child's teardown, so a follow-up round waits for the real end.
            ended: live.settled,
          },
          verdict: verdict.promise,
        }
      }
      const resumeSessionId = worker.resumeSessionId
      if (resumeSessionId !== undefined) {
        const attempt = await spawnWorkerChild({ sessionId: resumeSessionId, task: worker.task, attempt: true })
        // L34: a CLI that boots slowly (or never) gives no verdict — bounded like the host's retire wait, and none counts as a failed resume.
        const verdict = await Promise.race([attempt.verdict, sleep(limits.workerRetireWaitMs).then(() => undefined)])
        if (verdict?.kind === 'resumed') {
          report({ mode: 'resume', sessionId: verdict.sessionId })
          // The attempt is the round's child: its end (idle without a report, a crash) is host/dispatch's to settle (F14).
          return attempt.session
        }
        log('backend.resumeFallback', {
          botId, kind: agent.kind, dispatchId,
          reason: verdict === undefined ? `no verdict within ${String(limits.workerRetireWaitMs)} ms` : verdict.reason ?? 'No conversation found with session ID',
        })
        // The attempt's child is ended before the fresh one spawns; the wait is bounded (an unkillable child is the OS's), and
        // `finish` removes its map entry by identity, so a late finish never removes the fresh child's.
        await attempt.session.cancel('resume fallback')
        if (unloaded) throw new BackendOpenError('config', false, `the ${agent.kind} backend is disposed`)
      }
      // R3: a fresh child's id arrives with its init frame and is reported then; the mode is the host's before the open returns.
      report({ mode: 'fresh', sessionId: undefined })
      const fresh = await spawnWorkerChild({ sessionId: undefined, task: resumeSessionId === undefined ? worker.task : worker.freshBrief ?? worker.task, attempt: false })
      return fresh.session
    },

    async probeReply(_bot, operationId): Promise<ProbeReply> {
      // In-process outputs only: the transcript on disk is the agent's own format → `unreadable` (F18 asks the human).
      const text = outputs.get(operationId)
      return text === undefined ? { kind: 'unreadable' } : { kind: 'text', text }
    },

    canFork: (botId, roomId) => forks.canFork(botId, roomId),
    forkReady: (botId, roomId) => forks.forkReady(botId, roomId),

    async prompt(botId, request) {
      // Design 011 N6: the token names a fork turn → that fork's child is asking; the room's trunk queue would attach the card to the trunk's turn.
      if (request.dispatchId === undefined && request.turnOpId !== undefined) {
        const fork = forks.bindingOf(request.turnOpId)
        // No live fork (not yet spawned, ended, cancelled): nothing can show a card for it — denied, never a default allow.
        if (fork === undefined) return denyReply('no fork turn of this bot is running')
        const queue = fork.prompts
        if (queue === undefined) return denyReply(`no ${fork.kind} fork turn of this bot is running`)
        return raiseOnce({ botId, kind: fork.kind, sink: fork.sink, redact: queue.redact, operationId: fork.operationId, dispatchId: undefined }, queue, request)
      }
      // B: the token names a dispatch → the worker's child is asking; the turn's tables are never consulted for it.
      if (request.dispatchId !== undefined) {
        const live = workers.get(request.dispatchId)
        // No live run (not yet opened, ended, cancelled, disposed): nothing can show a card — denied, never a default allow.
        if (live === undefined) return denyReply('no worker of this bot is running for this dispatch')
        return raiseOnce({ botId, kind: live.kind, sink: live.sink, redact: live.prompts.redact, operationId: undefined, dispatchId: request.dispatchId }, live.prompts, request)
      }
      // The token names the room (design 003 N2): a bot may run a turn in several rooms at once. A token without a room reaches the bot's only turn session, and is denied when there are several.
      const own = [...bindings.values()].filter((binding) => binding.botId === botId)
      const target = request.roomId !== undefined ? bindings.get(sessionKey(botId, request.roomId)) : own.length === 1 ? own[0] : undefined
      const queue = target?.prompts
      // No running turn (or one that already ended): nothing can show a card for it — denied, never a default allow.
      if (target === undefined || queue === undefined) return denyReply(`no ${target?.kind ?? 'claude-code / ccb-dev'} turn of this bot is running`)
      return raiseOnce({ botId, kind: target.kind, sink: target.sink, redact: queue.redact, operationId: target.operationId, dispatchId: undefined }, queue, request)
    },

    async dispose(): Promise<void> {
      unloaded = true
      const failures: Error[] = []
      // A worker's run is never reported after a dispose (the sink's dispatch is gone with the plugin). Every worker is
      // aborted first and awaited together: each teardown may take the whole SIGKILL escalation.
      const liveWorkers = [...workers]
      for (const [, live] of liveWorkers) live.controller.abort(new TurnCancelled('plugin disposed'))
      await Promise.all(liveWorkers.map(async ([dispatchId, live]) => {
        await Promise.race([live.settled, sleep(teardownWaitMs + 50)])
        if (workers.has(dispatchId)) log('worker.disposeIncomplete', { dispatchId })
      }))
      // Design 011: a fork's child is neither the trunk's nor in the bindings table — ended like the workers, before the trunks. Its
      // teardown failures are reported where they happen (`backend.teardownFailed`), not aggregated here.
      await forks.abortAll('plugin disposed')
      for (const target of [...bindings.values()]) {
        target.inflight?.abort('plugin disposed')
        if (target.settled !== undefined) await Promise.race([target.settled, sleep(teardownWaitMs + 50)])
        failures.push(...await teardown(target))
      }
      if (failures.length === 1) throw failures[0] as Error
      if (failures.length > 1) throw new AggregateError(failures, 'claude-stream-json teardown failed')
    },

    async disposeBot(botId): Promise<void> {
      try {
        // Workers first, like on unload: a worker's run is never reported after it (its dispatch is settled by
        // the caller); each wait is bounded by one SIGKILL escalation, all of them together.
        const own = [...workers].filter(([, live]) => live.botId === botId)
        for (const [, live] of own) live.controller.abort(new TurnCancelled('bot removed'))
        await Promise.all(own.map(async ([dispatchId, live]) => {
          await Promise.race([live.settled, sleep(teardownWaitMs + 50)])
          if (workers.has(dispatchId)) log('worker.disposeIncomplete', { dispatchId })
        }))
        // Design 011: the bot's forks go the same way before its bindings (their children are their own).
        await forks.abortBot(botId, 'bot removed')
        // The bot's bindings — one per room (design 003 N2): each in-flight turn ends as cancelled and its child
        // goes through the ladder (the token goes with the child's exit). An idle binding only leaves the table and drops its timer.
        for (const target of [...bindings.values()].filter((binding) => binding.botId === botId)) {
          target.inflight?.abort('bot removed')
          if (target.settled !== undefined) await Promise.race([target.settled, sleep(teardownWaitMs + 50)])
          reportTeardownFailures(botId, (text) => text, await teardown(target))
        }
        cliSections.delete(botId)
      } catch (error) {
        // The port promises "never throws": the orchestrator deleted the bot row first and must not learn a half-deleted bot from here.
        log('backend.disposeBotFailed', { botId, reason: causeOf(error) })
      }
    },

    async disposeRoom(botId, roomId) {
      try {
        // Design 011 (design 004 C3 / 002): the room's forks end with its trunk — a fork outliving its room would deliver into it.
        await forks.abortRoom(botId, roomId, 'session closed')
        const target = bindings.get(sessionKey(botId, roomId))
        if (target === undefined) return
        target.inflight?.abort('session closed')
        if (target.settled !== undefined) await Promise.race([target.settled, sleep(teardownWaitMs + 50)])
        reportTeardownFailures(botId, (text) => text, await teardown(target))
      } catch (error) {
        log('backend.disposeRoomFailed', { botId, roomId, reason: causeOf(error) })
      }
    },
  }
}
