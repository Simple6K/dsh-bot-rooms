/**
 * Process seam shared by the CLI backends (`backends/cli-acp`, `backends/claude-stream-json`):
 * the structural mirror of the dsh subprocess handle, the explicit-env source, the log sink, and
 * the small error helpers. Nothing here spawns or terminates on its own — each adapter owns its
 * teardown ladder (S7-5); only the shapes are shared so both adapters accept the same
 * `ctx.subprocess.spawn`.
 */
import type { Readable, Writable } from 'node:stream'

/** Structural mirror of the dsh subprocess seam (`dsh/packages/subprocess/subprocess/src/types.ts:77-107,169-196`). */
export interface SubprocessOutcomeLike {
  readonly exitCode: number | null
  readonly signal: string | null
}

export interface SubprocessHandleLike {
  readonly stdin: Writable | undefined
  readonly stdout: Readable | undefined
  /** Present iff spawned with `stderr: 'pipe'` (`types.ts:181`); absent for an inherited stderr. */
  readonly stderr?: Readable | undefined
  readonly done: Promise<SubprocessOutcomeLike>
  terminate(): void
  waitForExit(signal?: AbortSignal | undefined): Promise<boolean>
}

export interface SubprocessSpecLike {
  readonly argv: readonly string[]
  readonly cwd: string
  readonly stdio: { readonly stdin: 'pipe'; readonly stdout: 'pipe'; readonly stderr: 'inherit' | 'pipe' }
  readonly graceMs: number
  readonly env?: Readonly<Record<string, string>> | undefined
}

export type SpawnLike = (spec: SubprocessSpecLike) => SubprocessHandleLike

export type Log = (event: string, data: Record<string, unknown>) => void

export type EnvSource = Readonly<Record<string, string>> | (() => Readonly<Record<string, string>>)

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A `void | Promise<void>` port return (design 011 `SessionRecorder`): whether there is something to await. */
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof value === 'object' && value !== null && typeof (value as { then?: unknown }).then === 'function'
}

export function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

export function causeOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

/**
 * Text an agent sent and a human is about to read before deciding (an approval card's command, an
 * ACP error's explanation): C0 / C1 controls go (tab and the two line breaks stay — a card is
 * multi-line), and so do the invisible Unicode format characters — bidi embeddings / overrides /
 * isolates (U+202A–U+202E, U+2066–U+2069) would let a `Bash` command display its tail as its head,
 * zero-width characters and BOM would hide text in it. ZWNJ / ZWJ (U+200C / U+200D) stay: they are
 * how Persian, Indic scripts and emoji sequences are written.
 */
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/gu
export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE, '')
}

/**
 * The whole-token replace every text that can reach the room goes through when the child holds a minted CLI
 * token (design 008 F5): the agent may print the token into a command, a title or a reason, and a cut before
 * the replace would leave a fragment no replace can find. Without a token the text is returned as is.
 */
export function redactor(token: string | undefined): (text: string) => string {
  return (text) => (token === undefined || token.length === 0 ? text : text.split(token).join('[token]'))
}

/**
 * The env of one spawn: the shared explicit env, the identity markers, and — when a registry is
 * wired — a token minted for exactly this process (`host/cli` `CliIdentityRegistry`). A per-spawn
 * token is the only credential the child holds, so it can never speak for another bot (design 3.4
 * `ToolContext.botId` 不可伪造). Without a minted token the env's own token (if any) stays, so a
 * test double can supply one.
 */
/**
 * The subprocess identity a token is bound to. `roomId` names the room of a turn session's child (design 003 N2), so a prompt it raises routes back to that
 * room's session; `turnOpId` names the fork turn a child was opened for (design 011 N6), so its prompt reaches that fork's own queue and not the trunk's
 * — both are what the token stands for, never an env entry.
 */
export interface SpawnIdentity {
  readonly botId: string
  readonly dispatchId: string | undefined
  readonly roomId?: string | undefined
  readonly turnOpId?: string | undefined
}

export function spawnEnvOf(
  base: EnvSource | undefined,
  envNames: { readonly botId: string; readonly dispatchId: string; readonly token: string },
  identity: SpawnIdentity,
  issueToken: ((identity: SpawnIdentity) => string) | undefined,
): { readonly env: Readonly<Record<string, string>>; readonly token: string | undefined } {
  const token = issueToken?.(identity)
  const baseEnv = typeof base === 'function' ? base() : base ?? {}
  return {
    token,
    env: {
      ...baseEnv, [envNames.botId]: identity.botId,
      ...(identity.dispatchId === undefined ? {} : { [envNames.dispatchId]: identity.dispatchId }),
      ...(token === undefined ? {} : { [envNames.token]: token }),
    },
  }
}
