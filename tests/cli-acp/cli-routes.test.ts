/**
 * host/cli (design 3.4 `host/cli` route row, ADR-13): the private token file (0600), the
 * constant-time token check, loopback-only admission, the 401 `{code:'badToken'}` answer that
 * never echoes the presented value, the verb dispatcher over the real composition root, and the
 * shipped `bin/bot-rooms.mjs` end to end against a real local HTTP server.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, describe, it, type TestContext } from 'node:test'
import { CLI_TOKEN_HEADER, type CliTokenFile } from '../../shared/protocol/cli.ts'
import { CLI_PREFIX } from '../../shared/protocol/constants.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { CLI_MCP_ROUTE, CLI_VERBS } from '../../shared/protocol/routes.ts'
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { ApiRequest, ApiResponse } from '../../host/api/routes.ts'
import { WorktreeFailed } from '../../host/ports.ts'
import { scrubbedEnv } from '../../host/tools/shell.ts'
import {
  CLI_LOG_PREFIX, createCliDispatcher, createCliIdentityRegistry, generateToken, isLoopback, registerCliRoutes, removeTokenFile, tokenFilePath, tokenMatches, writeTokenFile,
  type CliDispatcher, type CliIdentity,
} from '../../host/cli/index.ts'
import { commandId, createAppHarness, waitFor, type AppHarness } from '../helpers/app-harness.ts'

class FakeRequest extends EventEmitter implements ApiRequest {
  readonly headers: Record<string, string | string[]> = {}
  readonly method: string
  readonly url: string
  readonly body: string | undefined
  readonly socket: { readonly remoteAddress?: string | undefined } | undefined
  constructor(method: string, url: string, body?: string, socket?: { readonly remoteAddress?: string | undefined }) {
    super()
    this.method = method
    this.url = url
    this.body = body
    this.socket = socket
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
  get json(): { readonly ok: boolean; readonly code?: string; readonly result?: unknown } { return JSON.parse(this.body) as never }
}

type Handler = (req: ApiRequest, res: ApiResponse) => void | Promise<void>

function fakeWebServer() {
  const routes = new Map<string, { readonly handler: Handler; readonly auth: string | undefined }>()
  return {
    routes,
    register(route: { path: string; handler: Handler; auth?: string | undefined }) {
      if (routes.has(route.path)) throw new Error(`duplicate route ${route.path}`)
      routes.set(route.path, { handler: route.handler, auth: route.auth })
      return () => { routes.delete(route.path) }
    },
  }
}

async function call(handler: Handler, req: FakeRequest): Promise<FakeResponse> {
  const res = new FakeResponse()
  const done = handler(req, res)
  // The body arrives after the handler has subscribed (as on a socket).
  req.send()
  await done
  return res
}

const token = generateToken()

describe('host/cli token and file', () => {
  it('compares tokens in constant time over digests; missing / empty / array headers are refused', () => {
    assert.equal(tokenMatches(token, token), true)
    assert.equal(tokenMatches(token, [token]), true)
    assert.equal(tokenMatches(token, `${token}x`), false)
    assert.equal(tokenMatches(token, token.slice(0, -1)), false)
    assert.equal(tokenMatches(token, undefined), false)
    assert.equal(tokenMatches(token, ''), false)
    assert.equal(tokenMatches(token, []), false)
    assert.notEqual(generateToken(), generateToken())
  })

  it('loopback detection', () => {
    for (const address of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1']) assert.equal(isLoopback(address), true, address)
    for (const address of ['10.0.0.1', '192.168.1.2', '::', 'localhost', undefined, '']) assert.equal(isLoopback(address), false, String(address))
  })

  it('writes the token file under $DSH_HOME with mode 0600, re-chmods an existing one, and removes it', async (t: TestContext) => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-cli-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const path = tokenFilePath({ DSH_HOME: home })
    assert.equal(path, join(home, 'dsh-bot-rooms', 'cli.json'))
    await writeTokenFile(path, { url: 'http://127.0.0.1:3080', token })
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    assert.equal((await stat(join(home, 'dsh-bot-rooms'))).mode & 0o777, 0o700)
    const parsed = JSON.parse(await readFile(path, 'utf8')) as CliTokenFile
    assert.deepEqual(parsed, { url: 'http://127.0.0.1:3080', token })
    await writeFile(path, '{"token":"stale","url":""}\n')
    await chmod(path, 0o644)
    assert.equal((await stat(path)).mode & 0o777, 0o644)
    await writeTokenFile(path, { token })
    assert.equal((await stat(path)).mode & 0o777, 0o600, 'an existing file is re-chmodded')
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')) as CliTokenFile, { token })
    await removeTokenFile(path)
    await assert.rejects(stat(path))
    await removeTokenFile(path)
  })
})

describe('host/cli routes', () => {
  function registered(dispatch: CliDispatcher, logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>) {
    const web = fakeWebServer()
    const dispose = registerCliRoutes(web as unknown as Pick<WebServer, 'register'>, { token, dispatch, log: (event, data) => { logs.push({ event, data }) } })
    return { web, dispose }
  }

  it('registers every verb as an anonymous exact route under /dsh-bot-rooms/cli', () => {
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const { web, dispose } = registered(async () => undefined, logs)
    assert.deepEqual([...web.routes.keys()].sort(), [...CLI_VERBS.map((verb) => `${CLI_PREFIX}/${verb}`), CLI_MCP_ROUTE].sort())
    for (const route of web.routes.values()) assert.equal(route.auth, 'anonymous')
    dispose()
    assert.equal(web.routes.size, 0)
  })

  it('refuses non-loopback peers with 403 before looking at the token', async () => {
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const { web, dispose } = registered(async () => undefined, logs)
    const handler = web.routes.get(`${CLI_PREFIX}/memory-write`)?.handler as Handler
    const remote = await call(handler, new FakeRequest('POST', `${CLI_PREFIX}/memory-write`, '{}', { remoteAddress: '10.0.0.9' }))
    assert.equal(remote.status, 403)
    assert.equal(remote.json.code, 'unauthorized')
    const unknown = await call(handler, new FakeRequest('POST', `${CLI_PREFIX}/memory-write`, '{}'))
    assert.equal(unknown.status, 403)
    assert.equal(logs.length, 2)
    assert.ok(logs.every((entry) => entry.event === `${CLI_LOG_PREFIX}auth.fail`))
    dispose()
  })

  it('a WorktreeFailed (the room directory is not a git repository) answers its own code with the git message, not an opaque internal', async () => {
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const { web, dispose } = registered(async () => { throw new WorktreeFailed('fatal: not a git repository (or any of the parent directories): .git') }, logs)
    const handler = web.routes.get(`${CLI_PREFIX}/dispatch`)?.handler as Handler
    const req = new FakeRequest('POST', `${CLI_PREFIX}/dispatch`, '{}', { remoteAddress: '127.0.0.1' })
    req.headers[CLI_TOKEN_HEADER] = token
    const res = await call(handler, req)
    assert.equal(res.status, 400)
    assert.equal(res.json.code, 'WorktreeFailed')
    assert.match(String((res.json as { message?: string }).message), /not a git repository/u)
    assert.equal(logs[0]?.data.code, 'WorktreeFailed')
    dispose()
  })

  it('answers 401 {code:badToken} for a missing or wrong token and never logs the presented value', async () => {
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    let called = 0
    const { web, dispose } = registered(async () => { called += 1; return undefined }, logs)
    const handler = web.routes.get(`${CLI_PREFIX}/progress`)?.handler as Handler
    for (const presented of [undefined, 'wrong-token', `${token}x`]) {
      const req = new FakeRequest('POST', `${CLI_PREFIX}/progress`, '{}', { remoteAddress: '::1' })
      if (presented !== undefined) req.headers[CLI_TOKEN_HEADER] = presented
      const res = await call(handler, req)
      assert.equal(res.status, 401)
      assert.deepEqual(res.json, { ok: false, code: 'badToken' })
    }
    assert.equal(called, 0)
    assert.equal(logs.length, 3)
    assert.equal(JSON.stringify(logs).includes(token), false)
    assert.equal(JSON.stringify(logs).includes('wrong-token'), false)
    dispose()
  })

  it('405 for non-POST, 400 for a body that fails the verb schema, 503 when storage is down, Facade codes otherwise', async () => {
    const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
    const { web, dispose } = registered(createCliDispatcher({ app: undefined }), logs)
    const handler = web.routes.get(`${CLI_PREFIX}/worker-done`)?.handler as Handler
    const get = await call(handler, new FakeRequest('GET', `${CLI_PREFIX}/worker-done`, undefined, { remoteAddress: '127.0.0.1' }))
    assert.equal(get.status, 405)
    const downReq = new FakeRequest('POST', `${CLI_PREFIX}/worker-done`, '{"dispatchId":"d","subject":"s","body":"b"}', { remoteAddress: '127.0.0.1' })
    downReq.headers[CLI_TOKEN_HEADER] = token
    const down = await call(handler, downReq)
    assert.equal(down.status, 503)
    assert.equal(down.json.code, 'storageUnavailable')
    dispose()
    const web2 = fakeWebServer()
    const dispose2 = registerCliRoutes(web2 as unknown as Pick<WebServer, 'register'>, { token, dispatch: createCliDispatcher({ app: undefined }), log: () => undefined })
    const handler2 = web2.routes.get(`${CLI_PREFIX}/worker-done`)?.handler as Handler
    const badReq = new FakeRequest('POST', `${CLI_PREFIX}/worker-done`, '{"dispatchId":"d"}', { remoteAddress: '127.0.0.1' })
    badReq.headers[CLI_TOKEN_HEADER] = token
    const bad = await call(handler2, badReq)
    assert.equal(bad.status, 400)
    assert.equal(bad.json.code, 'invalidRequest')
    dispose2()
  })

  it('/dsh-bot-rooms/cli/mcp tools/list includes Omit itemId by default and omits it when itemsAutoCreate is false', async () => {
    const registry = createCliIdentityRegistry()
    const botToken = registry.issue({ botId: 'bot_mcp', dispatchId: undefined, roomId: 'room_1' })
    const listTools = async (itemsAutoCreate?: boolean): Promise<Array<{ readonly name: string; readonly description: string }>> => {
      const web = fakeWebServer()
      const dispose = registerCliRoutes(web as unknown as Pick<WebServer, 'register'>, {
        token,
        resolveIdentity: registry.resolve,
        dispatch: async () => undefined,
        ...(itemsAutoCreate === undefined ? {} : { itemsAutoCreate }),
        log: () => undefined,
      })
      try {
        const handler = web.routes.get(CLI_MCP_ROUTE)?.handler as Handler
        const req = new FakeRequest('POST', CLI_MCP_ROUTE, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), { remoteAddress: '127.0.0.1' })
        req.headers[CLI_TOKEN_HEADER] = botToken
        const res = await call(handler, req)
        assert.equal(res.status, 200)
        return (JSON.parse(res.body) as { result: { tools: Array<{ readonly name: string; readonly description: string }> } }).result.tools
      } finally {
        dispose()
      }
    }

    const defaultTools = await listTools()
    for (const toolName of ['room_item_update', 'room_item_ask']) {
      const desc = defaultTools.find((t) => t.name === toolName)?.description ?? ''
      assert.ok(desc.includes('Omit itemId'), `default ${toolName} description should mention Omit itemId`)
    }
    assert.ok((defaultTools.find((t) => t.name === 'room_item_add')?.description ?? '').includes('Do not call this for an @-mentioned task'))

    const manualTools = await listTools(false)
    for (const toolName of ['room_item_update', 'room_item_ask']) {
      const desc = manualTools.find((t) => t.name === toolName)?.description ?? ''
      assert.equal(desc.includes('Omit itemId'), false, `itemsAutoCreate=false ${toolName} description should omit Omit itemId`)
    }
    assert.equal((manualTools.find((t) => t.name === 'room_item_add')?.description ?? '').includes('Do not call this for an @-mentioned task'), false)
  })
})

describe('host/cli dispatcher over the composition root', () => {
  let h: AppHarness | undefined
  after(async () => { await h?.cleanup() })

  async function harness(): Promise<AppHarness> {
    h ??= await createAppHarness()
    return h
  }

  it('memory-write appends through the per-bot queue; item-update comments / transitions as the bot; worker-done on an unknown dispatch is UnknownDispatch', async () => {
    const app = (await harness()).app()
    const dispatch = createCliDispatcher({ app })
    const bot = await app.facade.bots.create({ name: 'Ada' })
    const room = await app.facade.rooms.create({ name: 'cli-room', memberIds: [bot.id], replyMode: 'mentions' })
    assert.deepEqual(await dispatch('memory-write', { botId: bot.id, delta: 'prefers terse answers', opKey: 'op-1' }), { botId: bot.id })
    await dispatch('memory-write', { botId: bot.id, delta: 'prefers terse answers', opKey: 'op-1' })
    const memory = await app.facade.bots.readMemory(bot.id)
    assert.equal(memory.match(/prefers terse answers/gu)?.length, 1, 'the same opKey is idempotent')
    const item = await app.facade.items.create({ roomId: room.id, ownerBotId: bot.id, title: 'ship it', actor: { kind: 'human' } })
    const updated = await dispatch('item-update', { botId: bot.id, itemId: item.id, comment: 'looking into it' }) as { readonly id: string; readonly status: string }
    assert.equal(updated.id, item.id)
    const commented = app.facade.items.events(item.id).filter((event) => event.kind === 'commented')
    assert.equal(commented.length, 1)
    assert.equal(commented[0]?.actor.kind === 'bot' ? commented[0].actor.botId : undefined, bot.id)
    await dispatch('item-update', { botId: bot.id, itemId: item.id, to: 'working', note: 'started' })
    assert.equal(app.facade.items.get(item.id)?.status, 'working')
    await assert.rejects(dispatch('worker-done', { dispatchId: 'nope', subject: 's', body: 'b' }), /UnknownDispatch/u)
    await assert.rejects(dispatch('progress', { dispatchId: 'nope', text: 'step' }), /UnknownDispatch/u)
    await assert.rejects(dispatch('memory-write', { botId: 'ghost', delta: 'x' }), /BotNotFound/u)
  })

  it('dispatch starts a worker for the caller\'s own bot (room by id or exact name); a worker token and another bot\'s token are refused before any Facade call', async () => {
    const app = (await harness()).app()
    const dispatch = createCliDispatcher({ app })
    const bot = await app.facade.bots.create({ name: 'Kai', workingDirs: ['/repos/alpha'] })
    const room = await app.facade.rooms.create({ name: 'cli-dispatch-room', memberIds: [bot.id], replyMode: 'mentions' })
    // This harness has no git worktree backend: the call reaches `dispatch.start` up to its worktree check, which is what proves the verb's wiring.
    const asBot: CliIdentity = { botId: bot.id, dispatchId: undefined }
    const asWorker: CliIdentity = { botId: bot.id, dispatchId: 'disp-1' }
    const start = { botId: bot.id, roomId: room.id, repo: '/repos/alpha', task: 'make the tests green' }
    await assert.rejects(dispatch('dispatch', start, asBot), /no git worktree backend/u)
    await assert.rejects(dispatch('dispatch', { ...start, roomId: 'cli-dispatch-room' }), /no git worktree backend/u, 'an exact room name is the room')
    await assert.rejects(dispatch('dispatch', { ...start, roomId: 'no such room' }), /RoomNotFound/u)
    await assert.rejects(dispatch('dispatch', { ...start, repo: '/not/yours' }), /NotYourRepo/u)
    await assert.rejects(dispatch('dispatch', start, asWorker), (error: unknown) => error instanceof BotRoomsError && error.code === 'unauthorized' && /worker token/u.test(error.message))
    const other = await app.facade.bots.create({ name: 'Lia' })
    await assert.rejects(dispatch('dispatch', start, { botId: other.id, dispatchId: undefined }), (error: unknown) => error instanceof BotRoomsError && error.code === 'unauthorized' && /bound to bot/u.test(error.message))
    await assert.rejects(dispatch('dispatch', { ...start, task: '' }), /invalidRequest/u)
    assert.equal((await app.facade.dispatch.list(bot.id)).length, 0, 'nothing was started for a refused call')
  })

  it('#32: item-add makes a planned item the caller owns (room by id or exact name); a non-member, an unknown room, another bot\'s token and a bad title are refused', async () => {
    const app = (await harness()).app()
    const dispatch = createCliDispatcher({ app })
    const bot = await app.facade.bots.create({ name: 'Mira' })
    const other = await app.facade.bots.create({ name: 'Nils' })
    const room = await app.facade.rooms.create({ name: 'cli-item-room', memberIds: [bot.id], replyMode: 'mentions' })
    const asBot: CliIdentity = { botId: bot.id, dispatchId: undefined }
    const made = await dispatch('item-add', { botId: bot.id, roomId: room.id, title: '  write the report  ', description: 'what the human asked' }, asBot) as { readonly id: string; readonly status: string; readonly ownerId: string; readonly ownerName: string; readonly title: string; readonly number: number; readonly description: string | null }
    assert.equal(made.status, 'planned')
    assert.equal(made.ownerId, bot.id)
    assert.equal(made.ownerName, 'Mira')
    assert.equal(made.title, 'write the report', 'trimmed, like the tool')
    assert.equal(made.description, 'what the human asked')
    assert.equal(made.number, 1)
    const stored = app.facade.items.get(made.id)
    assert.ok(stored !== undefined)
    assert.equal(stored.roomId, room.id)
    assert.deepEqual(app.facade.items.events(made.id).map((event) => event.kind), ['made'], 'a bot making its own item wakes nobody')
    const byName = await dispatch('item-add', { botId: bot.id, roomId: 'cli-item-room', title: 'second' }) as { readonly id: string; readonly number: number }
    assert.equal(byName.number, 2, 'an exact room name is the room; the number counts per room')
    await assert.rejects(dispatch('item-add', { botId: other.id, roomId: room.id, title: 'not mine to make' }), (error: unknown) => error instanceof BotRoomsError && error.code === 'NotMember')
    await assert.rejects(dispatch('item-add', { botId: bot.id, roomId: 'no such room', title: 'x' }), /RoomNotFound/u)
    await assert.rejects(dispatch('item-add', { botId: other.id, roomId: room.id, title: 'x' }, asBot), (error: unknown) => error instanceof BotRoomsError && error.code === 'unauthorized' && /bound to bot/u.test(error.message))
    await assert.rejects(dispatch('item-add', { botId: bot.id, roomId: room.id, title: '' }), /invalidRequest/u)
    await assert.rejects(dispatch('item-add', { botId: bot.id, roomId: room.id, title: '   ' }), /invalidRequest/u, 'whitespace only')
    await assert.rejects(dispatch('item-add', { botId: bot.id, roomId: room.id, title: 'x'.repeat(LIMITS.itemTitleMax + 1) }), /invalidRequest/u)
    assert.equal((await app.facade.items.list(room.id)).length, 2, 'nothing was made for a refused call')
  })

  it('item-add with a room-bound identity: the bound room wins over a room NAMED like its id; another room by id is a membership question', async () => {
    // An unbound lookup is name-first (the CLI takes names); an adapter that binds ids (Codex) must not be captured by a name.
    const app = (await harness()).app()
    const dispatch = createCliDispatcher({ app })
    const bot = await app.facade.bots.create({ name: 'Omar' })
    const other = await app.facade.bots.create({ name: 'Petra' })
    const room = await app.facade.rooms.create({ name: 'bound-room', memberIds: [bot.id], replyMode: 'mentions' })
    const decoy = await app.facade.rooms.create({ name: room.id, memberIds: [other.id], replyMode: 'mentions' })
    const boundRoom: CliIdentity = { botId: bot.id, dispatchId: undefined, roomId: room.id }
    const made = await dispatch('item-add', { botId: bot.id, roomId: room.id, title: 'mine' }, boundRoom) as { readonly id: string }
    assert.equal(app.facade.items.get(made.id)?.roomId, room.id, 'the bound room, not the decoy')
    await assert.rejects(dispatch('item-add', { botId: bot.id, roomId: decoy.id, title: 'x' }, boundRoom), (error: unknown) => error instanceof BotRoomsError && error.code === 'NotMember')
  })

  it('item-add during an @-assigned turn reuses the bound open auto-created item on matching title and creates a new item for a distinct sub-task', async () => {
    const h2 = await createAppHarness()
    try {
      const app = h2.app()
      const dispatch = createCliDispatcher({ app })
      const bot = await app.facade.bots.create({ name: 'Ada' })
      const room = await app.facade.rooms.create({ name: 'dedup-room', memberIds: [bot.id], replyMode: 'mentions' })
      let release: (() => void) | undefined
      h2.backend.script = () => new Promise<string>((resolve) => { release = () => resolve('done') })
      const posted = await app.facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Ada 给 DSH 安装 DSH-Grind 插件', commandId: commandId() })
      await waitFor(() => h2.backend.deliveries.length, (n) => n === 1, 'turn delivered')
      const auto = app.facade.items.list(room.id)[0]!
      assert.equal(auto.sourcePostId, posted.post.id)

      const reused = await dispatch('item-add', { botId: bot.id, roomId: room.id, title: '给 DSH 安装 DSH-Grind 插件', description: 'cli detail' }, { botId: bot.id, roomId: room.id, dispatchId: undefined }) as { readonly id: string; readonly title: string; readonly description: string | null }
      assert.equal(reused.id, auto.id)
      assert.equal(reused.title, '给 DSH 安装 DSH-Grind 插件')
      assert.equal(reused.description, 'cli detail')
      assert.equal(app.facade.items.list(room.id).length, 1, 'reused #1 instead of creating #2')
      assert.equal(app.facade.items.get(auto.id)?.sourcePostId, posted.post.id)

      const subtask = await dispatch('item-add', { botId: bot.id, roomId: room.id, title: '独立子任务' }, { botId: bot.id, roomId: room.id, dispatchId: undefined }) as { readonly id: string }
      assert.notEqual(subtask.id, auto.id)
      assert.equal(app.facade.items.list(room.id).length, 2)
      assert.equal(app.facade.items.get(subtask.id)?.sourcePostId, undefined)
      release?.()
      await waitFor(() => app.facade.turns.list(room.id)[0]?.state, (s) => s === 'done', 'turn done')
    } finally {
      await h2.cleanup()
    }
  })

  it('item-ask opens a question card; handoff-reply for an unknown mail fails with a Facade error', async () => {
    const app = (await harness()).app()
    const dispatch = createCliDispatcher({ app })
    const bot = await app.facade.bots.create({ name: 'Grace' })
    const room = await app.facade.rooms.create({ name: 'cli-room-2', memberIds: [bot.id], replyMode: 'mentions' })
    const item = await app.facade.items.create({ roomId: room.id, ownerBotId: bot.id, title: 'design', actor: { kind: 'human' } })
    const asked = await dispatch('item-ask', { botId: bot.id, itemId: item.id, questions: [{ prompt: 'Which?', options: ['a', 'b'] }] }) as { readonly postId: string }
    assert.equal(typeof asked.postId, 'string')
    const post = app.facade.posts.get(asked.postId)
    assert.equal(post?.card?.type, 'question')
    await assert.rejects(dispatch('handoff-reply', { botId: bot.id, handoffId: 'ghost', accept: true }), /NotAddressee/u)
  })

  it('item-update --title / --description change the record through items.edit (edited event, no wake); --note / --comment wake nobody', async () => {
    const app = (await harness()).app()
    const dispatch = createCliDispatcher({ app })
    const bot = await app.facade.bots.create({ name: 'Ivy' })
    const room = await app.facade.rooms.create({ name: 'cli-room-3', memberIds: [bot.id], replyMode: 'mentions' })
    const item = await app.facade.items.create({ roomId: room.id, ownerBotId: bot.id, title: 'draft', actor: { kind: 'human' } })
    await waitFor(() => app.facade.items.events(item.id)[0]!.mail?.state, (state) => state === 'sent', 'creation wake sent')
    const updated = await dispatch('item-update', { botId: bot.id, itemId: item.id, title: 'final', description: 'the real one' }) as { readonly id: string; readonly title: string }
    assert.equal(updated.id, item.id)
    assert.equal(updated.title, 'final')
    const record = app.items.recordOf(item.id)
    assert.equal(record?.title, 'final', 'the title field itself changed')
    assert.equal(record?.description, 'the real one')
    assert.equal(record?.events.filter((event) => event.kind === 'edited').length, 1, 'one edited event, written by items.edit')
    await dispatch('item-update', { botId: bot.id, itemId: item.id, note: 'a note without a status' })
    await dispatch('item-update', { botId: bot.id, itemId: item.id, comment: 'a comment' })
    const commented = app.facade.items.events(item.id).filter((event) => event.kind === 'commented')
    assert.equal(commented.length, 2)
    assert.ok(commented.every((event) => event.mail === null), 'a bot commenting on its own item wakes nobody')
    await assert.rejects(dispatch('item-update', { botId: bot.id, itemId: item.id, title: '' }), /invalidRequest/u)
  })
})

/* -------------------------------------------------------------------- caller identity (bound subprocess tokens) */

