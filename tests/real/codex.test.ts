/** Real Codex process, isolated home, local Responses fixture. Opt in with the exact executable to verify. */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { createApp, type BotRoomsApp } from '../../host/app/index.ts'
import { createBackends } from '../../host/backends/index.ts'
import { createCliDispatcher } from '../../host/cli/index.ts'
import { createSessionRow } from '../../host/session-row.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { commandId, waitFor } from '../helpers/app-harness.ts'
import { createHarness } from '../storage/helpers/harness.ts'
import { freshCwd } from './helpers/real-cli.ts'

const command = process.env.BOT_ROOMS_TEST_CODEX
test('Codex app-server · room mention, memory tool, reply and thread resume', {
  skip: command ? false : 'set BOT_ROOMS_TEST_CODEX to an absolute Codex executable path',
  timeout: 60_000,
}, async t => {
  const home = freshCwd(t, 'rooms-codex-')
  const requests: string[] = []
  const server = createServer(async (req, res) => {
    if (req.url !== '/v1/responses') { res.writeHead(404).end(); return }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const n = requests.push(Buffer.concat(chunks).toString())
    res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' })
    const event = (type: string, fields: object) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n')
    const item = n === 1
      ? { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'room_memory_write', arguments: '{"delta":"fixture note"}' }
      : { id: 'msg_' + n, type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'reply ' + n }] }
    event('response.created', { response: { id: 'r' + n, object: 'response', status: 'in_progress', output: [] } })
    event('response.output_item.added', { output_index: 0, item })
    event('response.output_item.done', { output_index: 0, item })
    event('response.completed', { response: { id: 'r' + n, status: 'completed', output: [item] } })
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  await writeFile(home + '/config.toml', [
    'model = "gpt-5"', 'model_provider = "fixture"', '[model_providers.fixture]', 'name = "Fixture"', 'requires_openai_auth = false',
    'base_url = "http://127.0.0.1:' + address.port + '/v1"', 'wire_api = "responses"', 'request_max_retries = 0', 'stream_max_retries = 0',
  ].join('\n'))
  const h = await createHarness()
  const storage = await h.open()
  let app: BotRoomsApp
  const spawn = createNodeSpawn()
  const row = createSessionRow({
    storageOf: () => storage.backends, kindOf: id => storage.bots.get(id)?.agent.kind,
    turnsOf: () => app.facade.turns, log: () => undefined,
  })
  const backends = createBackends({
    ctx: {} as never, readSoul: id => app.facade.bots.readSoul(id), readMemory: id => app.facade.bots.readMemory(id),
    cliAcp: { spawn: spec => spawn({ ...spec, env: { CODEX_HOME: home, HOME: home } }) },
    codex: {
      knownSession: row.knownSessionOf('codex'), onSession: (id, room, thread) => row.record('codex', id, room, thread),
      dispatch: (verb, body, identity) => createCliDispatcher({ app })(verb, body, identity),
    },
  })
  app = createApp(storage, backends, { log: () => undefined })
  t.after(async () => { await app.dispose(); await h.cleanup() })
  await app.recover()
  const { bots, rooms, turns, posts } = app.facade
  const bot = await bots.create({ name: 'Codex', agent: { kind: 'codex', command: command!, args: [] } })
  const room = await rooms.create({ name: 'Test', memberIds: [bot.id], replyMode: 'mentions' })
  const ids: string[] = []
  for (const n of [1, 2]) {
    await rooms.post({ roomId: room.id, authorId: 'human', text: '@Codex test ' + n, commandId: commandId() })
    const states = await waitFor(() => turns.list(room.id).map(r => r.state),
      list => list.length === n && list.every(s => s !== 'reserved' && s !== 'delivered'), 'Codex reply', 25_000)
    assert.ok(states.every(s => s === 'done'), JSON.stringify(states))
    // The executor settles the turn before appending the reply.
    await waitFor(() => posts.page(room.id), page => page.some(p => p.text === 'reply ' + (n + 1)), 'posted Codex reply')
    const id = row.knownSessionOf('codex')(bot.id, room.id)
    assert.ok(id)
    ids.push(id)
  }
  assert.equal(ids[0], ids[1])
  assert.match(await bots.readMemory(bot.id), /fixture note/)
  assert.equal(JSON.parse(requests[0]!).model, 'gpt-5', 'empty arguments keep the model configured by the selected CLI')
  assert.ok(requests[0]?.includes('room_memory_write'))
  assert.ok(requests[2]?.includes('reply 2'))
})
