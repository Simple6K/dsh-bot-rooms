/**
 * Transport facade for the client store: URL resolution + JSON + the event stream (design 3.3).
 */
import { eventId } from '../../shared/protocol/events.ts'
import { ROUTES } from '../../shared/protocol/routes.ts'
import { createHttp, type FetchLike, type HttpApi } from './http.ts'
import { openEventStream, type SseMessage } from './sse.ts'
import { resolveRouteUrl, type HostRouteSource } from './url.ts'

export type EventCursor = { readonly epoch: string; readonly seq: number }

export interface EventStreamRequest {
  readonly cursor: EventCursor | undefined
  readonly signal: AbortSignal
  readonly onOpen: () => void
  readonly onEvent: (message: SseMessage) => void
}

export interface Transport {
  readonly http: HttpApi
  /** Reads `/events` until the host closes it or the signal aborts; rejects on connect / read failure. */
  events(request: EventStreamRequest): Promise<void>
}

export interface TransportOptions {
  /** `ctx.betterSidebar`; undefined when the service is absent. */
  readonly routeSource: HostRouteSource | undefined
  /** `document.baseURI`; the fallback resolution base. */
  readonly baseUri: string | undefined
  readonly fetchImpl?: FetchLike | undefined
}

export function createTransport(options: TransportOptions): Transport {
  const resolve = (path: string): string => resolveRouteUrl(path, options.routeSource, options.baseUri)
  return {
    http: createHttp({ resolve, fetchImpl: options.fetchImpl }),
    events: (request) => openEventStream({
      url: resolve(ROUTES.events),
      lastEventId: request.cursor === undefined ? undefined : eventId(request.cursor.epoch, request.cursor.seq),
      signal: request.signal,
      onOpen: request.onOpen,
      onEvent: request.onEvent,
      fetchImpl: options.fetchImpl,
    }),
  }
}
