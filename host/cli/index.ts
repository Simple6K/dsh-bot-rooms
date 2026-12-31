/**
 * host/cli (design 3.4 `host/cli` route row, 3.5 tool reach, ADR-13): the local token the ACP
 * subprocess presents, the private file the `bot-rooms` CLI reads it from, the anonymous
 * `POST /dsh-bot-rooms/cli/<verb>` routes guarded by a constant-time token compare and a
 * loopback check, and the verb dispatcher that calls the same Facade the browser does.
 *
 * The global token is generated at startup (`randomBytes(32)`), written to `$DSH_HOME/dsh-bot-rooms/cli.json`
 * with mode 0600 for the local user at a terminal, and never logged. An ACP subprocess never sees
 * it: each spawn gets its own token (`createCliIdentityRegistry`, in memory only, bound to the bot
 * session or worker dispatch it was spawned for) through the explicit subprocess env, and the route
 * resolves that token to the identity the body must agree with.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { WebRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import { BotRoomsError, httpStatusOf } from '../../shared/protocol/errors.ts'
import { roundOf } from '../../shared/domain/dispatch-lineage.ts'
import { CLI_TOKEN_FILE, CLI_TOKEN_HEADER, parseCliRequest, type CliPromptReply } from '../../shared/protocol/cli.ts'
import { CLI_PREFIX, LOG_PREFIX } from '../../shared/protocol/constants.ts'
import { CLI_MCP_ROUTE, CLI_VERBS, type CliVerb } from '../../shared/protocol/routes.ts'
import type { Room } from '../../shared/domain/types.ts'
import type { RoomsFacade } from '../facade.ts'
import type { BotRoomsApp } from '../app/index.ts'
import { WorktreeFailed } from '../ports.ts'
import { adoptBoundItemOnAdd, bindingOf } from '../items/binding.ts'
import { itemToDto } from '../api/dto.ts'
import { readBody, type ApiRequest, type ApiResponse } from '../api/routes.ts'
import { resolveDshHome, type Env } from '../storage/dsh-home.ts'
import { createMcpRouteHandler, type McpQuestionHandler } from './mcp.ts'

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

/* -------------------------------------------------------------------- caller identity */

/**
 * Who a CLI caller is. A subprocess token is bound to one bot session or one worker dispatch at
 * spawn time; the route resolves the token to this and the body may only agree with it (design 3.4
 * `ToolContext.botId` 不可伪造). The global token in `cli.json` resolves to `undefined`: its holder
 * is the local user at a terminal (ADR-13), whose body identity is taken as given.
 */
export interface CliIdentity {
  readonly botId: string
  /** Set for a worker process; a bot session has none and may not use the worker verbs. */
  readonly dispatchId: string | undefined
  /** The room of a turn session's process (design 003 N2): its prompt requests route back to that room's session. */
  readonly roomId?: string | undefined
  /** Design 011 N6: the fork turn a process was opened for — its prompt requests reach that fork's own queue, never the trunk's. */
  readonly turnOpId?: string | undefined
}

export interface CliIdentityRegistry {
  /** Mints a fresh token for one subprocess and remembers who it belongs to. */
  issue(identity: CliIdentity): string
  /** The identity behind a token; undefined for an unknown or revoked one. */
  resolve(token: string): CliIdentity | undefined
  revoke(token: string): void
  readonly size: number
}

/** At most this many live subprocess tokens (30 bots + 8 workers + headroom); the oldest is evicted past it. */
export const CLI_IDENTITIES_MAX = 128

/** In-memory only: a token never reaches disk, a log line, or another subprocess. */
export function createCliIdentityRegistry(max = CLI_IDENTITIES_MAX): CliIdentityRegistry {
  const tokens = new Map<string, CliIdentity>()
  return {
    issue(identity) {
      const token = generateToken()
      while (tokens.size >= max) {
        const oldest = tokens.keys().next().value
        if (oldest === undefined) break
        tokens.delete(oldest)
      }
      tokens.set(token, identity)
      return token
    },
    resolve: (token) => tokens.get(token),
    revoke: (token) => { tokens.delete(token) },
    get size() { return tokens.size },
  }
}

/* -------------------------------------------------------------------- verb dispatcher */

export type CliDispatcher = (verb: CliVerb, body: unknown, identity?: CliIdentity | undefined) => Promise<unknown>

