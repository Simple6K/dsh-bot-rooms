/**
 * `POST /cmd`, `GET /state`, `GET /resource` (design 3.4 `host/api` HTTP row): JSON in, JSON out,
 * `auth:'required'` (the webserver's same-origin cookie, `webserver/src/index.ts:781-794`). A
 * `BotRoomsError` becomes `httpStatusOf(code)` + `{code, message?}`; anything else is a 500
 * `{code:'internal'}` and is logged, never swallowed. The request body is capped (413).
 */
import type { WebRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import { BotRoomsError, errorBody, httpStatusOf } from '../../shared/protocol/errors.ts'
import { ROUTES } from '../../shared/protocol/routes.ts'
import type { ApiService } from './service.ts'

/** Structural subsets of node's IncomingMessage / ServerResponse so handlers run without a socket. */
export interface ApiRequest {
  readonly method?: string | undefined
  readonly url?: string | undefined
  readonly headers: Record<string, string | string[] | undefined>
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown
  on(event: 'end', listener: () => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'aborted', listener: () => void): unknown
}

export interface ApiResponse {
  writeHead(status: number, headers?: Record<string, string>): void
  end(chunk?: string): void
}

export const BODY_MAX_BYTES = 256 * 1024

export function queryOf(url: string | undefined): URLSearchParams {
  return new URL(url ?? '/', 'http://dsh.invalid').searchParams
}

export function readBody(req: ApiRequest, maxBytes = BODY_MAX_BYTES): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const fail = (error: unknown): void => {
      if (done) return
      done = true
      reject(error)
    }
    req.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buffer.length
      // A body over the cap is refused without buffering it all.
      if (size > maxBytes) {
        fail(new BotRoomsError('TextTooLong', `body > ${String(maxBytes)} bytes`))
        return
      }
      chunks.push(buffer)
    })
    req.on('end', () => {
      if (done) return
      done = true
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.trim() === '') {
        resolve(undefined)
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new BotRoomsError('invalidRequest', 'body is not JSON'))
      }
    })
    req.on('error', fail)
    req.on('aborted', () => { fail(new BotRoomsError('invalidRequest', 'request aborted')) })
  })
}

function send(res: ApiResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

/** Maps a thrown error to status + body; unknown errors are logged and reported as `internal`. */
export function failureOf(error: unknown, log: (message: string) => void = () => undefined): { readonly status: number; readonly body: unknown } {
  if (error instanceof BotRoomsError) {
    if (httpStatusOf(error.code) >= 500) log(`${error.code}: ${error.message}`)
    return { status: httpStatusOf(error.code), body: errorBody(error.code, error.message) }
  }
  log(`internal: ${String(error)}`)
  return { status: 500, body: errorBody('internal') }
}

export interface FacadeRoutesDeps {
  readonly service: ApiService
  readonly log?: ((message: string) => void) | undefined
}

type Handler = (req: ApiRequest, res: ApiResponse) => void | Promise<void>

export function registerFacadeRoutes(webServer: Pick<WebServer, 'register'>, deps: FacadeRoutesDeps): () => void {
  const log = deps.log ?? ((message: string) => { console.error(`dsh-bot-rooms: ${message}`) })
  const guarded = (handler: Handler): WebRoute['handler'] => (async (req: ApiRequest, res: ApiResponse) => {
    try {
      await handler(req, res)
    } catch (error) {
      const failure = failureOf(error, log)
      send(res, failure.status, failure.body)
    }
  }) as WebRoute['handler']

  const cmd = guarded(async (req, res) => {
    if (req.method !== 'POST') {
      send(res, 405, errorBody('invalidRequest', 'POST only'))
      return
    }
    const request = deps.service.parseCommand(await readBody(req))
    send(res, 200, { ok: true, commandId: request.command.commandId, result: await deps.service.dispatch(request.command) })
  })
  const state = guarded(async (req, res) => {
    if (req.method !== 'GET') {
      send(res, 405, errorBody('invalidRequest', 'GET only'))
      return
    }
    const roomId = queryOf(req.url).get('roomId') ?? undefined
    if (roomId !== undefined && roomId.trim() === '') throw new BotRoomsError('invalidRequest', 'roomId')
    send(res, 200, deps.service.state(roomId))
  })
  const resource = guarded(async (req, res) => {
    if (req.method !== 'GET') {
      send(res, 405, errorBody('invalidRequest', 'GET only'))
      return
    }
    const params = queryOf(req.url)
    const kind = params.get('kind')
    const id = params.get('id') ?? undefined
    const roomId = params.get('roomId') ?? undefined
    const beforeSeq = params.get('beforeSeq')
    const limit = params.get('limit')
    if (kind === 'post' && roomId !== undefined) {
      const page = await deps.service.resource({
        kind: 'post', roomId,
        ...(beforeSeq === null ? {} : { beforeSeq: Number(beforeSeq) }),
        ...(limit === null ? {} : { limit: Number(limit) }),
      })
      if (page === undefined) throw new BotRoomsError('RoomNotFound', roomId)
      send(res, 200, page)
      return
    }
    if ((kind === 'item' || kind === 'turn' || kind === 'bot' || kind === 'room' || kind === 'dispatch') && id !== undefined) {
      const page = await deps.service.resource({ kind, id })
      if (page === undefined) throw new BotRoomsError('invalidRequest', `${kind} ${id} not found`)
      send(res, 200, page)
      return
    }
    throw new BotRoomsError('invalidRequest', 'kind / id / roomId')
  })

  const disposeCmd = webServer.register({ kind: 'exact', path: ROUTES.cmd, auth: 'required', handler: cmd })
  const disposeState = webServer.register({ kind: 'exact', path: ROUTES.state, auth: 'required', handler: state })
  const disposeResource = webServer.register({ kind: 'exact', path: ROUTES.resource, auth: 'required', handler: resource })
  return () => {
    disposeResource()
    disposeState()
    disposeCmd()
  }
}
