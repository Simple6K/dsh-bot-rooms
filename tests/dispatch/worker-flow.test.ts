/**
 * S6 end to end (design 4.1 派工链, 4.3 worker 进度, ADR-13 CLI contract, A5 F12–F14): a real git
 * repository, the real composition root, a cli-acp bot whose fake ACP agent plays a dispatched
 * worker — it runs the `progress` / `worker-done` lines its prompt quotes through the shipped
 * `bin/bot-rooms.mjs` against a real local HTTP server with the token routes — and the item wake
 * that follows the report. The chain under test: `dispatch.start` → `git worktree add` → worker
 * card → ACP worker process → `progress` × 2 (coalesced into one card-patch) → `worker-done` →
 * dispatch `succeeded` + card `done` → item `commented` event owing a mail → wake turn → bot reply.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, describe, it } from 'node:test'
import type { WebRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import { CLI_TOKEN_HEADER } from '../../shared/protocol/cli.ts'
import { CLI_MCP_ROUTE, CLI_VERBS } from '../../shared/protocol/routes.ts'
import type { ApiRequest, ApiResponse } from '../../host/api/routes.ts'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import { createBackends } from '../../host/backends/index.ts'
import { createCliDispatcher, generateToken, registerCliRoutes } from '../../host/cli/index.ts'
import type { Storage } from '../../host/storage/index.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { waitFor } from '../helpers/app-harness.ts'
import { createNodeSpawn, fakeAcpServer } from '../cli-acp/helpers/node-spawn.ts'

const BIN = fileURLToPath(new URL('../../bin/bot-rooms.mjs', import.meta.url))
const LIMITS = { handshakeTimeoutMs: 5_000, cancelGraceMs: 1_000, eofGraceMs: 500, terminateGraceMs: 500, idleDisposeMs: 60_000, idleRecheckMs: 50 }

type Handler = (req: ApiRequest, res: ApiResponse) => void | Promise<void>

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
      if (error !== null) reject(new Error(`git ${args.join(' ')}: ${stderr.toString()}`))
      else resolve(stdout.toString().trim())
    })
  })
}

/** A real repository with one commit, isolated git identity and no global hooks; a realpath (macOS's tmp is a symlink — `prepare` places worktrees under the realpath'ed main root, design 011 N12). */
async function makeRepo(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-repo-')))
  await git(dir, ['init', '-q'])
  await git(dir, ['-c', 'user.email=bot-rooms@test', '-c', 'user.name=bot-rooms', 'commit', '-q', '--allow-empty', '-m', 'init'])
  return dir
}

