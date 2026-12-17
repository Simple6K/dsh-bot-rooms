/**
 * S6 · 「总是允许此工具」 on a ccb-dev / claude-code approval card is real, not decorative: through the real composition
 * root, a stream-json bot's permission request becomes an approval card; the human allows it with 「always allow」 → the
 * allowlist (`host/approval`) is written; the next request of the same tool is allowed by the backend without a card
 * (the registry hands `isAllowed` to the stream-json backend exactly as it does to cli-acp). Anything outside the
 * allowlist is still a card — the allowlist is a recorded human decision, never a default.
 */
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { describe, it, type TestContext } from 'node:test'
import type { CliPromptReply } from '../../shared/protocol/cli.ts'
import { CLI_ENV } from '../../shared/protocol/cli.ts'
import { createApp, type BotRoomsApp, type Log } from '../../host/app/index.ts'
import { createBackends } from '../../host/backends/index.ts'
import type { PromptRequestInfo } from '../../host/backends/claude-stream-json/index.ts'
import { commandId, waitFor } from '../helpers/app-harness.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { startPromptHost } from './helpers/prompt-host.ts'

const fakeClaude = fileURLToPath(new URL('./helpers/fake-claude.mjs', import.meta.url))
const LIMITS = { exitGraceMs: 2_000, terminateGraceMs: 1_000, idleDisposeMs: 60_000, idleRecheckMs: 50 }
const WRITE = { tool_name: 'Write', tool_use_id: 'toolu_w', input: { file_path: '/tmp/allow.txt', content: 'hello' } }
const BASH = { tool_name: 'Bash', tool_use_id: 'toolu_b', input: { command: 'echo hi' } }

async function setup(t: TestContext): Promise<{ readonly app: BotRoomsApp; readonly logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> }> {
  const storage = await createHarness()
  let backends: ReturnType<typeof createBackends> | undefined
  const host = await startPromptHost(async (botId, request) => backends?.prompt?.(botId, request as PromptRequestInfo) ?? ({ behavior: 'deny', message: 'the registry is not built yet' }))
  const spawn = createNodeSpawn()
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const log: Log = (event, data) => { logs.push({ event, data }) }
  let app: BotRoomsApp | undefined
  backends = createBackends({
    ctx: { on: () => () => undefined, get: () => undefined } as never,
    log,
    readSoul: async (botId) => app?.facade.bots.readSoul(botId) ?? '',
    readMemory: async (botId) => app?.facade.bots.readMemory(botId) ?? '',
    isAllowed: (botId, toolName) => app?.facade.approval.isAllowed(botId, toolName) ?? false,
    claudeStreamJson: {
      spawn, limits: LIMITS,
      env: () => ({ [CLI_ENV.url]: host.origin }),
      issueToken: (identity) => host.issueToken(identity.botId), revokeToken: (token) => host.revokeToken(token),
      knownSession: (botId, _roomId) => {
        const record = app?.storage.backends.get(botId)
        return record?.kind === 'ccb-dev' ? record.sessions[0]?.sessionId : undefined
      },
      onSession: (botId, _roomId, sessionId) => { void app?.storage.backends.replace(botId, { botId, kind: 'ccb-dev', sessions: [{ roomId: _roomId ?? 'room-1', sessionId }], workers: [] }) },
    },
  })
  app = createApp(await storage.open(), backends, { log, sleep: async () => undefined })
  await app.recover()
  t.after(async () => {
    await app?.dispose()
    await host.close()
    await storage.cleanup()
  })
  return { app, logs }
}

const replies = (app: BotRoomsApp, roomId: string) => app.facade.posts.page(roomId).then((posts) => posts.filter((post) => post.author.kind === 'bot' && post.kind === 'message'))
const cards = (app: BotRoomsApp, roomId: string) => app.facade.posts.page(roomId).then((posts) => posts.filter((post) => post.card?.type === 'approval'))