export interface CliDispatcherDeps {
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
  /** undefined when the storage domain did not open → every verb answers `storageUnavailable` (F16). */
  readonly app: BotRoomsApp | undefined
  /**
   * S2: the `prompt` verb's route into the stream-json backend of `botId` (the token's identity):
   * the pending turn raises the request on its sink and the Promise settles with the room's decision.
   * A worker token (bound to a dispatch) names its dispatch in `request.dispatchId`: the backend then routes to
   * the worker's running child (a question is denied, a permission request becomes a card on the dispatch).
   * Design 011 N6: a fork child's token names its turn in `request.turnOpId`, and the backend routes to that fork's queue.
   * Absent → the verb answers `BackendUnavailable` (no external CLI backend is running).
   */
  readonly prompt?: ((botId: string, request: { readonly toolName: string; readonly input: Readonly<Record<string, unknown>>; readonly toolUseId: string | undefined; readonly dispatchId: string | undefined; readonly roomId: string | undefined; readonly turnOpId: string | undefined }) => Promise<CliPromptReply>) | undefined
  readonly now?: (() => number) | undefined
}

/**
 * The turn body names the room, not its id: an exact name that matches exactly one room is that room; anything else is
 * taken as an id (the Facade's `RoomNotFound`) — unless it cannot be one (a storage key must be path-safe). Shared by
 * the verbs that take `--room-id` (`dispatch`, `item-add`); throws `RoomNotFound`.
 */
function roomOf(facade: Pick<RoomsFacade, 'list' | 'get'>, requested: string): Room {
  const byName = facade.list().filter((candidate) => candidate.name === requested)
  const room = byName.length === 1 ? byName[0] : /^[a-zA-Z0-9_-]+$/u.test(requested) ? facade.get(requested) : undefined
  if (room === undefined) throw new BotRoomsError('RoomNotFound', requested)
  return room
}

/**
 * One Facade call per verb. With a bound `identity` (a subprocess token) the body's `botId` /
 * `dispatchId` may only repeat it: any other value is `unauthorized` before a Facade call, so one
 * bot's process can neither rewrite another bot's memory nor answer its hand-offs, and nobody
 * reports for a dispatch they were not spawned for. Without one (the local user, ADR-13) the body
 * is the caller.
 */
