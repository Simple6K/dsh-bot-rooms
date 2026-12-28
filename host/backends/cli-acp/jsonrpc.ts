/**
 * Minimal JSON-RPC 2.0 connection over newline-delimited stdio for ACP (design 3.5 `cli-acp`,
 * A5 F5 / F6a). Hand-written instead of `@agentclientprotocol/sdk` (decision S7-1): the wire
 * shape is the SDK's — `jsonrpc:"2.0"`, numeric ids, one message per line (`ndJsonStream`,
 * `@agentclientprotocol/sdk/dist/acp.js`) — and nothing here depends on a package the dsh
 * installation may not resolve for a linked plugin.
 *
 * Bounded everywhere: in-flight requests ≤ `maxPending`, one line ≤ `maxLineBytes`, pending
 * writes await `drain`. Bad frames (unparseable, non-envelope, response to an unknown id) are
 * counted; `maxConsecutiveBadFrames` in a row without a good frame close the connection (F6a).
 * Handler errors are *not* bad frames: the frame was valid, our processing was not — they go to
 * `onHandlerError` so the adapter can apply its per-minute error budget.
 */
import type { Readable, Writable } from 'node:stream'

export const JSONRPC_VERSION = '2.0'

export class JsonRpcError extends Error {
  readonly code: number
  readonly data: unknown
  constructor(code: number, message: string, data: unknown) {
    super(`JsonRpcError(${String(code)}): ${message}`)
    this.name = 'JsonRpcError'
    this.code = code
    this.data = data
  }
}

/** Every pending request rejects with this when the peer closes or the connection is closed locally. */
export class ConnectionClosed extends Error {
  constructor(message: string, cause?: unknown) {
    super(`ConnectionClosed: ${message}`, cause === undefined ? {} : { cause })
    this.name = 'ConnectionClosed'
  }
}

/** A frame that is not a usable JSON-RPC 2.0 message for this conversation (F6a). */
export class BadFrame extends Error {
  constructor(message: string) {
    super(`BadFrame: ${message}`)
    this.name = 'BadFrame'
  }
}

export interface JsonRpcStreams {
  /** Peer stdout (we read). */
  readonly input: Readable
  /** Peer stdin (we write). */
  readonly output: Writable
}

export interface JsonRpcConnectionOptions {
  /** Codex app-server uses the same line protocol without the JSON-RPC version field. */
  readonly unversioned?: boolean
  readonly streams: JsonRpcStreams
  readonly maxPending?: number | undefined
  readonly maxLineBytes?: number | undefined
  readonly maxConsecutiveBadFrames?: number | undefined
  /** Notification (`method`, no `id`). Errors thrown propagate to `onHandlerError`. */
  readonly onNotification?: ((method: string, params: unknown) => void | Promise<void>) | undefined
  /**
   * Request (`method` + `id`): the resolved value becomes `result`, a thrown value a `-32603` error.
   * Answered off the read loop (≤ `maxPending` at once), so a request that waits for a human never
   * stalls the frames behind it.
   */
  readonly onRequest?: ((method: string, params: unknown) => Promise<unknown> | unknown) | undefined
  readonly onBadFrame?: ((error: BadFrame) => void) | undefined
  readonly onHandlerError?: ((error: unknown) => void) | undefined
  /** Called once when the connection ends (peer closed, bad-frame budget spent, or local `close`). */
  readonly onClose?: ((error: Error | undefined) => void) | undefined
}

interface Pending {
  readonly method: string
  readonly settle: (error: Error | undefined, value?: unknown) => void
  readonly onAbort: () => void
}

