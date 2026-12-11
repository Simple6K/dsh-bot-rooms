/**
 * JSON commands and reads against `host/api` (design 3.4 HTTP rows, F21, F22). Every request
 * carries the same-origin cookie (`credentials:'include'`, dsh file-upload precedent
 * packages/client/file-upload/src/client/runtime.ts:134-140); the host authenticates with
 * `auth:'required'` (webserver/src/index.ts:124,781). Non-2xx bodies are `{code, message?}`.
 */
import { z } from 'zod'
import type { ErrorCode } from '../../shared/protocol/errors.ts'
import { isErrorCode } from '../../shared/protocol/errors.ts'
import { resourceUrl, stateUrl } from '../../shared/protocol/routes.ts'
import type { ResourceQuery } from '../../shared/protocol/routes.ts'
import type { CommandDto, CommandResponse } from '../../shared/protocol/commands.ts'
import { CommandResponseSchema } from '../../shared/protocol/commands.ts'
import type { PingDto, ResourcePage, StateDto } from '../../shared/protocol/dto.ts'
import { PingDtoSchema, ResourcePageSchema, StateDtoSchema } from '../../shared/protocol/dto.ts'
import { ROUTES } from '../../shared/protocol/routes.ts'

/** A failed exchange: `status` is the HTTP status (0 = network / decode failure), `code` the host's error code. */
export class TransportError extends Error {
  readonly status: number
  readonly code: ErrorCode | undefined
  constructor(status: number, code: ErrorCode | undefined, message?: string) {
    super(message ?? (code === undefined ? `HTTP ${String(status)}` : `${code} (HTTP ${String(status)})`))
    this.name = 'TransportError'
    this.status = status
    this.code = code
  }
}

export interface HttpOptions {
  readonly resolve: (path: string) => string
  readonly fetchImpl?: FetchLike | undefined
}

export interface HttpApi {
  ping(): Promise<PingDto>
  /** Without `roomId`: the global snapshot (bots + room summaries) the left rail needs before a room is picked. */
  state(roomId?: string): Promise<StateDto>
  resource(query: ResourceQuery): Promise<ResourcePage>
  command(command: CommandDto): Promise<CommandResponse>
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/** `{code, message?}` of a non-2xx body (design 3.4 HTTP row); an empty or plain-text body yields `{}`. */
async function readErrorBody(response: Response): Promise<{ code: ErrorCode | undefined; message: string | undefined }> {
  try {
    const text = await response.text()
    if (text === '') return { code: undefined, message: undefined }
    const body: unknown = JSON.parse(text)
    if (typeof body !== 'object' || body === null) return { code: undefined, message: undefined }
    const code = isErrorCode((body as { code?: unknown }).code) ? (body as { code: ErrorCode }).code : undefined
    const message = typeof (body as { message?: unknown }).message === 'string' ? (body as { message: string }).message : undefined
    return { code, message }
  } catch {
    return { code: undefined, message: undefined }
  }
}

/** One JSON exchange with the shared cookie and the `{code}` error envelope. */
export async function requestJson<T>(fetchImpl: FetchLike, url: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetchImpl(url, { ...init, credentials: 'include', headers: { Accept: 'application/json', ...(init.headers ?? {}) } })
  } catch (error) {
    throw new TransportError(0, undefined, `network error: ${String(error)}`)
  }
  if (!response.ok) {
    const body = await readErrorBody(response)
    throw new TransportError(response.status, body.code, body.message)
  }
  let json: unknown
  try {
    json = await response.json()
  } catch (error) {
    throw new TransportError(0, undefined, `malformed JSON body: ${String(error)}`)
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) {
    throw new TransportError(response.status, 'invalidRequest', `response failed schema validation: ${parsed.error.message}`)
  }
  return parsed.data
}

export function createHttp(options: HttpOptions): HttpApi {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init))
  const url = (path: string): string => options.resolve(path)
  return {
    ping: () => requestJson(fetchImpl, url(ROUTES.ping), PingDtoSchema),
    state: (roomId) => requestJson(fetchImpl, url(roomId === undefined ? ROUTES.state : stateUrl({ roomId })), StateDtoSchema),
    resource: (query) => requestJson(fetchImpl, url(resourceUrl(query)), ResourcePageSchema),
    command: (command) => requestJson(fetchImpl, url(ROUTES.cmd), CommandResponseSchema, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command }),
    }),
  }
}