export function createCliDispatcher(deps: CliDispatcherDeps): CliDispatcher {
  const now = deps.now ?? (() => Date.now())
  return async (verb, body, identity) => {
    // The body is validated before the storage check so a malformed call is a 400 even when storage is down (F16).
    const request = parseCliRequest(verb, body)
    const app = deps.app
    if (app === undefined) throw new BotRoomsError('storageUnavailable', 'the storage domain did not open')
    const { facade } = app
    const asBot = (bodyBotId: string): string => {
      if (identity !== undefined && identity.botId !== bodyBotId) {
        throw new BotRoomsError('unauthorized', `this token is bound to bot ${identity.botId}, not ${bodyBotId}`)
      }
      return bodyBotId
    }
    const asWorker = (bodyDispatchId: string): string => {
      if (identity !== undefined && identity.dispatchId !== bodyDispatchId) {
        throw new BotRoomsError('unauthorized', `this token is bound to dispatch ${identity.dispatchId ?? 'none'}, not ${bodyDispatchId}`)
      }
      return bodyDispatchId
    }
    // An adapter passing the bound room id must not be redirected by another room named like that id.
    const requestedRoom = (id: string): Room => {
      if (identity?.roomId !== id) return roomOf(facade.rooms, id)
      const room = facade.rooms.get(id)
      if (!room) throw new BotRoomsError('RoomNotFound', id)
      return room
    }
    const requireBoundItem = (botId: string): string => {
      const bound = bindingOf(facade, botId, identity?.roomId, identity?.turnOpId, deps.log)
      if (bound.kind === 'item') return bound.itemId
      const choices = bound.kind === 'ambiguous' ? ': ' + bound.itemIds.join(', ') : ''
      throw new BotRoomsError('invalidRequest', 'no single work item follows this turn; pass --item-id' + choices)
    }
    switch (request.type) {
      case 'progress':
        await facade.dispatch.progress(asWorker(request.dispatchId), { at: now(), text: request.text, ...(request.state === undefined ? {} : { state: request.state }) })
        return { dispatchId: request.dispatchId }
      case 'worker-done':
        await facade.dispatch.report(asWorker(request.dispatchId), { dispatchId: request.dispatchId, subject: request.subject, body: request.body, ...(request.outcome === undefined ? {} : { outcome: request.outcome }) })
        return { dispatchId: request.dispatchId }
      case 'item-update': {
        const actor = { kind: 'bot' as const, botId: asBot(request.botId) }
        const itemId = request.itemId ?? requireBoundItem(actor.botId)
        if (request.to !== undefined) {
          await facade.items.transition(itemId, request.to, actor, request.note)
        } else if (request.note !== undefined) {
          // A status note without a status is a comment; like the tool's, it wakes nobody (the owner is usually the caller).
          await facade.items.append(itemId, { kind: 'commented', data: { text: request.note }, mail: false }, actor)
        }
        if (request.comment !== undefined) await facade.items.append(itemId, { kind: 'commented', data: { text: request.comment }, mail: false }, actor)
        // Title / description change the record itself through `items.edit` (its `edited` event, its guards) — an appended `edited` event alone changes nothing.
        const edited = { ...(request.title === undefined ? {} : { title: request.title }), ...(request.description === undefined ? {} : { description: request.description }) }
        if (Object.keys(edited).length > 0) await facade.items.edit(itemId, edited, actor)
        const record = app.items.recordOf(itemId)
        return record === undefined ? { itemId } : itemToDto(record)
      }
      case 'memory-write': {
        // The queue is `(botId, opKey)` idempotent (I13); a call without a key is a fresh write by definition.
        await facade.bots.appendMemory(asBot(request.botId), request.delta, request.opKey ?? `cli:${now().toString(36)}:${randomBytes(6).toString('hex')}`)
        return { botId: request.botId }
      }
      case 'item-ask': {
        const actor = { kind: 'bot' as const, botId: asBot(request.botId) }
        const itemId = request.itemId ?? requireBoundItem(actor.botId)
        const postId = await facade.items.ask(itemId, request.questions.map((question) => ({ prompt: question.prompt, options: question.options, multi: question.multi, recommended: question.recommended })), actor)
        return { itemId, postId }
      }
      case 'handoff-reply':
        await facade.handoff.reply(asBot(request.botId), request.handoffId, request.accept, request.reason)
        return { handoffId: request.handoffId }
      case 'prompt': {
        // S2: only a subprocess token (bound to a bot, or to a worker's dispatch) may ask — the global token is the local user and has nothing to answer for.
        if (identity === undefined) throw new BotRoomsError('unauthorized', 'the prompt verb needs a subprocess token')
        if (deps.prompt === undefined) throw new BotRoomsError('BackendUnavailable', 'no claude-code / ccb-dev backend is running')
        return await deps.prompt(identity.botId, { toolName: request.tool_name, input: request.input, toolUseId: request.tool_use_id, dispatchId: identity.dispatchId, roomId: identity.roomId, turnOpId: identity.turnOpId })
      }
      case 'item-add': {
        // The same guards as `bot-rooms_item_add` (`host/tools` `resolveRoom` + `facade.items.create`): the caller sits in the
        // room, then the Facade's own owner / limit / title checks. Like `item-update`, a worker's token is the bot's here.
        const botId = asBot(request.botId)
        const room = requestedRoom(request.roomId)
        if (!room.memberIds.includes(botId)) throw new BotRoomsError('NotMember', room.id)
        const actor = { kind: 'bot' as const, botId }
        const reused = await adoptBoundItemOnAdd(facade, {
          botId, roomId: room.id, turnOpId: identity?.turnOpId,
          title: request.title, description: request.description, actor,
        }, deps.log)
        const item = reused ?? await facade.items.create({
          roomId: room.id, ownerBotId: botId, title: request.title,
          ...(request.description === undefined ? {} : { description: request.description }),
          actor,
        })
        const record = app.items.recordOf(item.id)
        return record === undefined ? { itemId: item.id, status: item.status } : itemToDto(record)
      }
      case 'dispatch': {
        // A worker does not dispatch workers: its token is bound to a dispatch and is refused here, before any Facade call.
        if (identity?.dispatchId !== undefined) throw new BotRoomsError('unauthorized', 'a worker token cannot start a dispatch')
        const botId = asBot(request.botId)
        const roomId = requestedRoom(request.roomId).id
        let itemId = request.itemId
        if (itemId === undefined && identity?.turnOpId !== undefined) {
          const bound = bindingOf(facade, botId, roomId, identity.turnOpId, deps.log)
          itemId = bound.kind === 'item' ? bound.itemId : undefined
        }
        const started = await facade.dispatch.start(botId, {
          roomId, ...(request.repo === undefined ? {} : { repo: request.repo }), task: request.task, ...(itemId === undefined ? {} : { itemId }),
        })
        return { dispatchId: started.id, roomId: started.roomId, branch: started.branch, worktreePath: started.worktreePath, state: started.state }
      }
      case 'dispatch-follow-up': {
        // A worker does not follow up on workers either (design 010 N6): refused before any Facade call, like `dispatch`.
        if (identity?.dispatchId !== undefined) throw new BotRoomsError('unauthorized', 'a worker token cannot follow up a dispatch')
        const opened = await facade.dispatch.followUp(asBot(request.botId), { dispatchId: request.dispatchId, revision: request.revision, mode: request.mode })
        // The round is derived from the stored chain (N7): the Dispatch carries `followUpOf`, never a counter. `mode` (R2) is the
        // one that ran: a `resume` whose session could not be restored answers `fresh`.
        return { dispatchId: opened.dispatch.id, round: roundOf((id) => app.storage.dispatches.get(id), opened.dispatch.id) ?? 1, branch: opened.dispatch.branch, state: opened.dispatch.state, mode: opened.mode }
      }
      case 'prev-round':
        // Design 010 §4.2: the body may only repeat the token's own dispatch; the previous round is read from its `followUpOf`.
        return (await facade.dispatch.previousRound(asWorker(request.dispatchId))) ?? null
    }
  }
}

