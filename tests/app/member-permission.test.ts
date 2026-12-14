/**
 * The room level of the permission rule through the real composition root and the real HTTP face: a member joins
 * with / gets / clears a setting (`room.addMember`, `room.setMemberPermission`), only explicit settings are stored
 * and reported, leaving the room drops the setting, a restart keeps it — and the three-level rule reads what the
 * Facade hands back. The bot-level setting crosses the same `/cmd` route.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { effectivePermission } from '../../shared/domain/permissions.ts'
import { CommandResponseSchema } from '../../shared/protocol/commands.ts'
import { StateDtoSchema } from '../../shared/protocol/dto.ts'
import { ROUTES } from '../../shared/protocol/routes.ts'
import { EventBus } from '../../host/api/eventBus.ts'
import { registerFacadeRoutes, type ApiResponse, type ApiRequest } from '../../host/api/routes.ts'
import { createApiService } from '../../host/api/service.ts'
import { createAppHarness, disposeAll, type AppHarness } from '../helpers/app-harness.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'

class FakeRequest extends EventEmitter implements ApiRequest {
  readonly headers: Record<string, string | string[]> = {}
  readonly method: string
  readonly url: string
  readonly body: string | undefined
  constructor(method: string, url: string, body: string | undefined) {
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

/** A raw `/cmd` body member: the route's zod is the gate, and the refused shapes must reach it. */
type WireCommand = Record<string, unknown> & { readonly commandId: string; readonly type: string }

async function cmd(h: AppHarness, command: WireCommand): Promise<FakeResponse> {
  const app = h.app()
  const bus = new EventBus()
  const handlers = new Map<string, Handler>()
  const service = createApiService({ app, atSeq: () => bus.latest, epoch: () => bus.epoch })
  registerFacadeRoutes({ register(route: { path: string; handler: Handler }) { handlers.set(route.path, route.handler); return () => undefined } } as never, { service })
  const handler = handlers.get(ROUTES.cmd)
  if (handler === undefined) throw new Error('no /cmd route')
  const req = new FakeRequest('POST', ROUTES.cmd, JSON.stringify({ command }))
  const res = new FakeResponse()
  const done = handler(req, res)
  req.send()
  await done
  return res
}

const idOf = (res: FakeResponse): string => {
  assert.equal(res.status, 200, res.body)
  return (CommandResponseSchema.parse(res.json).result as { id: string }).id
}

