/**
 * Design 011 §4.2 ③, the stream-json column: a fork turn is a second print-mode child of the trunk's session — `--resume <trunk id>
 * --fork-session` copies the transcript so far into a new session (verified on a real ccb-dev 2.7.1, `DECISIONS.md` I2 / design 011 §1).
 * A real ccb-dev 2.7.1 fork child (probes 2026-12-24) prints no `system/init` until the first stdin message: a healthy child stays silent,
 * a refused one (session in another cwd, unknown id) prints an error `result` frame and exits 1 within ~2 s, also with no stdin message.
 * So `open` races three things: the init frame (CLIs that print one early; its id lands on the fork binding), the child's exit (refusal
 * or crash → retryable `BackendOpenError`, L2 — before `markDelivered`, so the turn goes back to the FIFO and never fails), and the quiet
 * window `forkHandshakeMs` (longer than the refusal exit: still alive past it = reading stdin, accept; the init id is captured on the fork
 * binding after `deliver` writes the message). The fork's session id lives on its own binding only (N4): `onSession` is never called for
 * it, or the row would lose the trunk's resume id.
 *
 * The child is the fork's for exactly one turn (F1): `deliver` writes the message and returns the reply; `cancel` — also before any
 * `deliver` (L9) — ends the child; and the table here is what `disposeRoom` / `disposeBot` / `dispose` abort before the trunk goes.
 */
import { causeOf } from '../process.ts'
import type { Log } from '../process.ts'
import { sessionKey } from '../session-key.ts'
import {
  BackendOpenError, TurnCancelled, TurnFailed,
  type BackendSession, type BackendSink, type TurnInput, type TurnOutput,
} from '../../ports.ts'
import type { Binding, ChildRun } from './index.ts'

/** What `index.ts` hands over: the closures of its own child lifecycle and the trunk table, so this file touches nothing else of its scope. */
export interface ForkInternals {
  readonly log: Log
  /** The trunk bindings by session key: `forkReady` reads the trunk's resume id off its binding. */
  readonly bindings: ReadonlyMap<string, Binding>
  readonly knownSession: ((botId: string, roomId: string | undefined) => string | undefined) | undefined
  /** `index.ts` `startChild` with `fork = true`: spawn, read, verdict, release. */
  readonly startChild: (target: Binding, operationId: string, roomId: string | undefined, resumeId: string | undefined, controller: AbortController, fork: boolean) => Promise<ChildRun>
  /** The persona of one child (`--append-system-prompt`), read per spawn like the trunk's. */
  readonly personaOf: (target: Binding) => Promise<string>
  /** F18: the reply becomes probe-readable, bounded like the trunk's. */
  readonly remember: (operationId: string, text: string) => void
  readonly sleep: (ms: number) => Promise<void>
  /** How long a cancel may wait for a gone child (the same bound as the trunk's teardown). */
  readonly teardownWaitMs: number
  /** How long `open` stays quiet before accepting a child that has not exited (a real ccb-dev fork prints no init until the stdin message — `forkHandshakeMs`). */
  readonly forkHandshakeMs: number
  readonly isUnloaded: () => boolean
}

export interface ForkSessions {
  /** F7: the kind forks (`--fork-session`); `false` only for a binding already disposed — the permanent half, synchronous, never throws. */
  canFork(botId: string, roomId: string | undefined): boolean
  /** L1: the trunk binding exists and holds a resume id (its first init frame landed) — the transient half, never throws. */
  forkReady(botId: string, roomId: string | undefined): boolean
  /** The fork of one turn: spawned here, its handshake (init / exit / quiet window) awaited, its child left for `deliver`. */
  open(trunk: Binding, sink: BackendSink, turnOpId: string): Promise<BackendSession>
  /** The binding a fork turn runs on (its prompts queue and sink), for the `prompt` verb's routing (N6). */
  bindingOf(turnOpId: string): Binding | undefined
  abortBot(botId: string, cause: string): Promise<void>
  abortRoom(botId: string, roomId: string, cause: string): Promise<void>
  abortAll(cause: string): Promise<void>
}

interface ForkLive {
  readonly botId: string
  readonly roomId: string | undefined
  readonly turnOpId: string
  readonly target: Binding
  readonly controller: AbortController
  /** Settles when the child is gone and its channel removed (the run's `done`), whichever way it ended. */
  readonly settled: Promise<void>
}

type HandshakeOutcome = { readonly kind: 'init' } | { readonly kind: 'quiet' } | { readonly kind: 'exited'; readonly reason: string }

/**
 * The first of three settles `open`: an init frame (`ChildRun.init` resolves to an id), the child's exit (`run.done` settles before any
 * init — a refusal or crash), or the quiet window `forkHandshakeMs` (a real ccb-dev fork child prints no init until the first stdin
 * message, so past the refusal window a live child is accepted). The timer is cleared whenever another outcome wins: a plain `sleep`
 * race cannot be cancelled and left one ref'd 30 s Timeout behind per successful fork for the life of the plugin.
 */
function forkHandshake(run: ChildRun, ms: number): Promise<HandshakeOutcome> {
  return new Promise((resolve) => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (outcome: HandshakeOutcome): void => {
      if (done) return
      done = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(outcome)
    }
    timer = setTimeout(() => { finish({ kind: 'quiet' }) }, ms)
    void run.init.then((forkId) => { if (forkId !== undefined) finish({ kind: 'init' }) })
    // `done` rejects on a refusal (the stderr tail is the reason; a CLI printing an error `result` frame carries it in the error).
    void run.done.then(
      () => { finish({ kind: 'exited', reason: run.stderrTail() || 'the child exited without an init frame' }) },
      (error: unknown) => { finish({ kind: 'exited', reason: run.stderrTail() || causeOf(error) || 'the child exited without an init frame' }) },
    )
  })
}

