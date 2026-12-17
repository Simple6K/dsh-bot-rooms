/**
 * S7 acceptance: the approval card loop through the real composition root with a cli-acp bot and
 * a fake ACP agent (design 4.1 审批链, A5 F7 / F8 / F9, I19). `session/request_permission` →
 * `sink.onApproval` Promise held by turns → `approval-requested` card → human `approval.decide` →
 * `turns.resolveApproval` → the agent receives the selected option → reply post; a cancel while
 * the card is pending settles the resolver `cancelled` (F9); "always allow" writes the allowlist
 * so the next request never reaches the human; the config switch marks the bot「后端不可用」.
 */
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { EventBus } from '../../host/api/eventBus.ts'
import { createApiService } from '../../host/api/service.ts'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import { createBackends } from '../../host/backends/index.ts'
import type { Storage } from '../../host/storage/index.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { commandId, waitFor } from '../helpers/app-harness.ts'
import { createNodeSpawn, fakeAcpServer } from './helpers/node-spawn.ts'

const LIMITS = { handshakeTimeoutMs: 5_000, cancelGraceMs: 1_000, eofGraceMs: 500, terminateGraceMs: 500, idleDisposeMs: 60_000, idleRecheckMs: 50 }

interface Built {
  readonly app: BotRoomsApp
  readonly spawn: ReturnType<typeof createNodeSpawn>
  readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
}

