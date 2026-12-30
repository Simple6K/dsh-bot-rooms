/**
 * Real `agy acp` end-to-end integration test through `createApp` + `createBackends` + loopback HTTP MCP
 * (`/dsh-bot-rooms/cli/mcp`):
 * 1. Turn 1: persona via `_meta.antigravity.systemPrompt.append`, `room_memory_write` over Streamable HTTP MCP
 *    (auto-approved without popping a shell approval card), session id persisted to `backends` table;
 * 2. Turn 2: `session/resume` on the persisted session id + `room_ask_user` question card round-trip;
 * 3. Fork turn: cross-process `session/fork` inheriting the conversation context.
 *
 * Skips cleanly when `agy` is neither on `PATH` nor at `~/.local/bin/agy`, or when `agy` is not signed in.
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { describe, it } from 'node:test'
import { createApp, type BotRoomsApp } from '../../host/app/index.ts'
import { resolveAntigravityCommand } from '../../host/backends/antigravity/args.ts'
import { createBackends, createEffectivePermission } from '../../host/backends/index.ts'
import { createCliDispatcher, createCliIdentityRegistry, generateToken, registerCliRoutes, type CliRequest } from '../../host/cli/index.ts'
import type { ApiResponse } from '../../host/api/routes.ts'
import { createSessionRow } from '../../host/session-row.ts'
import { CLI_MCP_ROUTE } from '../../shared/protocol/routes.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { commandId, waitFor } from '../helpers/app-harness.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { findCli, freshCwd, mask } from './helpers/real-cli.ts'

const resolvedAgy = findCli('agy') ?? (() => {
  const candidate = resolveAntigravityCommand('agy')
  return candidate !== 'agy' ? candidate : undefined
})()

const skipReason = resolvedAgy === undefined ? 'agy CLI is not installed on PATH or ~/.local/bin/agy' : undefined

describe('real agy acp · persona, HTTP MCP memory + question card, session resume and fork', () => {
  it('runs a two-turn conversation with MCP tools and a fork turn on a real agy acp', {
    skip: skipReason,
    timeout: 180_000,
  }, async (t) => {
    const cwd = freshCwd(t, 'rooms-agy-')
    const h = await createHarness()
    t.after(() => h.cleanup())
    const storage = await h.open()
    let app: BotRoomsApp
    const spawn = createNodeSpawn()
    const identities = createCliIdentityRegistry()
    const globalToken = generateToken()
    let origin = ''

    const row = createSessionRow({
      storageOf: () => storage.backends,
      kindOf: (id) => storage.bots.get(id)?.agent.kind,
      turnsOf: () => app.facade.turns,
      log: () => undefined,
    })

    const backends = createBackends({
      ctx: { on: () => () => undefined, get: () => undefined } as never,
      readSoul: (id) => app.facade.bots.readSoul(id),
      readMemory: (id) => app.facade.bots.readMemory(id),
      isAllowed: (botId, tool) => app.facade.approval.isAllowed(botId, tool),
      effectivePermission: createEffectivePermission({
        bot: (id) => app.facade.bots.get(id),
        room: (id) => app.facade.rooms.get(id),
      }),
      antigravity: {
        spawn,
        mcpUrl: () => `${origin}${CLI_MCP_ROUTE}`,
        knownSession: row.knownSessionOf('antigravity'),
        onSession: (botId, roomId, sessionId) => row.record('antigravity', botId, roomId, sessionId),
        issueToken: (id) => identities.issue(id),
        revokeToken: (tok) => identities.revoke(tok),
      },
    })

    app = createApp(storage, backends, { log: () => undefined })
    t.after(() => app.dispose())
    await app.recover()

    const routes = new Map<string, (req: CliRequest, res: ApiResponse) => Promise<void>>()
    const disposeRoutes = registerCliRoutes({
      register(route) {
        if ('handler' in route) {
          routes.set(route.path, route.handler as unknown as (req: CliRequest, res: ApiResponse) => Promise<void>)
        }
        return () => { routes.delete(route.path) }
      },
    }, {
      token: globalToken,
      resolveIdentity: identities.resolve,
      dispatch: createCliDispatcher({ app }),
      onMcpQuestion: backends.askMcpQuestion,
    })
    t.after(() => { disposeRoutes() })

    const server = createServer((req, res) => {
      const pathOnly = (req.url ?? '').split('?')[0] ?? ''
      const handler = routes.get(pathOnly)
      if (!handler) {
        res.writeHead(404).end()
        return
      }
      void handler(req as unknown as CliRequest, res as unknown as ApiResponse)
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => { server.close() })
    const addr = server.address()
    assert.ok(addr && typeof addr !== 'string')
    origin = `http://127.0.0.1:${String(addr.port)}`

    const { bots, rooms, turns, posts } = app.facade
    const bot = await bots.create({
      name: 'Agy',
      agent: { kind: 'antigravity', command: 'agy', args: [] },
    })
    await bots.writeSoul(bot.id, 'System rule: Your secret badge is LOTUS_77.')
    const room = await rooms.create({
      name: 'AgyRoom',
      memberIds: [bot.id],
      replyMode: 'mentions',
      defaultWorkingDir: cwd,
    })

    // Turn 1: write memory via HTTP MCP + echo secret badge from systemPrompt.append.
    await rooms.post({
      roomId: room.id,
      authorId: 'human',
      commandId: commandId(),
      text: '@Agy Call room_memory_write with delta="real-mcp-note-1", then reply with your secret badge and the wordTOKEN_SAVED.',
    })
    const firstTurns = await waitFor(
      () => turns.list(room.id),
      (list) => list.length === 1 && list[0]!.state !== 'reserved' && list[0]!.state !== 'delivered',
      'turn 1 settled',
      120_000,
    )
    if (firstTurns[0]!.state === 'failed') {
      const page = await posts.page(room.id)
      const errPost = page.find((p) => p.kind === 'system')
      if (errPost && /not signed in|Authentication required/iu.test(errPost.text)) {
        t.skip(`agy is not signed in: ${mask(errPost.text)}`)
        return
      }
      assert.fail(`turn 1 failed: ${mask(errPost?.text ?? 'unknown')}`)
    }
    assert.equal(firstTurns[0]!.state, 'done')
    const reply1 = await waitFor(
      async () => (await posts.page(room.id)).find((p) => p.author.kind === 'bot' && p.kind === 'message'),
      (p) => p !== undefined,
      'turn 1 bot post',
    )
    assert.match(reply1!.text, /LOTUS_77/)
    assert.match(await bots.readMemory(bot.id), /real-mcp-note-1/)
    const sessionId1 = row.knownSessionOf('antigravity')(bot.id, room.id)
    assert.ok(sessionId1 && sessionId1.length > 0, 'session id persisted')
    assert.equal((await posts.page(room.id)).some((p) => p.card?.type === 'approval'), false, 'built-in MCP tool raised no approval card')

    // Turn 2: resumed session + room_ask_user question card answered in the room!
    await rooms.post({
      roomId: room.id,
      authorId: 'human',
      commandId: commandId(),
      text: '@Agy Call room_ask_user with one question "Color?" and options [{"label":"teal"},{"label":"amber"}], then reply with the chosen color and the secret badge we used in turn 1.',
    })
    const qCardPost = await waitFor(
      async () => (await posts.page(room.id)).find((p) => p.card?.type === 'question' && p.card.state === 'open'),
      (p) => p !== undefined,
      'question card posted',
      90_000,
    )
    assert.ok(qCardPost?.card?.type === 'question' && qCardPost.card.callId !== undefined)
    await app.rooms.enqueue({
      type: 'question-answer',
      roomId: qCardPost.roomId,
      postId: qCardPost.id,
      callId: qCardPost.card.callId,
      answers: ['amber'],
      choices: [['amber']],
      reject: false,
    }, 'user')
    await waitFor(
      () => turns.list(room.id),
      (list) => list.length === 2 && list.every((entry) => entry.state === 'done'),
      'turn 2 done',
      90_000,
    )
    const botReplies = await waitFor(
      async () => (await posts.page(room.id)).filter((p) => p.author.kind === 'bot' && p.kind === 'message'),
      (list) => list.length === 2,
      'turn 2 reply posted',
    )
    assert.match(botReplies[1]!.text, /amber/i)
    assert.match(botReplies[1]!.text, /LOTUS_77/)
    assert.equal(row.knownSessionOf('antigravity')(bot.id, room.id), sessionId1, 'turn 2 resumed the same sessionId')

    // Fork check directly on backend: cross-process `session/fork` inherits the 2-turn transcript.
    const agyBackend = backends.backendFor(bots.get(bot.id)!)!
    const forkSession = await agyBackend.open({
      bot: bots.get(bot.id)!,
      cwd,
      roomId: room.id,
      fork: { turnOpId: 'turn:fork:real' },
    }, {
      onStatus() {},
      async onProgress() {},
      async onApproval() { return 'rejected' },
    })
    const forkReply = await forkSession.deliver({
      operationId: 'turn:fork:real',
      trigger: { kind: 'post', roomId: room.id, postId: 'pfork' },
      body: 'What color did I just pick in the question card? Reply with that single word only.',
      catchUp: '',
    }, AbortSignal.timeout(90_000))
    assert.match(forkReply.text, /amber/i)
    assert.equal(row.knownSessionOf('antigravity')(bot.id, room.id), sessionId1, 'fork did not overwrite trunk sessionId')
  })
})