describe('host/cli caller identity', () => {
  it('a token minted for a subprocess resolves to its identity; an unknown one is 401; the global token is the local user', async () => {
    const registry = createCliIdentityRegistry()
    const tokenA = registry.issue({ botId: 'bot-a', dispatchId: undefined })
    const tokenW = registry.issue({ botId: 'bot-a', dispatchId: 'disp-1' })
    assert.equal(registry.size, 2)
    assert.notEqual(tokenA, tokenW)
    assert.deepEqual(registry.resolve(tokenA), { botId: 'bot-a', dispatchId: undefined })
    assert.deepEqual(registry.resolve(tokenW), { botId: 'bot-a', dispatchId: 'disp-1' })
    assert.equal(registry.resolve('never-issued'), undefined)
    registry.revoke(tokenA)
    assert.equal(registry.resolve(tokenA), undefined, 'a revoked token (process torn down) is unknown')
    assert.equal(registry.size, 1)
    // Bounded: the oldest token is evicted past the cap instead of the registry growing without limit.
    const bounded = createCliIdentityRegistry(2)
    const first = bounded.issue({ botId: 'x', dispatchId: undefined })
    bounded.issue({ botId: 'y', dispatchId: undefined })
    bounded.issue({ botId: 'z', dispatchId: undefined })
    assert.equal(bounded.resolve(first), undefined)
    assert.equal(bounded.size, 2)

    // Through the route: a probe dispatcher echoes the identity the route resolved from the token.
    const web = fakeWebServer()
    const dispose = registerCliRoutes(web as unknown as Pick<WebServer, 'register'>, {
      token, resolveIdentity: registry.resolve, log: () => undefined,
      dispatch: async (_verb, _body, identity) => ({ identity: identity ?? null }),
    })
    const handler = web.routes.get(`${CLI_PREFIX}/progress`)?.handler as Handler
    const post = async (presented: string | undefined): Promise<FakeResponse> => {
      const req = new FakeRequest('POST', `${CLI_PREFIX}/progress`, '{}', { remoteAddress: '127.0.0.1' })
      if (presented !== undefined) req.headers[CLI_TOKEN_HEADER] = presented
      return call(handler, req)
    }
    assert.deepEqual((await post(token)).json, { ok: true, result: { identity: null } }, 'the global token is the local user (no bound identity)')
    assert.deepEqual((await post(tokenW)).json, { ok: true, result: { identity: { botId: 'bot-a', dispatchId: 'disp-1' } } })
    assert.equal((await post(tokenA)).status, 401, 'a revoked token is refused')
    assert.equal((await post('forged')).status, 401)
    dispose()
  })

  it('the identity registry never logs or echoes a token', () => {
    const registry = createCliIdentityRegistry()
    const minted = registry.issue({ botId: 'bot-a', dispatchId: undefined })
    assert.equal(JSON.stringify(registry.resolve(minted)).includes(minted), false)
    assert.ok(minted.length >= 32)
  })
})