describe('S6 · the allowlist behind 「总是允许此工具」 reaches the stream-json backend', () => {
  it('allow + always allow → the allowlist is written; the next Write is allowed without a card, a Bash still gets one', async (t: TestContext) => {
    const { app, logs } = await setup(t)
    const { facade } = app
    const bot = await facade.bots.create({
      name: 'Cara',
      agent: { kind: 'ccb-dev', command: process.execPath, args: [fakeClaude, '--mode', 'prompt', '--prompt-requests', JSON.stringify([WRITE, BASH])] },
    })
    const room = await facade.rooms.create({ name: 'room-Cara', memberIds: [bot.id], replyMode: 'mentions' })

    const first = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Cara write it', commandId: commandId() })
    void first
    // The CLI asks one request at a time, so the cards come one after another.
    const writeCard = await waitFor(() => cards(app, room.id), (list) => list.length === 1, 'the Write card of the first turn').then((list) => list[0]!)
    assert.equal(writeCard.card?.type === 'approval' ? writeCard.card.toolName : '', 'Write', 'nothing is in the allowlist yet: the request is a card')
    assert.equal(facade.approval.isAllowed(bot.id, 'Write'), false)
    assert.ok(writeCard.card?.type === 'approval' && writeCard.card.callId !== undefined)
    await facade.approval.decide(writeCard.card.callId!, 'allow', true)
    assert.equal(facade.approval.isAllowed(bot.id, 'Write'), true, 'the ticked box wrote the allowlist for this bot and tool')
    const bashCard = await waitFor(() => cards(app, room.id), (list) => list.length === 2, 'the Bash card of the first turn').then((list) => list[1]!)
    assert.equal(bashCard.card?.type === 'approval' ? bashCard.card.toolName : '', 'Bash')
    assert.ok(bashCard.card?.type === 'approval' && bashCard.card.callId !== undefined)
    await facade.approval.decide(bashCard.card.callId!, 'allow')
    assert.equal(facade.approval.isAllowed(bot.id, 'Bash'), false, 'a plain allow writes nothing')
    const firstReplies = await waitFor(() => replies(app, room.id), (list) => list.length === 1, 'the first reply')
    assert.match(firstReplies[0]!.text, /PROMPT-REPLIES/u)

    const before = firstReplies[0]!.seq
    await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Cara again', commandId: commandId() })
    // Second turn: the Write is allowed by the allowlist without a card, so the first new card is the Bash one.
    const bashAgain = await waitFor(() => cards(app, room.id), (list) => list.some((post) => post.seq > before), 'the Bash card of the second turn').then((list) => list.find((post) => post.seq > before)!)
    assert.equal(bashAgain.card?.type === 'approval' ? bashAgain.card.toolName : '', 'Bash', 'only the tool outside the allowlist became a card again')
    assert.ok(bashAgain.card?.type === 'approval' && bashAgain.card.callId !== undefined)
    await facade.approval.decide(bashAgain.card.callId!, 'reject')
    const secondReplies = await waitFor(() => replies(app, room.id), (list) => list.length === 2, 'the second reply')
    // The fake's reply text carries the JSON-in-JSON replies it got from the prompt server.
    const line = secondReplies.find((post) => post.seq > before)!.text.split('\n').find((text) => text.startsWith('PROMPT-REPLIES ')) ?? 'PROMPT-REPLIES []'
    const got = (JSON.parse(line.slice('PROMPT-REPLIES '.length)) as Array<{ readonly text: string }>).map((entry) => JSON.parse(entry.text) as CliPromptReply)
    assert.deepEqual(got, [{ behavior: 'allow', updatedInput: WRITE.input }, { behavior: 'deny', message: 'the human rejected the request' }], 'the Write went through on the allowlist with its own input; the Bash got the human\'s reject')
    assert.deepEqual(logs.filter((entry) => entry.event === 'backend.promptAllowedByAllowlist').map((entry) => [entry.data.botId, entry.data.toolName]), [[bot.id, 'Write']])
    assert.equal(logs.some((entry) => entry.event === 'backend.promptAllowedByAllowlist' && entry.data.toolName === 'Bash'), false)
    assert.equal((await cards(app, room.id)).filter((post) => post.seq > before).length, 1, 'no second Write card')
    await waitFor(() => facade.turns.list().length, (count) => count === 2, 'both turns recorded')
    assert.equal(facade.turns.list().every((turn) => turn.state === 'done'), true, 'both turns settled')
  })
})