async function build(storage: Storage, options: { readonly enabled?: boolean } = {}): Promise<Built> {
  const spawn = createNodeSpawn()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const log: Log = (event, data) => { logs.push({ event, data }) }
  let app: BotRoomsApp | undefined
  const backends = createBackends({
    ctx: { on: () => () => undefined, get: () => undefined } as never,
    log,
    readSoul: async (botId) => app?.facade.bots.readSoul(botId) ?? '',
    readMemory: async (botId) => app?.facade.bots.readMemory(botId) ?? '',
    knownSession: () => undefined,
    isAllowed: (botId, toolName) => app?.facade.approval.isAllowed(botId, toolName) ?? false,
    cliAcp: {
      enabled: options.enabled,
      spawn,
      limits: LIMITS,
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
  return { app, spawn, logs }
}

/** Builds the real composition root over a fresh storage; teardown disposes the app before closing the domain. */
async function setup(t: TestContext, options: { readonly enabled?: boolean } = {}): Promise<Built> {
  const storage = await createHarness()
  const built = await build(await storage.open(), options)
  t.after(async () => {
    await built.app.dispose()
    await storage.cleanup()
  })
  return built
}

// `--echo-full`: the reply carries the whole prompt, so the test can see what the agent was told.
const agent = { kind: 'cli-acp' as const, command: process.execPath, args: [fakeAcpServer, '--mode', 'permission', '--echo-full'] }

async function roomWithCliBot(app: BotRoomsApp, name = 'Ada'): Promise<{ readonly botId: string; readonly roomId: string }> {
  const { facade } = app
  const bot = await facade.bots.create({ name, agent })
  const room = await facade.rooms.create({ name: `room-${name}`, memberIds: [bot.id], replyMode: 'mentions' })
  return { botId: bot.id, roomId: room.id }
}

async function approvalCard(app: BotRoomsApp, roomId: string, afterSeq: number) {
  return waitFor(
    () => app.facade.posts.page(roomId),
    (posts) => posts.some((post) => post.seq > afterSeq && post.card?.type === 'approval'),
    'approval card',
  ).then((posts) => posts.find((post) => post.seq > afterSeq && post.card?.type === 'approval')!)
}

describe('approval card loop with a cli-acp bot', () => {
  it('allow → the agent gets allow_once and the reply lands; reject → reject_once; both cards follow the decision', async (t: TestContext) => {
    const { app, spawn, logs } = await setup(t)
    const { facade } = app
    const { botId, roomId } = await roomWithCliBot(app)
    await facade.bots.writeSoul(botId, 'You are Ada.')

    const first = await facade.rooms.post({ roomId, authorId: 'human', text: '@Ada run the tests', commandId: commandId() })
    assert.equal(first.audience.length, 1)
    const card1 = await approvalCard(app, roomId, first.post.seq)
    assert.equal(card1.card?.state, 'pending')
    // The card id is minted by the host (turn-scoped); the agent's tool call id only names the call inside it (I19).
    const callId1 = card1.card?.type === 'approval' ? card1.card.callId : undefined
    assert.equal(typeof callId1, 'string')
    assert.ok(callId1!.startsWith(`${first.turns[0]!.operationId}#`), callId1)
    assert.ok(callId1!.endsWith('call-1'), callId1)
    assert.equal(card1.card?.type === 'approval' ? card1.card.toolName : undefined, 'bash')
    assert.deepEqual(facade.approval.pending().map((meta) => meta.callId), [callId1])
    await facade.approval.decide(callId1!, 'allow')
    await waitFor(() => facade.posts.page(roomId), (posts) => posts.some((post) => post.author.kind === 'bot' && post.text.startsWith('permission:selected:opt-allow ')), 'allowed reply')
    // The approval card is authored by the bot too; the reply is the bot's message post.
    const reply = (await facade.posts.page(roomId)).find((post) => post.author.kind === 'bot' && post.kind === 'message')!
    assert.ok(reply.text.includes('You are Ada.'), 'the persona was written into the prompt (R11)')
    assert.ok(reply.text.includes('@Ada run the tests'), 'the turn body reached the agent')
    assert.equal(facade.posts.get(card1.id)?.card?.state, 'allowed')
    assert.equal(facade.turns.get(first.turns[0]!.operationId)?.state, 'done')
    assert.equal(facade.approval.pending().length, 0)
    assert.ok(logs.some((entry) => entry.event === 'backend.open' && entry.data.kind === 'cli-acp'))
    const stored = app.storage.backends.get(botId)
    assert.equal(stored?.kind, 'cli-acp')
    assert.equal(typeof stored?.sessions[0]?.sessionId, 'string')

    const seq = reply.seq
    const second = await facade.rooms.post({ roomId, authorId: 'human', text: '@Ada again', commandId: commandId() })
    void second
    const card2 = await approvalCard(app, roomId, seq)
    await facade.approval.decide(card2.card?.type === 'approval' ? card2.card.callId! : '', 'reject')
    await waitFor(() => facade.posts.page(roomId), (posts) => posts.some((post) => post.author.kind === 'bot' && post.text.startsWith('permission:selected:opt-reject ')), 'rejected reply')
    assert.equal(facade.posts.get(card2.id)?.card?.state, 'rejected')
    assert.equal(spawn.calls.length, 1, 'one process serves every turn of the bot')
  })

  it('F9: cancelling the turn while the card is pending settles the resolver cancelled, cancels the card, and the agent sees the cancel', async (t: TestContext) => {
    const { app } = await setup(t)
    const { facade } = app
    const { roomId } = await roomWithCliBot(app, 'Bea')
    const posted = await facade.rooms.post({ roomId, authorId: 'human', text: '@Bea run', commandId: commandId() })
    const card = await approvalCard(app, roomId, posted.post.seq)
    await facade.turns.cancel(posted.turns[0]!.operationId)
    // settle → card sweep → system post all run inside the turn-finished executor command.
    const posts = await waitFor(() => facade.posts.page(roomId), (list) => list.some((post) => post.kind === 'system' && post.text.includes('已取消')), 'cancel system post')
    assert.equal(facade.turns.get(posted.turns[0]!.operationId)?.state, 'cancelled')
    assert.equal(facade.posts.get(card.id)?.card?.state, 'cancelled')
    assert.equal(facade.approval.pending().length, 0)
    assert.equal(posts.filter((post) => post.author.kind === 'bot' && post.kind === 'message').length, 0, 'no reply post')
    assert.ok(posts.some((post) => post.kind === 'system' && post.text.includes('已取消')))
  })

  it('"always allow" writes the allowlist; the next permission never reaches the human', async (t: TestContext) => {
    const { app } = await setup(t)
    const { facade } = app
    const { botId, roomId } = await roomWithCliBot(app, 'Cara')
    const first = await facade.rooms.post({ roomId, authorId: 'human', text: '@Cara go', commandId: commandId() })
    const card = await approvalCard(app, roomId, first.post.seq)
    await facade.approval.decide(card.card?.type === 'approval' ? card.card.callId! : '', 'allow', true)
    assert.equal(facade.approval.isAllowed(botId, 'bash'), true)
    await waitFor(() => facade.posts.page(roomId), (posts) => posts.some((post) => post.author.kind === 'bot' && post.kind === 'message'), 'first reply')
    const replySeq = (await facade.posts.page(roomId)).find((post) => post.author.kind === 'bot' && post.kind === 'message')!.seq
    const second = await facade.rooms.post({ roomId, authorId: 'human', text: '@Cara go again', commandId: commandId() })
    void second
    const replies = await waitFor(() => facade.posts.page(roomId), (posts) => posts.filter((post) => post.author.kind === 'bot' && post.kind === 'message').length === 2, 'second reply')
    assert.equal(replies.some((post) => post.seq > replySeq && post.card?.type === 'approval'), false, 'no second card')
    assert.equal(facade.approval.pending().length, 0)
  })

  it('with the cli-acp switch off the bot has no backend: its turn fails visibly and the DTO says backendUnavailable', async (t: TestContext) => {
    const { app, logs } = await setup(t, { enabled: false })
    const { facade } = app
    const { botId, roomId } = await roomWithCliBot(app, 'Dan')
    assert.equal(app.backends.backendFor(facade.bots.get(botId)!), undefined)
    assert.ok(logs.some((entry) => entry.event === 'backend.disabled'))
    await facade.rooms.post({ roomId, authorId: 'human', text: '@Dan hi', commandId: commandId() })
    const posts = await waitFor(() => facade.posts.page(roomId), (list) => list.some((post) => post.kind === 'system' && post.text.includes('回合失败')), 'failure post')
    assert.ok(posts.find((post) => post.kind === 'system')?.text.includes('BackendUnavailable'))
    const bus = new EventBus({ onFault: () => undefined })
    const service = createApiService({ app, atSeq: () => bus.latest, epoch: () => bus.epoch, backendAvailable: (bot) => app.backends.backendFor(bot) !== undefined })
    assert.equal(service.state(undefined).bots.find((bot) => bot.id === botId)?.backendUnavailable, true)
  })
})