describe('S6 worker flow: dispatch → git worktree → cli-acp worker → CLI progress / worker-done → item wake', () => {
  let app: BotRoomsApp | undefined
  let storage: Storage | undefined
  let server: Server | undefined
  let repo: string | undefined
  /** What the ACP children get as explicit env (`cliAcp.env` is read per spawn, so the origin can come later). */
  let childEnv: Record<string, string> = {}
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  after(async () => {
    if (server !== undefined) {
      server.closeAllConnections()
      await new Promise<void>((resolve) => { server?.close(() => { resolve() }) })
    }
    await app?.dispose()
    await storage?.close()
    if (repo !== undefined) await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })

  it('runs the whole chain', async () => {
    const harness = await createHarness()
    storage = await harness.open()
    repo = await makeRepo()
    const token = generateToken()
    const spawn = createNodeSpawn()
    const log: Log = (event, data) => { logs.push({ event, data }) }
    const routes = new Map<string, Handler>()

    const backends = createBackends({
      ctx: { on: () => () => undefined, get: () => undefined } as never,
      log,
      readSoul: async (botId) => app?.facade.bots.readSoul(botId) ?? '',
      readMemory: async (botId) => app?.facade.bots.readMemory(botId) ?? '',
      knownSession: () => undefined,
      isAllowed: () => false,
      cliAcp: {
        enabled: true,
        spawn,
        limits: LIMITS,
        cliPath: BIN,
        env: () => childEnv,
        knownSession: (botId, _roomId) => {
          const record = app?.storage.backends.get(botId)
          return record?.kind === 'cli-acp' ? record.sessions[0]?.sessionId : undefined
        },
        onSession: (botId, _roomId, sessionId) => {
          void app?.storage.backends.replace(botId, { botId, kind: 'cli-acp', sessions: [{ roomId: _roomId ?? 'room-1', sessionId }], workers: [] })
        },
      },
    })
    app = createApp(storage, backends, { log, sleep: async () => {} })
    await app.recover()

    // The token routes over the same Facade, behind a real socket — the worker's CLI calls go through HTTP.
    registerCliRoutes({ register: (route: WebRoute) => { routes.set(route.path, route.handler as Handler); return () => { routes.delete(route.path) } } } as unknown as Pick<WebServer, 'register'>, {
      token, dispatch: createCliDispatcher({ app }), log: () => undefined,
    })
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const route = routes.get(new URL(req.url ?? '/', 'http://dsh.invalid').pathname)
      if (route === undefined) {
        res.writeHead(404).end()
        return
      }
      void route(req as unknown as ApiRequest, res as unknown as ApiResponse)
    })
    await new Promise<void>((resolve) => { server?.listen(0, '127.0.0.1', () => { resolve() }) })
    const address = server.address()
    const origin = typeof address === 'object' && address !== null ? `http://127.0.0.1:${String(address.port)}` : ''
    childEnv = { DSH_BOT_ROOMS_TOKEN: token, DSH_BOT_ROOMS_CLI_URL: origin, DSH_BOT_ROOMS_CLI: BIN }
    assert.equal(routes.size, CLI_VERBS.length + 1)
    assert.ok(routes.has(CLI_MCP_ROUTE))
    // The CLI is reachable with the token and refused without it.
    const refused = await fetch(`${origin}/dsh-bot-rooms/cli/progress`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dispatchId: 'disp-none', text: 'x' }) })
    assert.equal(refused.status, 401)
    const ping = await fetch(`${origin}/dsh-bot-rooms/cli/progress`, { method: 'POST', headers: { [CLI_TOKEN_HEADER]: token, 'content-type': 'application/json' }, body: JSON.stringify({ dispatchId: 'disp-none', text: 'x' }) })
    assert.equal(ping.status, 404, 'an unknown dispatch reaches the Facade (UnknownDispatch → 404), proving the route is live')
    assert.equal(((await ping.json()) as { code?: string }).code, 'UnknownDispatch')

    const { facade } = app
    const bot = await facade.bots.create({
      name: 'Ada', workingDirs: [repo],
      agent: { kind: 'cli-acp', command: process.execPath, args: [fakeAcpServer, '--mode', 'worker-cli'] },
    })
    const room = await facade.rooms.create({ name: 'workroom', memberIds: [bot.id], replyMode: 'mentions' })
    const item = await facade.items.create({ roomId: room.id, ownerBotId: bot.id, title: 'ship the fix', actor: { kind: 'human' } })
    // The human's item creation wakes the bot once (ADR-8); let that turn land before the worker runs.
    await waitFor(() => facade.turns.list(), (all) => all.some((turn) => turn.trigger.kind === 'wake' && turn.state === 'done'), 'creation wake done', 15_000)

    const dispatch = await facade.dispatch.start(bot.id, { roomId: room.id, repo, task: 'make the tests green', itemId: item.id })
    assert.equal(dispatch.repo, repo)
    assert.equal(dispatch.branch, `bot-rooms/${dispatch.id}`)
    assert.ok(dispatch.worktreePath.startsWith(`${repo}/.agents/worktrees/`))
    assert.equal(dispatch.baseCommit, await git(repo, ['rev-parse', 'HEAD']))
    assert.ok(spawn.calls.some((call) => call.spec.cwd === dispatch.worktreePath), 'the worker process runs inside the worktree')
    const workerCall = spawn.calls.find((call) => call.spec.cwd === dispatch.worktreePath)!
    assert.equal(workerCall.spec.env?.DSH_BOT_ROOMS_DISPATCH_ID, dispatch.id)
    assert.equal(workerCall.spec.env?.DSH_BOT_ROOMS_BOT_ID, bot.id)

    await waitFor(() => facade.dispatch.get(dispatch.id)?.state, (state) => state === 'succeeded', 'dispatch succeeded', 15_000)
    // The record settles first (I8 exactly-once); the card is its projection and lands one system-queue turn later.
    const card = await waitFor(
      async () => (await facade.posts.page(room.id)).find((post) => post.dispatchId === dispatch.id && post.card?.type === 'worker'),
      (post) => post?.card?.state === 'done', 'worker card done', 15_000,
    )
    assert.ok(card !== undefined && card.card?.type === 'worker', 'the worker card exists')
    assert.deepEqual(card.card.steps?.map((step) => step.text), ['read the task', 'ran the tests'])
    assert.equal(facade.dispatch.get(dispatch.id)?.reason, 'did: ran; found: nothing; remains: nothing')
    assert.ok(logs.some((entry) => entry.event === 'dispatch.done' && entry.data.state === 'succeeded'))

    // The report is exactly once (I8): the CLI refuses a second worker-done.
    const again = await fetch(`${origin}/dsh-bot-rooms/cli/worker-done`, { method: 'POST', headers: { [CLI_TOKEN_HEADER]: token, 'content-type': 'application/json' }, body: JSON.stringify({ dispatchId: dispatch.id, subject: 'again', body: '' }) })
    const againBody = await again.json() as { ok: boolean; code?: string }
    assert.equal(againBody.ok, false)
    assert.equal(againBody.code, 'AlreadyReported')

    // A4.1 → A5: the item got its worker event (noted after the card) and the owner bot was woken for it.
    const commented = await waitFor(
      () => facade.items.events(item.id).find((event) => event.kind === 'commented'),
      (event) => event !== undefined, 'item commented event', 15_000,
    )
    assert.ok(commented !== undefined, 'the item carries the worker event')
    assert.equal(commented.data.dispatchId, dispatch.id)
    await waitFor(() => facade.items.events(item.id).find((event) => event.kind === 'commented')?.mail?.state, (state) => state === 'sent', 'mail sent', 15_000)
    const wakeTurns = await waitFor(
      () => facade.turns.list(),
      (all) => all.some((turn) => turn.roomId === room.id && turn.trigger.kind === 'wake' && turn.state === 'done'),
      'wake turn done',
      15_000,
    )
    const wake = wakeTurns.find((turn) => turn.trigger.kind === 'wake')!
    assert.equal(wake.botId, bot.id)
    // The wake turn ran on the bot's own process (echo path), not on the worker's.
    assert.equal(spawn.calls.length, 2, 'one process for the bot, one for the worker')
    const replies = (await facade.posts.page(room.id)).filter((post) => post.author.kind === 'bot' && post.kind === 'message')
    assert.ok(replies.some((reply) => reply.turnOpId === wake.operationId && reply.text.startsWith('turn ')))

    // I6 close guard: with the dispatch settled the item can close; while a worker ran it could not.
    assert.deepEqual(app.dispatch.openWorkOf(item.id), { workers: [] })
    await facade.items.transition(item.id, 'done', { kind: 'bot', botId: bot.id })
    assert.equal(facade.items.get(item.id)?.status, 'done')

    // The `dispatch` verb: an external-CLI bot starts a worker of its own over the same route (the room by name, linked to an
    // item), and the whole chain runs again for it — progress, worker-done, the card, the settlement, the item event and the wake.
    const second = await facade.items.create({ roomId: room.id, ownerBotId: bot.id, title: 'ship it again', actor: { kind: 'human' } })
    await waitFor(() => facade.turns.list(), (all) => all.filter((turn) => turn.trigger.kind === 'wake' && turn.state === 'done').length >= 2, 'second creation wake done', 15_000)
    const started = await fetch(`${origin}/dsh-bot-rooms/cli/dispatch`, { method: 'POST', headers: { [CLI_TOKEN_HEADER]: token, 'content-type': 'application/json' }, body: JSON.stringify({ botId: bot.id, roomId: 'workroom', repo, task: 'make the tests green again', itemId: second.id }) })
    const startedBody = await started.json() as { ok: boolean; code?: string; result?: { dispatchId: string; branch: string; state: string } }
    assert.equal(startedBody.ok, true, startedBody.code)
    assert.equal(startedBody.result?.state, 'running')
    assert.equal(startedBody.result?.branch, `bot-rooms/${startedBody.result?.dispatchId ?? ''}`)
    assert.equal(facade.dispatch.get(startedBody.result?.dispatchId ?? '')?.itemId, second.id, 'the item link travels with the verb')
    await waitFor(() => facade.dispatch.get(startedBody.result?.dispatchId ?? '')?.state, (state) => state === 'succeeded', 'the dispatched worker succeeded', 15_000)
    // The record settles before the card patch and the log line (I8 ordering): wait for the line, do not read it the moment the state flips.
    await waitFor(() => logs.some((entry) => entry.event === 'dispatch.done' && entry.data.dispatchId === startedBody.result?.dispatchId), (found) => found, 'dispatch.done logged for the dispatched worker', 15_000)
    await waitFor(() => facade.items.events(second.id).find((event) => event.kind === 'commented')?.data.dispatchId, (id) => id === startedBody.result?.dispatchId, 'the linked item carries the worker event', 15_000)
  })
})
