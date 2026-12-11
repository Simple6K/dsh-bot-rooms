/**
 * host/cli (design 3.4 `host/cli` route row, 3.5 tool reach, ADR-13): the local token the ACP
 * subprocess presents, the private file the `bot-rooms` CLI reads it from, the anonymous
 * `POST /dsh-bot-rooms/cli/<verb>` routes guarded by a constant-time token compare and a
 * loopback check, and the verb dispatcher that calls the same Facade the browser does.
 *
 * The token is generated at startup (`randomBytes(32)`), written to `$DSH_HOME/dsh-bot-rooms/cli.json`
 * with mode 0600, injected into children through the explicit subprocess env, and never logged.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { WebRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import { BotRoomsError, httpStatusOf } from '../../shared/protocol/errors.ts'
import { CLI_TOKEN_FILE, CLI_TOKEN_HEADER, parseCliRequest } from '../../shared/protocol/cli.ts'
import { CLI_PREFIX, LOG_PREFIX } from '../../shared/protocol/constants.ts'
import { CLI_VERBS, type CliVerb } from '../../shared/protocol/routes.ts'
import type { BotRoomsApp } from '../app/index.ts'
import { itemToDto } from '../api/dto.ts'
import { readBody, type ApiRequest, type ApiResponse } from '../api/routes.ts'
import { resolveDshHome, type Env } from '../storage/dsh-home.ts'

export const CLI_LOG_PREFIX = `${LOG_PREFIX}cli.`

export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

/**
 * `$DSH_HOME/dsh-bot-rooms/cli.json`. `$DSH_HOME` is `~/.dsh` for every dsh profile (a profile only
 * selects plugins, `dsh/packages/boot/app-boot/src/profile.ts:5`), so two running dsh instances with
 * this plugin share one file: the last to start owns it. Children read the token from the env first.
 */
export function tokenFilePath(env: Env = process.env): string {
  return join(resolveDshHome(env), CLI_TOKEN_FILE)
}

/** Writes the token file with owner-only permissions; an existing file is re-chmodded (mode applies only on create). */
export async function writeTokenFile(path: string, content: { readonly url?: string | undefined; readonly token: string }): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, `${JSON.stringify(content)}\n`, { mode: 0o600 })
  await chmod(path, 0o600)
}

export async function removeTokenFile(path: string): Promise<void> {
  await rm(path, { force: true })
}

/** Constant-time compare over equal-length digests (no length leak, no early exit). */
export function tokenMatches(expected: string, presented: string | string[] | undefined): boolean {
  const value = Array.isArray(presented) ? presented[0] : presented
  if (typeof value !== 'string' || value.length === 0) return false
  return timingSafeEqual(createHash('sha256').update(expected).digest(), createHash('sha256').update(value).digest())
}

export function isLoopback(address: string | undefined): boolean {
  if (address === undefined) return false
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.')
}

/* -------------------------------------------------------------------- verb dispatcher */

export type CliDispatcher = (verb: CliVerb, body: unknown) => Promise<unknown>

export interface CliDispatcherDeps {
  /** undefined when the storage domain did not open → every verb answers `storageUnavailable` (F16). */
  readonly app: BotRoomsApp | undefined
  readonly now?: (() => number) | undefined
}

