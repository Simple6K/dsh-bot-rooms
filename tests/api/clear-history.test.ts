/**
 * Design 004 S3 / K2 over `/cmd`: `room.clearHistory` goes straight to the Facade and answers
 * `{type:'void'}`; the room stays with its posts and gets its clear point; a repeated commandId returns
 * the first result (F22) and never cancels / clears a second time; an unknown room is 404 RoomNotFound.
 * `handoff.retry` of a turn triggered before the point is 400 invalidRequest (F13), a post-clear one is void.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { CommandResponseSchema, type CommandDto } from '../../shared/protocol/commands.ts'
import { ROUTES } from '../../shared/protocol/routes.ts'
import { EventBus } from '../../host/api/eventBus.ts'
import { registerFacadeRoutes, type ApiResponse, type ApiRequest } from '../../host/api/routes.ts'
import { createApiService } from '../../host/api/service.ts'
import { commandId, createAppHarness, gatedScript, waitFor, type AppHarness } from '../helpers/app-harness.ts'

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
  writeHead(status: number): void { this.status = status }
  end(chunk?: string): void { this.body = chunk ?? '' }
  get json(): unknown { return JSON.parse(this.body) }
}

type Handler = (req: ApiRequest, res: ApiResponse) => void | Promise<void>

/** The facade routes on a recorder (no socket), like `tests/api/routes.test.ts`. */
function cmdRoute(h: AppHarness): (command: CommandDto) => Promise<FakeResponse> {
  const bus = new EventBus()
  const handlers = new Map<string, Handler>()
  const service = createApiService({ app: h.app(), atSeq: () => bus.latest, epoch: () => bus.epoch })
  registerFacadeRoutes({
    register: (route: { path: string; handler: Handler }) => { handlers.set(route.path, route.handler); return () => undefined },
  } as never, { service })
  return async (command) => {
    const handler = handlers.get(ROUTES.cmd)
    if (handler === undefined) throw new Error(`no route ${ROUTES.cmd}`)
    const req = new FakeRequest('POST', ROUTES.cmd, JSON.stringify({ command }))
    const res = new FakeResponse()
    const done = handler(req, res)
    req.send()
    await done
    return res
  }
}

describe('room.clearHistory over /cmd (design 004 S3, K2)', () => {
  it('answers void, the room stays with its posts and gets its point; the same commandId replays the old result without clearing again (F22), an unknown room is 404 RoomNotFound, a malformed one 400', async () => {
    const h = await createAppHarness()
    try {
      const { facade, storage, turns } = h.app()
      const bot = await facade.bots.create({ name: 'Alice' })
      const room = await facade.rooms.create({ name: 'R', memberIds: [bot.id], replyMode: 'mentions' })
      h.backend.script = () => 'done'
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice hi', commandId: commandId() })
      await waitFor(() => facade.posts.page(room.id), (posts) => posts.length === 2, 'reply')
      // A turn in flight when the clear comes: it ends cancelled with the reason (F3).
      const { release } = gatedScript(h, [1])
      const live = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice hold', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 2, 'the second turn delivered')
      const lastSeq = storage.posts.lastSeq(room.id)
      const cmd = cmdRoute(h)

      const command: CommandDto = { commandId: commandId(), type: 'room.clearHistory', roomId: room.id }
      const cleared = await cmd(command)
      assert.equal(cleared.status, 200)
      assert.deepEqual(CommandResponseSchema.parse(cleared.json), { ok: true, commandId: command.commandId, result: { type: 'void' } })
      assert.ok(facade.rooms.get(room.id) !== undefined, 'the room stays')
      assert.equal(turns.get(live.turns[0]!.operationId)?.state, 'cancelled')
      assert.equal(turns.recordOf(live.turns[0]!.operationId)?.error, 'history cleared')
      const point = facade.rooms.get(room.id)?.clearPoint
      assert.ok(point !== undefined)
      assert.equal(point.seq, lastSeq, 'the point is the lastSeq at the commit')

      // F22: the same commandId answers the first result and does not run anything again.
      release()
      await waitFor(() => storage.posts.lastSeq(room.id), (seq) => seq > point.seq, 'the 已取消 notice landed past the point')
      const again = await cmd(command)
      assert.equal(again.status, 200)
      assert.deepEqual(again.json, cleared.json)
      assert.deepEqual(facade.rooms.get(room.id)?.clearPoint, point, 'the replay did not move the point')
      const fresh = await cmd({ commandId: commandId(), type: 'room.clearHistory', roomId: 'room_nobody' })
      assert.equal(fresh.status, 404)
      assert.equal((fresh.json as { code: string }).code, 'RoomNotFound')
      const malformed = await cmd({ commandId: commandId(), type: 'room.clearHistory' } as unknown as CommandDto)
      assert.equal(malformed.status, 400)
      assert.equal((malformed.json as { code: string }).code, 'invalidRequest')
      // After a restart the dedup log still answers the old result for the old commandId.
      await h.restart()
      const afterRestart = await cmdRoute(h)(command)
      assert.deepEqual(afterRestart.json, cleared.json)
    } finally {
      await h.cleanup()
    }
  })

  it('F13: handoff.retry of a turn triggered before the point is 400 invalidRequest, turn.retry of it too; a post-clear turn\'s hand-off retries as void', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const bot = await facade.bots.create({ name: 'Alice' })
      const room = await facade.rooms.create({ name: 'R', memberIds: [bot.id], replyMode: 'mentions' })
      h.backend.script = () => 'done'
      const before = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice before', commandId: commandId() })
      await waitFor(() => facade.posts.page(room.id), (posts) => posts.length === 2, 'reply')
      const cmd = cmdRoute(h)
      assert.equal((await cmd({ commandId: commandId(), type: 'room.clearHistory', roomId: room.id })).status, 200)
      const after = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice after', commandId: commandId() })
      await waitFor(() => facade.posts.page(room.id), (posts) => posts.length === 4, 'reply after the clear')

      const refused = await cmd({ commandId: commandId(), type: 'handoff.retry', turnOpId: before.turns[0]!.operationId })
      assert.equal(refused.status, 400)
      const body = refused.json as { code: string; message: string }
      assert.equal(body.code, 'invalidRequest')
      assert.match(body.message, /before the room history was cleared/u)
      const retryRefused = await cmd({ commandId: commandId(), type: 'turn.retry', operationId: before.turns[0]!.operationId })
      assert.equal(retryRefused.status, 400)
      assert.equal((retryRefused.json as { code: string }).code, 'invalidRequest')

      const accepted = await cmd({ commandId: commandId(), type: 'handoff.retry', turnOpId: after.turns[0]!.operationId })
      assert.equal(accepted.status, 200)
      assert.deepEqual(CommandResponseSchema.parse(accepted.json), { ok: true, commandId: (accepted.json as { commandId: string }).commandId, result: { type: 'void' } })
      const unknown = await cmd({ commandId: commandId(), type: 'handoff.retry', turnOpId: 'turn:nobody' })
      assert.equal(unknown.status, 404)
      assert.equal((unknown.json as { code: string }).code, 'TurnNotFound')
    } finally {
      await h.cleanup()
    }
  })
})