describe('room member permission (three-level rule, room level)', () => {
  it('over /cmd: set → the room DTO lists it; clear → the key is gone; a non-member and a malformed setting are refused; nothing else changes', async () => {
    const h = await createAppHarness()
    try {
      const botId = idOf(await cmd(h, { commandId: 'cmd-member-perm-0001', type: 'bot.create', name: 'Ada', permission: { mode: 'acceptEdits', allow: ['Edit'] } }))
      const roomId = idOf(await cmd(h, { commandId: 'cmd-member-perm-0002', type: 'room.create', name: 'R1', memberIds: [botId], replyMode: 'mentions' }))
      const room = () => h.app().facade.rooms.get(roomId) ?? { memberIds: [], memberPermissions: undefined }
      const bot = () => h.app().facade.bots.get(botId) ?? {}

      assert.equal('memberPermissions' in room(), false, 'a new room has no setting and no key')
      assert.deepEqual(effectivePermission(bot(), { permission: room().memberPermissions?.[botId] }), { kind: 'settings', mode: 'acceptEdits', allow: ['Edit'] }, 'the room inherits → the bot\'s setting')

      assert.equal((await cmd(h, { commandId: 'cmd-member-perm-0003', type: 'room.setMemberPermission', roomId, botId, permission: { inherit: false, settings: { mode: 'plan' } } })).status, 200)
      assert.deepEqual(room().memberPermissions, { [botId]: { inherit: false, settings: { mode: 'plan' } } })
      assert.deepEqual(effectivePermission(bot(), { permission: room().memberPermissions?.[botId] }), { kind: 'settings', mode: 'plan', allow: undefined }, 'the room\'s setting replaces the bot\'s')

      assert.equal((await cmd(h, { commandId: 'cmd-member-perm-0004', type: 'room.setMemberPermission', roomId, botId, permission: { inherit: false } })).status, 200)
      assert.deepEqual(room().memberPermissions, { [botId]: { inherit: false } })
      assert.deepEqual(effectivePermission(bot(), { permission: room().memberPermissions?.[botId] }), { kind: 'none' }, '"send nothing" beats the bot\'s setting')

      // /state reports the explicit settings of the selected room and the bot's own setting.
      const service = createApiService({ app: h.app(), atSeq: () => 0, epoch: () => 'epoch-1' })
      const state = StateDtoSchema.parse(JSON.parse(JSON.stringify(service.state(roomId))))
      assert.deepEqual(state.room?.memberPermissions, { [botId]: { inherit: false } })
      assert.deepEqual(state.bots[0]?.permission, { mode: 'acceptEdits', allow: ['Edit'] })

      assert.equal((await cmd(h, { commandId: 'cmd-member-perm-0005', type: 'room.setMemberPermission', roomId, botId, permission: { inherit: true } })).status, 200)
      assert.equal('memberPermissions' in room(), false, 'clearing the last setting leaves no key')
      assert.deepEqual(effectivePermission(bot(), { permission: room().memberPermissions?.[botId] }), { kind: 'settings', mode: 'acceptEdits', allow: ['Edit'] }, 'back to the bot\'s setting')

      const stranger = idOf(await cmd(h, { commandId: 'cmd-member-perm-0006', type: 'bot.create', name: 'Grace' }))
      const notMember = await cmd(h, { commandId: 'cmd-member-perm-0007', type: 'room.setMemberPermission', roomId, botId: stranger, permission: { inherit: false } })
      assert.equal((notMember.json as { code: string }).code, 'NotMember')
      const unknownRoom = await cmd(h, { commandId: 'cmd-member-perm-0008', type: 'room.setMemberPermission', roomId: 'room_missing', botId, permission: { inherit: false } })
      assert.equal((unknownRoom.json as { code: string }).code, 'RoomNotFound')
      for (const [index, permission] of [{ inherit: 'no' }, { inherit: false, settings: {} }, { inherit: false, settigns: { mode: 'plan' } }, { inherit: true, settings: { mode: 'plan' } }, { inherit: false, settings: { mode: 'yolo' } }].entries()) {
        const refused = await cmd(h, { commandId: `cmd-member-perm-001${String(index)}`, type: 'room.setMemberPermission', roomId, botId, permission: permission as never })
        assert.equal(refused.status, 400, JSON.stringify(permission))
        assert.equal((refused.json as { code: string }).code, 'invalidRequest', JSON.stringify(permission))
      }
      assert.equal('memberPermissions' in room(), false, 'a refused setting wrote nothing')

      // The bot level over the same route: replace, then clear with null.
      assert.equal((await cmd(h, { commandId: 'cmd-member-perm-0020', type: 'bot.update', botId, patch: { permission: { mode: 'plan' } } })).status, 200)
      assert.deepEqual(h.app().facade.bots.get(botId)?.permission, { mode: 'plan' })
      assert.equal((await cmd(h, { commandId: 'cmd-member-perm-0021', type: 'bot.update', botId, patch: { permission: null } })).status, 200)
      assert.equal(h.app().facade.bots.get(botId)?.permission, undefined)
      assert.equal((await cmd(h, { commandId: 'cmd-member-perm-0022', type: 'bot.update', botId, patch: { permission: {} } })).status, 400)
      assert.equal((await cmd(h, { commandId: 'cmd-member-perm-0023', type: 'bot.create', name: 'Hopper', permission: { allow: ['Bash(git:*'] } })).status, 400)
      assert.equal(h.app().facade.bots.list().length, 2, 'no refused create left a bot behind')
    } finally {
      await h.cleanup()
    }
  })

  it('a member joins with a setting; leaving drops it (a re-join starts at inherit); other members\' settings stay; a restart keeps them', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      let storage = h.app().storage
      const ada = await facade.bots.create({ name: 'Ada' })
      const grace = await facade.bots.create({ name: 'Grace' })
      const hopper = await facade.bots.create({ name: 'Hopper' })
      const room = await facade.rooms.create({ name: 'R1', memberIds: [ada.id], replyMode: 'mentions' })
      assert.equal('memberPermissions' in (storage.rooms.get(room.id) as object), false)

      await assert.rejects(facade.rooms.addMember(room.id, grace.id, { inherit: false, settings: {} } as never), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
      assert.deepEqual(storage.rooms.get(room.id)?.memberIds, [ada.id], 'a refused setting did not let the member join')
      await facade.rooms.addMember(room.id, grace.id, { inherit: false, settings: { allow: ['Read'] } })
      await facade.rooms.addMember(room.id, hopper.id, { inherit: true })
      assert.deepEqual(storage.rooms.get(room.id)?.memberIds, [ada.id, grace.id, hopper.id])
      assert.deepEqual(storage.rooms.get(room.id)?.memberPermissions, { [grace.id]: { inherit: false, settings: { allow: ['Read'] } } }, 'an inheriting join stores nothing')

      await facade.rooms.setMemberPermission(room.id, ada.id, { inherit: false, settings: { mode: 'bypassPermissions' } })
      assert.deepEqual(Object.keys(storage.rooms.get(room.id)?.memberPermissions ?? {}).sort(), [ada.id, grace.id].sort())
      assert.ok(h.logs.some((entry) => entry.event === 'room.memberPermission.set' && entry.data.mode === 'bypassPermissions'))

      await facade.rooms.removeMember(room.id, grace.id)
      assert.deepEqual(storage.rooms.get(room.id)?.memberPermissions, { [ada.id]: { inherit: false, settings: { mode: 'bypassPermissions' } } }, 'the leaving member\'s setting left with it')
      await facade.rooms.addMember(room.id, grace.id)
      assert.deepEqual(storage.rooms.get(room.id)?.memberPermissions, { [ada.id]: { inherit: false, settings: { mode: 'bypassPermissions' } } }, 'a re-join starts at inherit')

      await h.restart()
      storage = h.app().storage
      assert.deepEqual(h.app().facade.rooms.get(room.id)?.memberPermissions, { [ada.id]: { inherit: false, settings: { mode: 'bypassPermissions' } } })
      await h.app().facade.rooms.removeMember(room.id, ada.id)
      assert.equal('memberPermissions' in (storage.rooms.get(room.id) as object), false, 'the last explicit setting gone → no key')
    } finally {
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