describe('host/cli dispatcher with a bound identity', () => {
  let h: AppHarness | undefined
  after(async () => { await h?.cleanup() })

  it('bot A\'s token cannot write bot B\'s memory / items / hand-offs, and a worker token cannot report for another dispatch — all refused as unauthorized before any Facade call', async () => {
    h ??= await createAppHarness()
    const app = h.app()
    const bound = createCliDispatcher({ app })
    const alice = await app.facade.bots.create({ name: 'Alice' })
    const bob = await app.facade.bots.create({ name: 'Bob' })
    const room = await app.facade.rooms.create({ name: 'identity', memberIds: [alice.id, bob.id], replyMode: 'mentions' })
    const asAlice: CliIdentity = { botId: alice.id, dispatchId: undefined }
    const asWorker: CliIdentity = { botId: alice.id, dispatchId: 'disp-1' }
    await assert.rejects(
      bound('memory-write', { botId: bob.id, delta: 'Alice pretends to be Bob' }, asAlice),
      (error: unknown) => error instanceof BotRoomsError && error.code === 'unauthorized' && /bound to bot/u.test(error.message),
    )
    assert.equal(await app.facade.bots.readMemory(bob.id), '', 'nothing was written to the other bot')
    const bobsItem = await app.facade.items.create({ roomId: room.id, ownerBotId: bob.id, title: 'Bobs', actor: { kind: 'human' } })
    await assert.rejects(bound('item-update', { botId: bob.id, itemId: bobsItem.id, comment: 'not mine' }, asAlice), /unauthorized/u)
    await assert.rejects(bound('item-ask', { botId: bob.id, itemId: bobsItem.id, questions: [{ prompt: 'Q?', options: ['a'] }] }, asAlice), /unauthorized/u)
    await assert.rejects(bound('handoff-reply', { botId: bob.id, handoffId: 'turn:x:y', accept: true }, asAlice), /unauthorized/u)
    await assert.rejects(bound('worker-done', { dispatchId: 'disp-2', subject: 's', body: 'b' }, asWorker), (error: unknown) => error instanceof BotRoomsError && error.code === 'unauthorized' && /bound to dispatch/u.test(error.message))
    // A bot session (no dispatch) may not use the worker verbs at all.
    await assert.rejects(bound('progress', { dispatchId: 'disp-1', text: 'step' }, asAlice), /unauthorized/u)
    // Its own identity works end to end.
    await bound('memory-write', { botId: alice.id, delta: 'from my own process' }, asAlice)
    assert.ok((await app.facade.bots.readMemory(alice.id)).includes('from my own process'))
    // Through the route: the same call answers 403 (forbidden, the token itself is valid).
    const registry = createCliIdentityRegistry()
    const tokenA = registry.issue(asAlice)
    const web = fakeWebServer()
    const dispose = registerCliRoutes(web as unknown as Pick<WebServer, 'register'>, { token, resolveIdentity: registry.resolve, dispatch: bound, log: () => undefined })
    const handler = web.routes.get(`${CLI_PREFIX}/memory-write`)?.handler as Handler
    const req = new FakeRequest('POST', `${CLI_PREFIX}/memory-write`, JSON.stringify({ botId: bob.id, delta: 'forged' }), { remoteAddress: '127.0.0.1' })
    req.headers[CLI_TOKEN_HEADER] = tokenA
    const res = await call(handler, req)
    assert.equal(res.status, 403)
    assert.equal(res.json.code, 'unauthorized')
    assert.equal(res.body.includes(tokenA), false)
    assert.equal(await app.facade.bots.readMemory(bob.id), '')
    dispose()
  })
})

