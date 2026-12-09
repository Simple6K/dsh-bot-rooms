/**
 * HTTP face of the event bus (design 3.4 `host/api` rows, 4.2, 4.4 SSE row, F19/F20/F30).
 * `GET /events` is a text/event-stream: the cursor comes from `Last-Event-ID`, a stale cursor gets
 * an immediate `resync`, and `res.write() === false` pauses the pump until `drain` (backpressure —
 * never a resync condition). Auth is the webserver default `required`: same-origin HttpOnly cookie.
 */
import type { WebRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import { PACKAGE_NAME, SSE_PING_INTERVAL_MS } from '../../shared/protocol/constants.ts'
import type { PingDto } from '../../shared/protocol/dto.ts'
import { sseFrame, type PingEventDto, type ResyncEventDto } from '../../shared/protocol/events.ts'
import { ROUTES } from '../../shared/protocol/routes.ts'
import { judgeCursor, type EventBus } from './eventBus.ts'

/** Structural subsets of node's IncomingMessage / ServerResponse so the stream runs without a socket. */
export interface SseRequest {
  readonly method?: string | undefined
  readonly headers: Record<string, string | string[] | undefined>
}

export interface SseResponse {
  writeHead(status: number, headers?: Record<string, string>): void
  write(chunk: string): boolean
  end(chunk?: string): void
  on(event: 'close' | 'drain' | 'error', listener: (...args: unknown[]) => void): unknown
  off(event: 'close' | 'drain' | 'error', listener: (...args: unknown[]) => void): unknown
}

export interface SseTimers {
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

const defaultTimers: SseTimers = {
  // unref: a lingering keep-alive must not keep a host (or a test process) alive on its own.
  setInterval: (callback, ms) => {
    const handle = setInterval(callback, ms)
    handle.unref()
    return handle
  },
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
}

export interface SseHandlerOptions {
  readonly bus: EventBus
  /** 0 disables keep-alive frames. */
  readonly pingIntervalMs?: number | undefined
  readonly now?: (() => number) | undefined
  readonly timers?: SseTimers | undefined
  /** Events handed to the socket per pump before the drain/resume cycle decides. */
  readonly drainBatch?: number | undefined
}

const HEADERS: Record<string, string> = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
}

/** Keep-alive and resync frames carry no `id:` so `Last-Event-ID` always names the last change event. */
function controlFrame(event: PingEventDto | ResyncEventDto): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

function lastEventIdOf(headers: SseRequest['headers']): string | undefined {
  const value = headers['last-event-id']
  if (Array.isArray(value)) return value[0]
  return value
}

/** Serves one `/events` connection; returns when the response is closed or the method is refused. */
export function sseHandler(req: SseRequest, res: SseResponse, options: SseHandlerOptions): void {
  if (req.method !== undefined && req.method !== 'GET') {
    res.writeHead(405, { Allow: 'GET', 'Cache-Control': 'no-store' })
    res.end()
    return
  }
  const { bus } = options
  const timers = options.timers ?? defaultTimers
  const now = options.now ?? (() => Date.now())
  const batch = options.drainBatch ?? 64
  const pingIntervalMs = options.pingIntervalMs ?? SSE_PING_INTERVAL_MS

  const verdict = judgeCursor({
    lastEventId: lastEventIdOf(req.headers), epoch: bus.epoch, oldest: bus.oldest, latest: bus.latest,
  })
  res.writeHead(200, HEADERS)
  let cursor = bus.latest
  let closed = false
  let paused = false
  res.write(': connected\n\n')

  const write = (frame: string): void => {
    if (closed) return
    if (!res.write(frame)) paused = true
  }
  const sendResync = (): void => {
    cursor = bus.latest
    write(controlFrame({ type: 'resync', epoch: bus.epoch, seq: cursor }))
  }
  const pump = (): void => {
    if (closed || paused) return
    // F20: the ring overwrote events this connection never wrote (e.g. while paused) → resync, stay open.
    if (bus.count > 0 && cursor < bus.oldest - 1) {
      sendResync()
      return
    }
    for (const event of bus.drain(cursor, batch)) {
      cursor = event.seq
      write(sseFrame(event))
      if (paused) return
    }
  }
  const onDrain = (): void => {
    paused = false
    pump()
  }
  const onClose = (): void => {
    if (closed) return
    closed = true
    timers.clearInterval(timer)
    res.off('drain', onDrain)
    res.off('close', onClose)
    res.off('error', onClose)
    unsubscribeBus()
    unsubscribeFault()
  }
  const onFault = (error: unknown): void => {
    // F30: delivery failed somewhere → every connection refetches; never rethrow at the emitter.
    console.error(`${PACKAGE_NAME}: event bus fault, asking clients to resync: ${String(error)}`)
    sendResync()
  }
  const unsubscribeBus = bus.subscribe(pump)
  const unsubscribeFault = bus.onFault(onFault)
  res.on('drain', onDrain)
  res.on('close', onClose)
  res.on('error', onClose)
  const timer = pingIntervalMs > 0
    ? timers.setInterval(() => write(controlFrame({ type: 'ping', epoch: bus.epoch, seq: cursor, at: now() })), pingIntervalMs)
    : undefined

  if (verdict.kind === 'resync') sendResync()
  else cursor = verdict.after
  pump()
}

export interface ApiRoutesDeps {
  readonly bus: EventBus
  /** JSON body of `GET /ping`; the default reports the package version and the current epoch. */
  readonly ping?: (() => PingDto) | undefined
  readonly sse?: Omit<SseHandlerOptions, 'bus'> | undefined
}

function pingHandler(ping: () => PingDto): (req: SseRequest, res: SseResponse) => void {
  return (req, res) => {
    if (req.method !== undefined && req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(ping()))
  }
}

/** Registers `GET /ping` and `GET /events` (both `auth:'required'`); duplicate paths throw (webserver/src/index.ts:514-527). */
export function registerApiRoutes(webServer: Pick<WebServer, 'register'>, deps: ApiRoutesDeps): () => void {
  const ping = deps.ping ?? ((): PingDto => ({ ok: true, version: process.env.BOT_ROOMS_VERSION ?? 'dev', epoch: deps.bus.epoch }))
  const disposePing = webServer.register({
    kind: 'exact', path: ROUTES.ping, auth: 'required', handler: pingHandler(ping) as WebRoute['handler'],
  })
  const disposeEvents = webServer.register({
    kind: 'exact', path: ROUTES.events, auth: 'required',
    handler: ((req: SseRequest, res: SseResponse) => sseHandler(req, res, { ...deps.sse, bus: deps.bus })) as WebRoute['handler'],
  })
  return () => {
    disposeEvents()
    disposePing()
  }
}
