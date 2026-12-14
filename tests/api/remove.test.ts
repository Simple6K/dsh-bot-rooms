/**
 * Design 002 S7 over `/cmd`: `room.remove` and `bot.remove` go straight to the Facade and answer
 * `{type:'void'}`; the error codes keep their HTTP statuses (RoomNotFound / BotNotFound 404,
 * BotInRoom 409 with the room names in the message); a repeated commandId returns the first result
 * (F22) and never runs the removal twice.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { CommandResponseSchema, type CommandDto } from '../../shared/protocol/commands.ts'
import { ROUTES } from '../../shared/protocol/routes.ts'
import { EventBus } from '../../host/api/eventBus.ts'
import { registerFacadeRoutes, type ApiResponse, type ApiRequest } from '../../host/api/routes.ts'
import { createApiService } from '../../host/api/service.ts'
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

describe('room.remove / bot.remove over /cmd (design 002 S7)', () => {
  it('room.remove answers void, the room is gone with its posts, the same commandId replays the old result, a new one is 404 RoomNotFound', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      h.backend.script = () => 'done'
      const bot = await facade.bots.create({ name: 'Alice' })
      const room = await facade.rooms.create({ name: 'R', memberIds: [bot.id], replyMode: 'mentions' })
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice hi', commandId: commandId() })
      await waitFor(() => facade.posts.page(room.id), (posts) => posts.length === 2, 'reply')
      const cmd = cmdRoute(h)

      const command: CommandDto = { commandId: commandId(), type: 'room.remove', roomId: room.id }
      const removed = await cmd(command)
      assert.equal(removed.status, 200)
      assert.deepEqual(CommandResponseSchema.parse(removed.json), { ok: true, commandId: command.commandId, result: { type: 'void' } })
      assert.equal(facade.rooms.get(room.id), undefined)
      assert.equal(h.app().storage.posts.all(room.id).length, 0)

      // F22: the same commandId answers the first result and does not run anything again.
      const again = await cmd(command)
      assert.equal(again.status, 200)
      assert.deepEqual(again.json, removed.json)
      const fresh = await cmd({ commandId: commandId(), type: 'room.remove', roomId: room.id })
      assert.equal(fresh.status, 404)
      assert.equal((fresh.json as { code: string }).code, 'RoomNotFound')
      const malformed = await cmd({ commandId: commandId(), type: 'room.remove' } as unknown as CommandDto)
      assert.equal(malformed.status, 400)
      assert.equal((malformed.json as { code: string }).code, 'invalidRequest')
      // After a restart the dedup log still answers the old result for the old commandId.
      await h.restart()
      const afterRestart = await cmdRoute(h)(command)
      assert.deepEqual(afterRestart.json, removed.json)
    } finally {
      await h.cleanup()
    }
  })

  it('bot.remove answers void and drops the bot; a bot in a room is 409 BotInRoom naming the room, an unknown bot 404 BotNotFound', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const alice = await facade.bots.create({ name: 'Alice' })
      const bob = await facade.bots.create({ name: 'Bob' })
      await facade.rooms.create({ name: 'Crew', memberIds: [alice.id], replyMode: 'mentions' })
      const cmd = cmdRoute(h)

      const inRoom = await cmd({ commandId: commandId(), type: 'bot.remove', botId: alice.id })
      assert.equal(inRoom.status, 409)
      const body = inRoom.json as { code: string; message: string }
      assert.equal(body.code, 'BotInRoom')
      assert.ok(body.message.includes('Crew'), `the message names the room: ${body.message}`)
      assert.ok(facade.bots.get(alice.id) !== undefined, 'nothing was deleted')

      const unknown = await cmd({ commandId: commandId(), type: 'bot.remove', botId: 'bot_nobody' })
      assert.equal(unknown.status, 404)
      assert.equal((unknown.json as { code: string }).code, 'BotNotFound')

      const command: CommandDto = { commandId: commandId(), type: 'bot.remove', botId: bob.id }
      const removed = await cmd(command)
      assert.equal(removed.status, 200)
      assert.deepEqual(CommandResponseSchema.parse(removed.json), { ok: true, commandId: command.commandId, result: { type: 'void' } })
      assert.equal(facade.bots.get(bob.id), undefined)
      assert.deepEqual((await cmd(command)).json, removed.json)
    } finally {
      await h.cleanup()
    }
  })
})