/** One Facade call per verb; `botId` in the body is the caller (the token holder is the local user, ADR-13). */
export function createCliDispatcher(deps: CliDispatcherDeps): CliDispatcher {
  const now = deps.now ?? (() => Date.now())
  return async (verb, body) => {
    // The body is validated before the storage check so a malformed call is a 400 even when storage is down (F16).
    const request = parseCliRequest(verb, body)
    const app = deps.app
    if (app === undefined) throw new BotRoomsError('storageUnavailable', 'the storage domain did not open')
    const { facade } = app
    switch (request.type) {
      case 'progress':
        await facade.dispatch.progress(request.dispatchId, { at: now(), text: request.text, ...(request.state === undefined ? {} : { state: request.state }) })
        return { dispatchId: request.dispatchId }
      case 'worker-done':
        await facade.dispatch.report(request.dispatchId, { dispatchId: request.dispatchId, subject: request.subject, body: request.body, ...(request.outcome === undefined ? {} : { outcome: request.outcome }) })
        return { dispatchId: request.dispatchId }
      case 'item-update': {
        const actor = { kind: 'bot' as const, botId: request.botId }
        if (request.to !== undefined) {
          await facade.items.transition(request.itemId, request.to, actor, request.note)
        } else if (request.note !== undefined) {
          await facade.items.append(request.itemId, { kind: 'commented', data: { text: request.note }, mail: true }, actor)
        }
        if (request.comment !== undefined) await facade.items.append(request.itemId, { kind: 'commented', data: { text: request.comment }, mail: true }, actor)
        const edited = { ...(request.title === undefined ? {} : { title: request.title }), ...(request.description === undefined ? {} : { description: request.description }) }
        if (Object.keys(edited).length > 0) await facade.items.append(request.itemId, { kind: 'edited', data: edited, mail: true }, actor)
        const record = app.items.recordOf(request.itemId)
        return record === undefined ? { itemId: request.itemId } : itemToDto(record)
      }
      case 'memory-write': {
        // The queue is `(botId, opKey)` idempotent (I13); a call without a key is a fresh write by definition.
        await facade.bots.appendMemory(request.botId, request.delta, request.opKey ?? `cli:${now().toString(36)}:${randomBytes(6).toString('hex')}`)
        return { botId: request.botId }
      }
      case 'item-ask': {
        const postId = await facade.items.ask(request.itemId, request.questions.map((question) => ({ prompt: question.prompt, options: question.options, multi: question.multi, recommended: question.recommended })), { kind: 'bot', botId: request.botId })
        return { itemId: request.itemId, postId }
      }
      case 'handoff-reply':
        await facade.handoff.reply(request.botId, request.handoffId, request.accept, request.reason)
        return { handoffId: request.handoffId }
    }
  }
}

/* -------------------------------------------------------------------- HTTP face */

export interface CliRequest extends ApiRequest {
  readonly socket?: { readonly remoteAddress?: string | undefined } | undefined
}

export interface CliRouteDeps {
  readonly token: string
  readonly dispatch: CliDispatcher
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

function send(res: ApiResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

/**
 * `auth:'anonymous'` (the webserver's Host fence still applies) + `x-bot-rooms-token` + loopback
 * peer. A missing / wrong token is 401 `{code:'badToken'}` and one `cli.auth.fail` log line
 * without the presented value; a non-loopback peer is 403 before the token is even looked at.
 */
export function registerCliRoutes(webServer: Pick<WebServer, 'register'>, deps: CliRouteDeps): () => void {
  const log = deps.log ?? (() => undefined)
  const handler = (verb: CliVerb): WebRoute['handler'] => (async (req: CliRequest, res: ApiResponse) => {
    try {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, code: 'invalidRequest', message: 'POST only' })
        return
      }
      if (!isLoopback(req.socket?.remoteAddress)) {
        log(`${CLI_LOG_PREFIX}auth.fail`, { verb, reason: 'non-loopback peer' })
        send(res, 403, { ok: false, code: 'unauthorized', message: 'local only' })
        return
      }
      if (!tokenMatches(deps.token, req.headers[CLI_TOKEN_HEADER])) {
        log(`${CLI_LOG_PREFIX}auth.fail`, { verb, reason: 'bad token' })
        send(res, 401, { ok: false, code: 'badToken' })
        return
      }
      const result = await deps.dispatch(verb, await readBody(req))
      send(res, 200, { ok: true, result })
    } catch (error) {
      if (error instanceof BotRoomsError) {
        const status = httpStatusOf(error.code)
        if (status >= 500) log(`${CLI_LOG_PREFIX}failed`, { verb, code: error.code, message: error.message })
        send(res, status, { ok: false, code: error.code, message: error.message })
        return
      }
      log(`${CLI_LOG_PREFIX}failed`, { verb, code: 'internal', message: String(error) })
      send(res, 500, { ok: false, code: 'internal', message: 'internal' })
    }
  }) as WebRoute['handler']

  const disposers = CLI_VERBS.map((verb) => webServer.register({ kind: 'exact', path: `${CLI_PREFIX}/${verb}`, auth: 'anonymous', handler: handler(verb) }))
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