export function createForkSessions(internals: ForkInternals): ForkSessions {
  /** Live forks by turn: one per fork turn, gone when its child is. */
  const forks = new Map<string, ForkLive>()

  const trunkOf = (botId: string, roomId: string | undefined): Binding | undefined => internals.bindings.get(sessionKey(botId, roomId))
  // Split on purpose (分歧三): a trunk without a resume id yet is not "unsupported" — it is not ready, which the room
  // reads as the neutral `trunk-busy` until `onSession` lands the id and the scheduler judges again.
  const canFork = (botId: string, roomId: string | undefined): boolean => {
    const trunk = trunkOf(botId, roomId)
    return trunk === undefined || !trunk.disposed
  }
  const forkReady = (botId: string, roomId: string | undefined): boolean => {
    const trunk = trunkOf(botId, roomId)
    return trunk !== undefined && !trunk.disposed && (trunk.sessionId ?? internals.knownSession?.(botId, roomId)) !== undefined
  }

  async function open(trunk: Binding, sink: BackendSink, turnOpId: string): Promise<BackendSession> {
    const botId = trunk.botId
    const resumeId = trunk.sessionId ?? internals.knownSession?.(botId, trunk.roomId)
    if (resumeId === undefined) throw new BackendOpenError('config', false, `bot ${botId} has no ${trunk.kind} session id to fork in room ${trunk.roomId ?? '(none)'}`)
    const controller = new AbortController()
    const settled = Promise.withResolvers<void>()
    // The trunk's identity and cwd (N5), its own sink, prompts and child; the id its init reports lands here only (N4).
    // No session id until the fork's own init lands: a real ccb-dev fork prints no init until the stdin message, so the
    // message must not carry the trunk's id (the child already runs on its new id); the late init sets it on this binding.
    const target: Binding = {
      ...trunk, sink, persona: '', lastSawInit: false, sessionId: undefined,
      inflight: controller, settled: settled.promise, child: undefined, idleTimer: undefined, disposed: false, operationId: undefined, prompts: undefined,
    }
    const entry: ForkLive = { botId, roomId: trunk.roomId, turnOpId, target, controller, settled: settled.promise }
    // On the table before the first await: a dispose that crosses the open finds the controller and ends the child once it exists.
    forks.set(turnOpId, entry)
    try {
      target.persona = await internals.personaOf(target)
      const run = await internals.startChild(target, turnOpId, trunk.roomId, resumeId, controller, true)
      void run.done.then(() => {
        forks.delete(turnOpId)
        settled.resolve()
      }, () => {
        forks.delete(turnOpId)
        settled.resolve()
      })
      const outcome = await forkHandshake(run, internals.forkHandshakeMs)
      if (outcome.kind === 'exited') {
        // The child ended before any init and before any message (a refusal: exit 1 on a transcript lock / unknown id, printing an error
        // result frame; or a crash): its token and channel went with it (`run.done` settles after their release). Retryable: the next
        // fork of another turn may well take (N11 marks the turn, L2 keeps it from failing and from spending an attempt).
        const refusal = `--fork-session of session ${resumeId} ended before any init frame: ${outcome.reason}`
        throw new BackendOpenError('protocol', true, refusal)
      }
      internals.log('backend.fork', { botId, roomId: trunk.roomId, turnOpId, resumed: resumeId })
      return sessionOf(entry, run)
    } catch (error) {
      forks.delete(turnOpId)
      throw error
    }
  }

  function sessionOf(entry: ForkLive, run: ChildRun): BackendSession {
    const { target, controller } = entry
    return {
      async deliver(turn: TurnInput, signal: AbortSignal): Promise<TurnOutput> {
        const onLinked = (): void => { controller.abort(signal.reason) }
        signal.addEventListener('abort', onLinked, { once: true })
        if (signal.aborted) onLinked()
        try {
          if (internals.isUnloaded()) throw new TurnFailed(`the ${target.kind} backend is disposed`)
          if (controller.signal.aborted) throw new TurnCancelled(causeOf(controller.signal.reason))
          // L24 / 分歧七: the transcript the fork inherited includes the trunk's in-progress turn; the turn body's fork preamble (S5) tells it
          // to answer this request only. The message names the fork's own id when its init landed early; a late init arrives only
          // after this write, so that first message names no session id (the child was spawned with `--resume <trunk>`).
          run.send(turn.body, target.sessionId)
          const text = await run.done
          internals.remember(turn.operationId, text)
          return { text }
        } finally {
          signal.removeEventListener('abort', onLinked)
        }
      },
      async cancel(cause) {
        controller.abort(cause)
        await Promise.race([entry.settled, internals.sleep(internals.teardownWaitMs + 50)])
      },
    }
  }

  /** Ends every fork that matches (their children through the run's own abort path) and waits for each, bounded like the trunk's teardown. */
  const abortWhere = async (matches: (entry: ForkLive) => boolean, cause: string): Promise<void> => {
    const own = [...forks.values()].filter(matches)
    for (const entry of own) entry.controller.abort(cause)
    await Promise.all(own.map((entry) => Promise.race([entry.settled, internals.sleep(internals.teardownWaitMs + 50)])))
  }

  return {
    canFork,
    forkReady,
    open,
    bindingOf: (turnOpId) => forks.get(turnOpId)?.target,
    abortBot: (botId, cause) => abortWhere((entry) => entry.botId === botId, cause),
    abortRoom: (botId, roomId, cause) => abortWhere((entry) => entry.botId === botId && entry.roomId === roomId, cause),
    abortAll: (cause) => abortWhere(() => true, cause),
  }
}
