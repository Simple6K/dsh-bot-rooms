/**
 * Browser side of the `/events` stream (design 3.4 SSE row, F19, Q2). A `fetch` streaming body is
 * used instead of `EventSource` so the status code is visible (401 / 503 → F21 "未登录") and
 * `Last-Event-ID` is set explicitly from the store cursor on every (re)connect. The parser is the
 * WHATWG text/event-stream line algorithm, isolated so it runs under node:test.
 */
import type { ErrorCode } from '../../shared/protocol/errors.ts'
import { isErrorCode } from '../../shared/protocol/errors.ts'
import { TransportError, type FetchLike } from './http.ts'

export interface SseMessage {
  /** `event:` field; `'message'` when the frame omitted it. */
  readonly event: string
  /** `data:` lines joined with `\n`. */
  readonly data: string
  /** `id:` field of the frame, if any. */
  readonly id: string | undefined
}

/** Incremental text/event-stream parser (WHATWG HTML "Event streams" dispatch steps). */
export class SseParser {
  private buffer = ''
  private data: string[] = []
  private eventType: string | undefined
  private lastId: string | undefined

  /** Feeds decoded text; returns every complete frame in order. */
  push(chunk: string): SseMessage[] {
    this.buffer += chunk
    const out: SseMessage[] = []
    for (;;) {
      const lineEnd = this.nextLineEnd()
      if (lineEnd === undefined) break
      const line = this.buffer.slice(0, lineEnd.cut)
      this.buffer = this.buffer.slice(lineEnd.next)
      const message = this.line(line)
      if (message !== undefined) out.push(message)
    }
    return out
  }

  /** Flushes a frame left unterminated by a final blank line (server closed mid-stream). */
  end(): SseMessage[] {
    const out: SseMessage[] = []
    if (this.buffer !== '') {
      const message = this.line(this.buffer)
      this.buffer = ''
      if (message !== undefined) out.push(message)
    }
    const last = this.dispatch()
    if (last !== undefined) out.push(last)
    return out
  }

  private nextLineEnd(): { cut: number; next: number } | undefined {
    const { buffer } = this
    for (let i = 0; i < buffer.length; i += 1) {
      const c = buffer[i]
      if (c === '\n') return { cut: i, next: i + 1 }
      if (c === '\r') {
        // A trailing CR may be the first half of CRLF: wait for the next chunk.
        if (i + 1 === buffer.length) return undefined
        return { cut: i, next: buffer[i + 1] === '\n' ? i + 2 : i + 1 }
      }
    }
    return undefined
  }

  private line(text: string): SseMessage | undefined {
    if (text === '') return this.dispatch()
    if (text.startsWith(':')) return undefined
    const colon = text.indexOf(':')
    const field = colon < 0 ? text : text.slice(0, colon)
    let value = colon < 0 ? '' : text.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') this.data.push(value)
    else if (field === 'event') this.eventType = value
    else if (field === 'id' && !value.includes('\u0000')) this.lastId = value
    return undefined
  }

  private dispatch(): SseMessage | undefined {
    if (this.data.length === 0 && this.eventType === undefined) return undefined
    const message: SseMessage = { event: this.eventType ?? 'message', data: this.data.join('\n'), id: this.lastId }
    this.data = []
    this.eventType = undefined
    return message
  }
}

export interface EventStreamOptions {
  readonly url: string
  readonly lastEventId: string | undefined
  readonly signal: AbortSignal
  readonly onEvent: (message: SseMessage) => void
  /** Called once the response headers arrived with 2xx. */
  readonly onOpen?: (() => void) | undefined
  readonly fetchImpl?: FetchLike | undefined
}

/**
 * Reads the stream until the server closes it or `signal` aborts (resolves), or the connect /
 * read fails (rejects with `TransportError`). Reconnection is the caller's loop (F19).
 */
export async function openEventStream(options: EventStreamOptions): Promise<void> {
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
  const headers: Record<string, string> = { Accept: 'text/event-stream' }
  if (options.lastEventId !== undefined) headers['Last-Event-ID'] = options.lastEventId
  let response: Response
  try {
    response = await fetchImpl(options.url, { method: 'GET', headers, credentials: 'include', signal: options.signal })
  } catch (error) {
    if (options.signal.aborted) return
    throw new TransportError(0, undefined, `event stream connect failed: ${String(error)}`)
  }
  if (!response.ok) {
    // Drain the error body so the socket is released before the reconnect delay.
    let code: ErrorCode | undefined
    try {
      const body: unknown = await response.json()
      code = typeof body === 'object' && body !== null && isErrorCode((body as { code?: unknown }).code)
        ? (body as { code: ErrorCode }).code
        : undefined
    } catch {
      code = undefined
    }
    // 401 / 503 here is F21: the cookie is gone or the host has no authenticator.
    throw new TransportError(response.status, code)
  }
  if (response.body === null) throw new TransportError(response.status, undefined, 'event stream has no body')
  options.onOpen?.()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const parser = new SseParser()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      for (const message of parser.push(decoder.decode(value, { stream: true }))) options.onEvent(message)
    }
    for (const message of parser.end()) options.onEvent(message)
  } catch (error) {
    if (options.signal.aborted) return
    throw new TransportError(0, undefined, `event stream read failed: ${String(error)}`)
  } finally {
    reader.releaseLock()
  }
}