export const DEFAULT_MAX_PENDING = 64
export const DEFAULT_MAX_LINE_BYTES = 16 * 1024 * 1024
/** Design F6a: ten consecutive bad frames without a good one → treat as a crash (F5). */
export const DEFAULT_MAX_CONSECUTIVE_BAD_FRAMES = 10

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isErrorShape(value: unknown): value is { code: number; message: string; data?: unknown } {
  return isRecord(value) && typeof value.code === 'number' && typeof value.message === 'string'
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

export class JsonRpcConnection {
  private readonly options: JsonRpcConnectionOptions
  private readonly input: Readable
  private readonly output: Writable
  private readonly maxPending: number
  private readonly maxLineBytes: number
  private readonly maxConsecutiveBadFrames: number
  private readonly pending = new Map<number, Pending>()
  private nextId = 0
  private closed = false
  private closeError: Error | undefined
  private readonly closedPromise: Promise<void>
  private resolveClosed: () => void = () => undefined
  private consecutiveBadFrames = 0
  private badFrames = 0
  /** Peer requests being answered right now (bounded by `maxPending`, like our own in-flight requests). */
  private handling = 0
  private readonly decoder = new TextDecoder()
  private buffer = ''
  /** Bytes of an oversize frame being skipped up to its newline; never dispatched. */
  private skipping = false

  constructor(options: JsonRpcConnectionOptions) {
    this.options = options
    this.input = options.streams.input
    this.output = options.streams.output
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING
    this.maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES
    this.maxConsecutiveBadFrames = options.maxConsecutiveBadFrames ?? DEFAULT_MAX_CONSECUTIVE_BAD_FRAMES
    this.closedPromise = new Promise<void>((resolve) => { this.resolveClosed = resolve })
    void this.readLoop()
  }

  /** Number of in-flight requests (bounded by `maxPending`). */
  get pendingCount(): number {
    return this.pending.size
  }

  /** Total bad frames seen on this connection. */
  get badFrameCount(): number {
    return this.badFrames
  }

  get isClosed(): boolean {
    return this.closed
  }

  /** Resolves once the connection has closed (peer, bad-frame budget, or local `close`). */
  whenClosed(): Promise<void> {
    return this.closedPromise
  }

  request<T = unknown>(method: string, params: unknown, signal?: AbortSignal | undefined): Promise<T> {
    if (this.closed) return Promise.reject(this.closeError ?? new ConnectionClosed('connection closed'))
    if (this.pending.size >= this.maxPending) {
      return Promise.reject(new ConnectionClosed(`too many in-flight requests (${String(this.maxPending)})`))
    }
    this.nextId += 1
    const id = this.nextId
    return new Promise<T>((resolve, reject) => {
      const entry: Pending = {
        method,
        settle: (error, value) => {
          signal?.removeEventListener('abort', entry.onAbort)
          if (error !== undefined) reject(error)
          else resolve(value as T)
        },
        onAbort: () => {
          if (this.pending.delete(id)) reject(new ConnectionClosed(`${method} aborted`))
        },
      }
      this.pending.set(id, entry)
      signal?.addEventListener('abort', entry.onAbort, { once: true })
      this.write({ jsonrpc: JSONRPC_VERSION, id, method, ...(params === undefined ? {} : { params }) })
        .catch((error: unknown) => {
          if (this.pending.delete(id)) {
            signal?.removeEventListener('abort', entry.onAbort)
            reject(toError(error))
          }
        })
    })
  }

  async notify(method: string, params: unknown): Promise<void> {
    if (this.closed) throw this.closeError ?? new ConnectionClosed('connection closed')
    await this.write({ jsonrpc: JSONRPC_VERSION, method, ...(params === undefined ? {} : { params }) })
  }

  /** Local close: pending requests reject, the read loop stops, the peer's stdin ends. */
  close(reason = 'closed by client'): void {
    this.shutdown(new ConnectionClosed(reason))
    this.input.destroy()
    this.output.end()
  }

  /* ------------------------------------------------------------------ internals */

  private shutdown(error: Error): void {
    if (this.closed) return
    this.closed = true
    this.closeError = error
    for (const [id, entry] of [...this.pending]) {
      this.pending.delete(id)
      entry.settle(error)
    }
    try {
      this.options.onClose?.(error)
    } catch (listenerError) {
      console.error(`bot-rooms.cli-acp: onClose listener failed: ${String(listenerError)}`)
    }
    this.resolveClosed()
  }

  private async write(message: Record<string, unknown>): Promise<void> {
    if (this.closed) throw this.closeError ?? new ConnectionClosed('connection closed')
    if (this.options.unversioned) delete message.jsonrpc
    const line = `${JSON.stringify(message)}\n`
    if (this.output.write(line)) return
    await new Promise<void>((resolve, reject) => {
      const settle = (error?: Error): void => {
        this.output.off('drain', onDrain)
        this.output.off('error', onError)
        if (error === undefined) resolve()
        else reject(error)
      }
      const onDrain = (): void => { settle() }
      const onError = (error: Error): void => { settle(error) }
      this.output.once('drain', onDrain)
      this.output.once('error', onError)
    })
  }

  private async dispatch(message: Record<string, unknown>): Promise<void> {
    const hasId = Object.hasOwn(message, 'id')
    if (typeof message.method !== 'string') {
      if (!hasId) throw new BadFrame('message has neither method nor id')
      const id = message.id
      if (typeof id !== 'number') throw new BadFrame(`response id must be a number, got ${JSON.stringify(id)}`)
      const entry = this.pending.get(id)
      if (entry === undefined) throw new BadFrame(`response to unknown request id ${String(id)}`)
      this.pending.delete(id)
      if (Object.hasOwn(message, 'error')) {
        const err = message.error
        if (!isErrorShape(err)) {
          // The request is no longer in pending, so close() cannot reject it for us.
          const failure = new BadFrame('malformed error response')
          entry.settle(failure)
          throw failure
        }
        entry.settle(new JsonRpcError(err.code, err.message, err.data))
      } else {
        entry.settle(undefined, message.result)
      }
      return
    }
    if (!hasId) {
      await this.options.onNotification?.(message.method, message.params)
      return
    }
    const id = message.id
    if (typeof id !== 'number' && typeof id !== 'string') throw new BadFrame(`request id must be number|string, got ${JSON.stringify(id)}`)
    // A peer request is answered on its own timeline — `session/request_permission` waits for a
    // human — so it never holds the read loop: later frames (progress, a second permission request,
    // the response to our own `session/prompt`) keep flowing while it is pending (design 4.4).
    if (this.handling >= this.maxPending) {
      await this.write({ jsonrpc: JSONRPC_VERSION, id, error: { code: -32603, message: `too many concurrent peer requests (${String(this.maxPending)})` } })
      return
    }
    this.handling += 1
    const method = message.method
    const params = message.params
    void (async () => {
      const answer = async (): Promise<void> => {
        try {
          const result = await this.options.onRequest?.(method, params)
          await this.write({ jsonrpc: JSONRPC_VERSION, id, result: result ?? {} })
        } catch (error) {
          const detail = isErrorShape(error) ? error : { code: -32603, message: error instanceof Error ? error.message : String(error) }
          await this.write({ jsonrpc: JSONRPC_VERSION, id, error: { code: detail.code, message: detail.message, ...(Object.hasOwn(detail, 'data') ? { data: detail.data } : {}) } })
        }
      }
      try {
        await answer()
      } catch (writeError) {
        // The peer went away while the request was pending: nothing to answer to any more.
        if (!(writeError instanceof ConnectionClosed)) this.options.onHandlerError?.(writeError)
      } finally {
        this.handling -= 1
      }
    })()
  }

  private countBadFrame(error: BadFrame): void {
    this.badFrames += 1
    this.consecutiveBadFrames += 1
    try {
      this.options.onBadFrame?.(error)
    } catch (listenerError) {
      console.error(`bot-rooms.cli-acp: onBadFrame listener failed: ${String(listenerError)}`)
    }
    if (this.consecutiveBadFrames < this.maxConsecutiveBadFrames) return
    this.shutdown(new ConnectionClosed(`${String(this.consecutiveBadFrames)} consecutive bad frames (F6a): ${error.message}`, error))
    this.input.destroy()
    this.output.end()
  }

  /** One frame: a good frame resets the consecutive-bad counter (F6a); a handler error does not. */
  private async handleLine(line: string): Promise<void> {
    if (line.trim().length === 0) return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (error) {
      this.countBadFrame(new BadFrame(`unparseable JSON: ${error instanceof Error ? error.message : String(error)}`))
      return
    }
    if (!isRecord(parsed) || (parsed.jsonrpc !== JSONRPC_VERSION && !(this.options.unversioned && parsed.jsonrpc === undefined))) {
      this.countBadFrame(new BadFrame('not a JSON-RPC 2.0 envelope'))
      return
    }
    try {
      await this.dispatch(parsed)
      // Only a frame we actually handled clears the streak (F6a 「成功一帧清零」).
      this.consecutiveBadFrames = 0
    } catch (error) {
      if (error instanceof BadFrame) {
        // Parsed, but not a usable message for this conversation: the streak goes on.
        this.countBadFrame(error)
        return
      }
      // The frame was valid; our processing failed. Not a bad frame — the sink decides.
      this.consecutiveBadFrames = 0
      try {
        this.options.onHandlerError?.(error)
      } catch (listenerError) {
        console.error(`bot-rooms.cli-acp: onHandlerError listener failed: ${String(listenerError)}`)
      }
    }
  }

  private async consume(final: boolean): Promise<void> {
    for (;;) {
      const newline = this.buffer.indexOf('\n')
      if (newline === -1) break
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      if (this.skipping) {
        // The dropped oversize frame ends here; the next line is a fresh frame.
        this.skipping = false
        continue
      }
      await this.handleLine(line)
      if (this.closed) return
    }
    if (!this.skipping && this.buffer.length > this.maxLineBytes) {
      // An oversize frame cannot be a message we can act on: count it once and drop its bytes.
      this.skipping = true
      this.countBadFrame(new BadFrame(`frame exceeds ${String(this.maxLineBytes)} bytes`))
      return
    }
    if (final && !this.skipping && this.buffer.length > 0) await this.handleLine(this.buffer)
  }

  private async readLoop(): Promise<void> {
    const { input } = this
    try {
      for await (const chunk of input) {
        if (this.closed) return
        this.buffer += this.decoder.decode(chunk as Buffer, { stream: true })
        await this.consume(false)
        if (this.closed) return
      }
      this.buffer += this.decoder.decode()
      await this.consume(true)
    } catch (error) {
      this.shutdown(toError(error))
      return
    }
    this.shutdown(new ConnectionClosed('peer closed the stream'))
  }
}
