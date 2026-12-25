/**
 * #28: a cli-acp child that exits before answering `session/new` leaves the turn's failure post with the child's
 * exit code and the redacted stderr tail, not only "peer closed the stream"; the BackendOpenError prefix appears once.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createApp, type Log } from '../../host/app/index.ts'
import { createBackends } from '../../host/backends/index.ts'
import { createNodeSpawn } from '../cli-acp/helpers/node-spawn.ts'
import { commandId, waitFor } from '../helpers/app-harness.ts'
import { createHarness } from '../storage/helpers/harness.ts'

const TOKEN = 'tk-acp-open-failure-secret'

function exitsBeforeSessionNew(): string {
  return [
    'const lines=require("node:readline").createInterface({input:process.stdin});',
    'lines.on("line",(l)=>{const m=JSON.parse(l);',
    'if(m.method==="initialize")console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{protocolVersion:1}}));',
    'else if(m.method==="session/new"){process.stderr.write("fatal: model credentials missing token="+process.env.DSH_BOT_ROOMS_TOKEN+"\\n");process.exit(3)}})',
  ].join('')
}

describe('cli-acp open failure · #28', () => {
  it('a child that exits before session/new puts its exit code and redacted stderr tail into the turn\'s failure post', async () => {
    const spawn = createNodeSpawn()
    const harness = await createHarness()
    try {
      const storage = await harness.open()
      const log: Log = () => undefined
      const backends = createBackends({
        ctx: { on: () => () => undefined, get: () => undefined } as never,
        log,
        readSoul: async () => '',
        readMemory: async () => '',
        cliAcp: {
          enabled: true,
          spawn,
          limits: { handshakeTimeoutMs: 2_000, eofGraceMs: 500, terminateGraceMs: 500, idleDisposeMs: 60_000, idleRecheckMs: 50 },
          issueToken: () => TOKEN,
          revokeToken: () => undefined,
          fallbackCwd: () => harness.home,
        },
      })
      const app = createApp(storage, backends, { log })
      try {
        await app.recover()
        const bot = await app.facade.bots.create({
          name: 'Ada',
          agent: { kind: 'cli-acp', command: process.execPath, args: ['-e', exitsBeforeSessionNew()] },
        })
        const room = await app.facade.rooms.create({ name: 'open-failure', memberIds: [bot.id], replyMode: 'bot', designatedBotId: bot.id })
        const posted = await app.facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Ada hello', commandId: commandId() })
        const operationId = posted.turns[0]?.operationId
        assert.ok(operationId !== undefined, 'the bot got a turn')
        await waitFor(() => app.facade.turns.get(operationId)?.state, (state) => state === 'failed', 'the turn failed to open', 15_000)
        const posts = await waitFor(
          () => app.facade.posts.page(room.id),
          (list) => list.some((post) => post.kind === 'system' && post.text.includes('回合失败')),
          'the failure post',
        )
        const failure = posts.find((post) => post.kind === 'system' && post.text.includes('回合失败'))
        assert.ok(failure !== undefined)
        assert.match(failure.text, /backend open failed/u)
        assert.match(failure.text, /agent exited with code 3/u)
        assert.match(failure.text, /fatal: model credentials missing/u)
        assert.match(failure.text, /token=\[token\]/u)
        assert.equal(failure.text.includes(TOKEN), false, 'the minted CLI token never reaches a room post')
        assert.equal(failure.text.includes('BackendOpenError: BackendOpenError'), false, 'one prefix only')
        assert.match(failure.text, /BackendOpenError\(protocol\): session:/u)
      } finally {
        await app.dispose()
      }
    } finally {
      await harness.cleanup()
    }
  })
})