/* -------------------------------------------------------------------- HTTP face */

export interface CliRequest extends ApiRequest {
  readonly socket?: { readonly remoteAddress?: string | undefined } | undefined
}

export interface CliRouteDeps {
  /** The global token (`cli.json`): its holder is the local user (ADR-13) and has no bound identity. */
  readonly token: string
  /** Subprocess tokens → identity; absent when no ACP backend runs (every call is the local user). */
  readonly resolveIdentity?: ((token: string) => CliIdentity | undefined) | undefined
  readonly dispatch: CliDispatcher
  /** Design 016: `room_ask_user` calls arriving on `/dsh-bot-rooms/cli/mcp` for a live turn session. */
  readonly onMcpQuestion?: McpQuestionHandler | undefined
  readonly itemsAutoCreate?: boolean | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

function send(res: ApiResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

/**
 * `auth:'anonymous'` (the webserver's Host fence still applies) + `x-bot-rooms-token` + loopback
 * peer. A missing / wrong token is 401 `{code:'badToken'}` and one `cli.auth.fail` log line
 * without the presented value; a non-loopback peer is 403 before the token is even looked at. The
 * global token calls as the local user; any other token must resolve to the subprocess it was
 * minted for, and that identity — never the body — decides whose bot / dispatch is written (403 on
 * a mismatch, before any Facade call).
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
      const presented = req.headers[CLI_TOKEN_HEADER]
      let identity: CliIdentity | undefined
      if (!tokenMatches(deps.token, presented)) {
        const bound = typeof presented === 'string' && presented.length > 0 ? deps.resolveIdentity?.(presented) : undefined
        if (bound === undefined) {
          log(`${CLI_LOG_PREFIX}auth.fail`, { verb, reason: 'bad token' })
          send(res, 401, { ok: false, code: 'badToken' })
          return
        }
        identity = bound
      }
      const result = await deps.dispatch(verb, await readBody(req), identity)
      send(res, 200, { ok: true, result })
    } catch (error) {
      if (error instanceof BotRoomsError) {
        // A bound token used for another bot / dispatch is forbidden, not unauthenticated (the token itself is valid).
        const status = error.code === 'unauthorized' ? 403 : httpStatusOf(error.code)
        if (status >= 500 || status === 403) log(`${CLI_LOG_PREFIX}failed`, { verb, code: error.code, message: error.message })
        send(res, status, { ok: false, code: error.code, message: error.message })
        return
      }
      // `WorktreeFailed` is a plain Error (host/ports.ts), not a BotRoomsError: without this branch a bot whose room
      // directory is not a git repository only ever sees `internal` and cannot tell what to fix (real-machine 2026-12-23).
      if (error instanceof WorktreeFailed) {
        log(`${CLI_LOG_PREFIX}failed`, { verb, code: 'WorktreeFailed', message: error.stderr })
        send(res, httpStatusOf('WorktreeFailed'), { ok: false, code: 'WorktreeFailed', message: error.stderr || error.message })
        return
      }
      log(`${CLI_LOG_PREFIX}failed`, { verb, code: 'internal', message: String(error) })
      send(res, 500, { ok: false, code: 'internal', message: 'internal' })
    }
  }) as WebRoute['handler']

  const disposers = [
    ...CLI_VERBS.map((verb) => webServer.register({ kind: 'exact', path: `${CLI_PREFIX}/${verb}`, auth: 'anonymous', handler: handler(verb) })),
    webServer.register({
      kind: 'exact', path: CLI_MCP_ROUTE, auth: 'anonymous',
      handler: createMcpRouteHandler({
        globalToken: deps.token, resolveIdentity: deps.resolveIdentity, dispatch: deps.dispatch,
        onQuestion: deps.onMcpQuestion, itemsAutoCreate: deps.itemsAutoCreate, log,
      }),
    }),
  ]
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
