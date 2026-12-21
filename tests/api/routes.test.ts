/**
 * host/api HTTP face: `POST /cmd` (zod → dispatcher → `{ok, commandId, result}`, F22 dedup, error
 * envelope), `GET /state` with and without `roomId` (C6 atSeq), `GET /resource`. The request and
 * response are structural stand-ins (`EventEmitter` + a recorder) so no socket is needed.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { CommandResponseSchema, type CommandDto } from '../../shared/protocol/commands.ts'
import { ResourcePageSchema, StateDtoSchema } from '../../shared/protocol/dto.ts'
import { ROUTES } from '../../shared/protocol/routes.ts'
import { EventBus } from '../../host/api/eventBus.ts'
import { registerFacadeRoutes, type ApiResponse, type ApiRequest } from '../../host/api/routes.ts'
import { createApiService } from '../../host/api/service.ts'
import { subscribeDomain, subscribeFacade } from '../../host/api/subscribe.ts'
import { commandId, createAppHarness, waitFor, type AppHarness } from '../helpers/app-harness.ts'

class FakeRequest extends EventEmitter implements ApiRequest {
  readonly method: string
  readonly url: string
  readonly body: string | undefined
  readonly headers: Record<string, string | string[]> = {}
  constructor(method: string, url: string, body?: string) {
    super()
    this.method = method
    this.url = url
    this.body = body
  }
  send(): void {
    if (this.body !== undefined) this.emit('data', Buffer.from(this.body))
    this.emit('end')
  }
}

class FakeResponse implements ApiResponse {
  status = 0
  body = ''
  writeHead(status: number): void {
    this.status = status
  }
  end(chunk?: string): void {
    this.body = chunk ?? ''
  }
  get json(): unknown {
    return JSON.parse(this.body)
  }
}

type Handler = (req: ApiRequest, res: ApiResponse) => void | Promise<void>

function fakeWebServer() {
  const routes = new Map<string, Handler>()
  return {
    routes,
    register(route: { path: string; handler: Handler }) {
      if (routes.has(route.path)) throw new Error(`duplicate route ${route.path}`)
      routes.set(route.path, route.handler)
      return () => { routes.delete(route.path) }
    },
  }
}

async function call(routes: Map<string, Handler>, path: string, method = 'GET', body?: unknown): Promise<FakeResponse> {
  const handler = routes.get(path.split('?')[0] ?? path)
  if (handler === undefined) throw new Error(`no route ${path}`)
  const req = new FakeRequest(method, path, body === undefined ? undefined : JSON.stringify(body))
  const res = new FakeResponse()
  const done = handler(req, res)
  req.send()
  await done
  return res
}

describe('host/api routes', () => {
  it('a browser session: create a bot and a room over /cmd, post with a bad @ (400 MentionInvalid), post well, read /state and /resource; a repeated commandId returns the first result', async () => {
    const h: AppHarness = await createAppHarness()
    try {
      const app = h.app()
      const bus = new EventBus()
      const web = fakeWebServer()
      const service = createApiService({ app, atSeq: () => bus.latest, epoch: () => bus.epoch })
      registerFacadeRoutes(web as never, { service })
      const disposeDomain = subscribeDomain({ on: () => () => undefined }, bus)
      const disposeFacade = subscribeFacade(app.facade, bus)
      h.backend.script = () => 'pong'

      const bot = await call(web.routes, ROUTES.cmd, 'POST', { command: { commandId: commandId(), type: 'bot.create', name: 'Alice' } })
      assert.equal(bot.status, 200)
      const botId = CommandResponseSchema.parse(bot.json).result.type === 'bot' ? (CommandResponseSchema.parse(bot.json).result as { id: string }).id : ''
      assert.ok(botId.startsWith('bot_'))
      const roomCommand: CommandDto = { commandId: commandId(), type: 'room.create', name: 'R1', memberIds: [botId], replyMode: 'mentions' }
      const room = await call(web.routes, ROUTES.cmd, 'POST', { command: roomCommand })
      const roomId = (CommandResponseSchema.parse(room.json).result as { id: string }).id
      assert.ok(roomId.startsWith('room_'))

      const bad = await call(web.routes, ROUTES.cmd, 'POST', { command: { commandId: commandId(), type: 'room.post', roomId, text: '@Ghost hi' } })
      assert.equal(bad.status, 400)
      assert.deepEqual(bad.json, { code: 'MentionInvalid', message: (bad.json as { message: string }).message })

      const postCommand: CommandDto = { commandId: commandId(), type: 'room.post', roomId, text: '@Alice hi' }
      const posted = await call(web.routes, ROUTES.cmd, 'POST', { command: postCommand })
      assert.equal(posted.status, 200)
      const result = CommandResponseSchema.parse(posted.json)
      assert.equal(result.commandId, postCommand.commandId)
      assert.equal(result.result.type, 'post')
      assert.deepEqual((result.result as { audience: string[] }).audience, [botId])
      // F22: the same commandId again answers with the first result and lands nothing new.
      const again = await call(web.routes, ROUTES.cmd, 'POST', { command: postCommand })
      assert.deepEqual(again.json, posted.json)
      assert.equal((await app.facade.posts.page(roomId)).length, 1)

      const malformed = await call(web.routes, ROUTES.cmd, 'POST', { command: { commandId: 'short', type: 'room.post', roomId, text: 'x' } })
      assert.equal(malformed.status, 400)
      assert.equal((malformed.json as { code: string }).code, 'invalidRequest')

      await waitFor(() => app.facade.posts.page(roomId), (posts) => posts.length === 2, 'reply')

      const global = await call(web.routes, ROUTES.state)
      assert.equal(global.status, 200)
      const globalState = StateDtoSchema.parse(global.json)
      assert.equal(globalState.bots.length, 1)
      assert.equal(globalState.rooms.length, 1)
      assert.equal(globalState.room, undefined)
      assert.equal(globalState.posts.length, 0)
      assert.ok(globalState.atSeq >= 2)

      const state = await call(web.routes, `${ROUTES.state}?roomId=${roomId}`)
      const snapshot = StateDtoSchema.parse(state.json)
      assert.equal(snapshot.posts.length, 2)
      assert.equal(snapshot.room?.id, roomId)
      assert.equal(snapshot.turns.length, 1)
      // Design 008 S1 / K6 / N3: the ring is host memory only and no backend signals yet — the entry carries no
      // `activity` key at all (never `{}` or `undefined` on the wire), so an old client sees the shape it always saw.
      assert.equal('activity' in snapshot.turns[0]!, false, '/state sends no activity key when the turn has no ring')
      assert.equal(app.turns.activityOf(snapshot.turns[0]!.operationId), undefined)
      // The SSE exit (`subscribeFacade` → `turnBoardEntry`) is the same source: no turn event carries the key.
      const turnEvents = bus.drain(0).filter((event) => event.type === 'change' && event.kind === 'turn' && event.turn !== undefined)
      assert.ok(turnEvents.length >= 2, 'reserved and delivered were both pushed')
      assert.equal(turnEvents.some((event) => event.type === 'change' && event.kind === 'turn' && event.turn !== undefined && 'activity' in event.turn), false)
      assert.equal(snapshot.rooms[0]!.postCount, 2)
      // Design 004 S1 / K6: a room that was never cleared sends no `clearPoint` key on its RoomDto, and the
      // left-rail summary never gains one. (S1 writes the row directly: the `room.clearHistory` orchestration is S3.)
      assert.equal(snapshot.room && 'clearPoint' in snapshot.room, false)
      assert.equal('clearPoint' in snapshot.rooms[0]!, false)
      await app.storage.rooms.update(roomId, (current) => ({ ...current, clearPoint: { seq: 2, at: 1_700_000_000_000 } }))
      const cleared = StateDtoSchema.parse((await call(web.routes, `${ROUTES.state}?roomId=${roomId}`)).json)
      assert.deepEqual(cleared.room?.clearPoint, { seq: 2, at: 1_700_000_000_000 }, '/state carries the clear point of the selected room')
      assert.equal(cleared.posts.length, 2, 'nothing is deleted: the posts before the point stay')
      assert.equal('clearPoint' in cleared.rooms[0]!, false, 'the summary still has no clear point (K6)')
      const roomPage = ResourcePageSchema.parse((await call(web.routes, `${ROUTES.resource}?kind=room&id=${roomId}`)).json)
      assert.equal(roomPage.kind, 'room')
      assert.deepEqual(roomPage.kind === 'room' ? roomPage.room.clearPoint : undefined, { seq: 2, at: 1_700_000_000_000 }, 'the room resource page (the dirty-refetch path) carries it too')

      const resource = await call(web.routes, `${ROUTES.resource}?kind=post&roomId=${roomId}&limit=1`)
      const page = ResourcePageSchema.parse(resource.json)
      assert.equal(page.kind, 'post')
      assert.equal(page.kind === 'post' ? page.posts.length : 0, 1)
      assert.equal(page.kind === 'post' ? page.nextBeforeSeq : undefined, 2)

      const missing = await call(web.routes, `${ROUTES.resource}?kind=turn&id=nope`)
      assert.equal(missing.status, 400)
      const wrongMethod = await call(web.routes, ROUTES.state, 'POST')
      assert.equal(wrongMethod.status, 405)

      disposeFacade()
      disposeDomain()
    } finally {
      await h.cleanup()
    }
  })
})