/* -------------------------------------------------------------------- bin/bot-rooms.mjs end to end */

const BIN = fileURLToPath(new URL('../../bin/bot-rooms.mjs', import.meta.url))

describe('bin/bot-rooms.mjs', () => {
  let h: AppHarness | undefined
  let server: Server | undefined
  let origin = ''
  let home: string | undefined
  after(async () => {
    if (server !== undefined) {
      server.closeAllConnections()
      await new Promise<void>((resolve) => { server?.close(() => { resolve() }) })
    }
    await h?.cleanup()
    if (home !== undefined) await rm(home, { recursive: true, force: true })
  })

  let tokenFile = ''
  async function start(): Promise<{ readonly harness: AppHarness; readonly tokenFile: string }> {
    if (server !== undefined) return { harness: h as AppHarness, tokenFile }
    h = await createAppHarness()
    home = await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-cli-bin-'))
    tokenFile = tokenFilePath({ DSH_HOME: home })
    const web = fakeWebServer()
    registerCliRoutes(web as unknown as Pick<WebServer, 'register'>, { token, dispatch: createCliDispatcher({ app: h.app() }), log: () => undefined })
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const route = web.routes.get(new URL(req.url ?? '/', 'http://dsh.invalid').pathname)
      if (route === undefined) {
        res.writeHead(404).end()
        return
      }
      void route.handler(req as unknown as ApiRequest, res as unknown as ApiResponse)
    })
    await new Promise<void>((resolve) => { server?.listen(0, '127.0.0.1', () => { resolve() }) })
    const address = server.address()
    origin = typeof address === 'object' && address !== null ? `http://127.0.0.1:${String(address.port)}` : ''
    await writeTokenFile(tokenFile, { url: origin, token })
    return { harness: h, tokenFile }
  }

  /**
   * #29: a bot session running the suite carries a live `DSH_BOT_ROOMS_*` set (its own token, origin, config path);
   * the bin resolves token / origin from the env first and the config file second, so the child gets none of it —
   * `scrubbedEnv` (the one rule every spawned child gets) plus this suite's config file and what the case injects.
   */
  function run(args: readonly string[], env: Record<string, string | undefined> = {}): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [BIN, ...args], { env: { ...scrubbedEnv(), DSH_BOT_ROOMS_CLI_CONFIG: join(home ?? tmpdir(), 'dsh-bot-rooms', 'cli.json'), ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
      child.on('error', reject)
      child.on('exit', (code) => { resolve({ code: code ?? -1, stdout, stderr }) })
    })
  }

  it('the bin omits item id and a fork identity selects its own turn', async () => {
    const { harness: h } = await start()
    const app = h.app()
    const { facade } = app
    const { id: botId } = await facade.bots.create({ name: 'Ada' })
    const { id: roomId } = await facade.rooms.create({ name: 'bin', memberIds: [botId], replyMode: 'mentions' })
    const argv = ['item-update', '--bot-id', botId, '--to', 'working']
    const empty = await run(argv)
    assert.equal(empty.code, 1)
    assert.match(empty.stderr, /--item-id/u)
    h.backend.forkable = true
    h.backend.script = () => new Promise(() => {})
    const post = () => facade.rooms.post({ roomId, authorId: 'human', text: '@Ada go', commandId: commandId() })
    await post()
    await waitFor(() => h.backend.deliveries.length, n => n === 1)
    const result = await run(argv)
    assert.equal(result.code, 0, result.stderr)
    assert.equal(facade.items.list()[0]?.status, 'working')
    const second = await post()
    await waitFor(() => h.backend.deliveries.length, n => n === 2)
    const ambiguous = await run(argv)
    assert.match(ambiguous.stderr, /--item-id/u)
    for (const item of facade.items.list()) assert.ok(ambiguous.stderr.includes(item.id))
    const dispatch = createCliDispatcher({ app })
    const identity = { botId, roomId, turnOpId: second.turns[0]!.operationId, dispatchId: undefined }
    await dispatch('item-update', { botId, to: 'waiting' }, identity)
    await dispatch('item-ask', { botId, questions: [{ prompt: 'ok?', options: [] }] }, identity)
    const forkItem = facade.items.list().find(item => item.sourcePostId === second.post.id)!
    assert.equal(forkItem.status, 'waiting')
    assert.equal(forkItem.ask?.state, 'open')
    assert.match((await run(['--help'])).stdout, /item-update.*\[--item-id/u)
  })

  it('memory-write / item-update reach the Facade through the token route; a wrong token is refused without leaking the real one', async () => {
    const { harness, tokenFile } = await start()
    const { facade } = harness.app()
    const bot = await facade.bots.create({ name: 'Hopper' })
    const room = await facade.rooms.create({ name: 'bin-room', memberIds: [bot.id], replyMode: 'mentions' })
    const ok = await run(['memory-write', '--bot-id', bot.id, '--text', 'learned from the CLI'])
    assert.equal(ok.code, 0, ok.stderr)
    assert.deepEqual(JSON.parse(ok.stdout), { ok: true, result: { botId: bot.id } })
    assert.ok((await facade.bots.readMemory(bot.id)).includes('learned from the CLI'))
    const item = await facade.items.create({ roomId: room.id, ownerBotId: bot.id, title: 'from bin', actor: { kind: 'human' } })
    const updated = await run(['item-update', `--bot-id=${bot.id}`, '--item-id', item.id, '--comment', 'noted'])
    assert.equal(updated.code, 0, updated.stderr)
    assert.equal(facade.items.events(item.id).filter((event) => event.kind === 'commented').length, 1)
    // #32: item-add — the room by its exact name, the answer is the item DTO (its id is what the bot tracks).
    const added = await run(['item-add', '--bot-id', bot.id, '--room-id', 'bin-room', '--title', 'tracked from the bin', '--description', 'made by the maintainer'])
    assert.equal(added.code, 0, added.stderr)
    const addedItem = JSON.parse(added.stdout).result as { readonly id: string; readonly status: string; readonly ownerId: string; readonly roomId: string }
    assert.equal(addedItem.status, 'planned')
    assert.equal(addedItem.ownerId, bot.id)
    assert.equal(addedItem.roomId, room.id)
    assert.equal(facade.items.get(addedItem.id)?.title, 'tracked from the bin')
    const outsider = await facade.bots.create({ name: 'Outsider' })
    const notMember = await run(['item-add', '--bot-id', outsider.id, '--room-id', 'bin-room', '--title', 'nope'])
    assert.equal(notMember.code, 1)
    assert.ok(notMember.stderr.includes('NotMember'), notMember.stderr)
    const wrong = await run(['memory-write', '--bot-id', bot.id, '--text', 'nope'], { DSH_BOT_ROOMS_TOKEN: 'forged-token' })
    assert.equal(wrong.code, 1)
    assert.ok(wrong.stderr.includes('badToken'))
    assert.equal(wrong.stderr.includes(token), false)
    assert.equal((await readFile(tokenFile, 'utf8')).includes('forged-token'), false)
    const unknown = await run(['worker-done', '--dispatch-id', 'nope', '--subject', 's', '--body', 'b'])
    assert.equal(unknown.code, 1)
    assert.ok(unknown.stderr.includes('UnknownDispatch'))
    // `--room-id` (kebab) is the documented flag: it must reach the Facade as `roomId` (a real ccb-dev bot found it unmapped on the real dsh).
    const kai = await facade.bots.create({ name: 'Kai', workingDirs: ['/repos/alpha'] })
    await facade.rooms.create({ name: 'bin-dispatch-room', memberIds: [kai.id], replyMode: 'mentions' })
    const dispatched = await run(['dispatch', '--bot-id', kai.id, '--room-id', 'bin-dispatch-room', '--repo', '/repos/alpha', '--task', 'make the tests green'])
    assert.equal(dispatched.code, 1, dispatched.stderr)
    assert.ok(dispatched.stderr.includes('WorktreeFailed'), `the body reached dispatch.start (no worktree backend in this harness): ${dispatched.stderr}`)
    assert.equal(dispatched.stderr.includes('invalidRequest'), false)
    // Design 010: `--dispatch-id` (already in the key map), `--revision` and `--mode` reach facade.dispatch.followUp; a bad
    // mode is refused by the bin (exit 2, no request); prev-round of an unknown dispatch is a plain null.
    const badMode = await run(['dispatch-follow-up', '--bot-id', kai.id, '--dispatch-id', 'nope', '--revision', 'try again', '--mode', 'new'])
    assert.equal(badMode.code, 2, badMode.stderr)
    assert.ok(badMode.stderr.includes('--mode must be resume or fresh'), badMode.stderr)
    const followed = await run(['dispatch-follow-up', '--bot-id', kai.id, '--dispatch-id', 'nope', '--revision', 'try again', '--mode', 'fresh'])
    assert.equal(followed.code, 1, followed.stderr)
    assert.ok(followed.stderr.includes('UnknownDispatch'), followed.stderr)
    assert.equal(followed.stderr.includes('invalidRequest'), false)
    const prev = await run(['prev-round', '--dispatch-id', 'nope'])
    assert.equal(prev.code, 0, prev.stderr)
    assert.deepEqual(JSON.parse(prev.stdout), { ok: true, result: null })
  })

  it('#29: the child never sees a session DSH_BOT_ROOMS_* set — a planted token / origin / config file are all ignored and the request still reaches this suite', async () => {
    const { harness } = await start()
    const { facade } = harness.app()
    const bot = await facade.bots.create({ name: 'Nyx'})
    // What a bot session of the real plugin carries: its own live token, the real origin and the host's config file.
    const decoyDir = await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-cli-decoy-'))
    const decoy = join(decoyDir, 'cli.json')
    await writeFile(decoy, JSON.stringify({ url: 'http://127.0.0.1:9', token: 'decoy-token-from-the-disk-config' }), { mode: 0o600 })
    const planted = { DSH_BOT_ROOMS_TOKEN: 'planted-session-token', DSH_BOT_ROOMS_CLI_URL: 'http://127.0.0.1:9', DSH_BOT_ROOMS_CLI_CONFIG: decoy, DSH_BOT_ROOMS_BOT_ID: 'bot_someone_else', DSH_BOT_ROOMS_DISPATCH_ID: 'disp_someone_elses' }
    const before = Object.fromEntries(Object.keys(planted).map((key) => [key, process.env[key]]))
    Object.assign(process.env, planted)
    try {
      const ok = await run(['memory-write', '--bot-id', bot.id, '--text', 'written with the suite token, not the session one'])
      assert.equal(ok.code, 0, ok.stderr)
      assert.ok((await facade.bots.readMemory(bot.id)).includes('written with the suite token'), 'the request reached this suite through its own config file')
      assert.equal(ok.stdout.includes('planted-session-token'), false)
      // A case that overrides the token still wins over the scrubbed env (the forged-token refusal above relies on it).
      const refused = await run(['memory-write', '--bot-id', bot.id, '--text', 'x'], { DSH_BOT_ROOMS_TOKEN: 'forged-token' })
      assert.equal(refused.code, 1)
      assert.ok(refused.stderr.includes('badToken'))
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await rm(decoyDir, { recursive: true, force: true })
    }
  })

  it('usage errors exit 2 without a request; --help exits 0', async () => {
    await start()
    const help = await run(['--help'])
    assert.equal(help.code, 0)
    assert.ok(help.stdout.includes('memory-write'))
    assert.equal((await run(['nope'])).code, 2)
    assert.equal((await run(['memory-write', '--bot-id', 'b'])).code, 2, 'missing --text')
    assert.equal((await run(['item-add', '--bot-id', 'b', '--room-id', 'r'])).code, 2, 'missing --title')
    assert.match(help.stdout, /^\s+item-add\s+--bot-id <id> --room-id/mu, 'the usage text lists the item-add verb (#32)')
    assert.equal((await run(['handoff-reply', '--bot-id', 'b', '--handoff-id', 'h', '--accept', 'maybe'])).code, 2)
    assert.equal((await run(['dispatch', '--bot-id', 'b', '--room-id', 'r'])).code, 2, 'missing --task')
    assert.match(help.stdout, /^\s+dispatch\s+--bot-id <id> --room-id/mu, 'the usage text lists the dispatch verb')
    assert.match(help.stdout, /^\s+dispatch-follow-up\s+--bot-id <id> --dispatch-id <id> --revision/mu, 'the usage text lists the follow-up verb (design 010)')
    assert.match(help.stdout, /dispatch-follow-up .*--revision "[^"]*" --mode <resume\|fresh> \[--timeout-ms 120000\]/u, 'the usage text names the required mode and says the follow-up verb outlasts the default request timeout')
    assert.match(help.stdout, /^\s+prev-round\s+--dispatch-id <id>/mu, 'the usage text lists the previous-round verb (design 010)')
    assert.equal((await run(['dispatch-follow-up', '--bot-id', 'b', '--dispatch-id', 'd'])).code, 2, 'missing --revision')
    assert.equal((await run(['dispatch-follow-up', '--bot-id', 'b', '--dispatch-id', 'd', '--revision', 'r'])).code, 2, 'missing --mode')
    assert.equal((await run(['prev-round'])).code, 2, 'missing --dispatch-id')
    assert.equal((await run([])).code, 2)
    const noTarget = await run(['memory-write', '--bot-id', 'b', '--text', 'x', '--url', 'http://127.0.0.1:9'], { DSH_BOT_ROOMS_TOKEN: undefined, DSH_BOT_ROOMS_CLI_CONFIG: join(home ?? tmpdir(), 'missing.json') })
    assert.equal(noTarget.code, 1)
    assert.ok(/no token/u.test(noTarget.stderr))
  })
})
