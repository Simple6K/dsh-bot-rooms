/**
 * Unit + fake-ACP + loopback HTTP MCP suite for the Antigravity (`agy acp`) backend (design 016):
 * argv & PATH fallback, refused flags (save + spawn two-gate PI-3), header-only MCP token (never in `process.env`),
 * built-in vs external MCP permission routing, three-level permission modes (`set_mode`, `auto` skip PI-4, `dontAsk`,
 * `allow` rules), `-32000` sign-in guidance, `-32002` session reload fallback, cross-process `session/fork`, worker
 * `resume` / `fresh` fallback, and the `/dsh-bot-rooms/cli/mcp` JSON-RPC route (`room_memory_write` + `room_ask_user`).
 */
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import type { EffectivePermission } from '../../shared/domain/permissions.ts'
import type { Bot } from '../../shared/domain/types.ts'
import { CLI_TOKEN_HEADER } from '../../shared/protocol/cli.ts'
import { createAntigravityBackend, type AntigravityBackendOptions } from '../../host/backends/antigravity/index.ts'
import { allowRuleMatches, buildAntigravityArgv, executorFailureOf, modelsUnavailableIn, resolveAntigravityCommand, systemPromptAppendOf } from '../../host/backends/antigravity/args.ts'
import { TASK_ITEMS_RULE_MCP } from '../../host/backends/itemRule.ts'
import type { SubprocessSpecLike } from '../../host/backends/process.ts'
import { agentRecordOf } from '../../host/bots/index.ts'
import { createCliIdentityRegistry, type CliDispatcher, type CliRequest } from '../../host/cli/index.ts'
import { createMcpRouteHandler, MCP_BOT_SERVER_NAME, MCP_WORKER_SERVER_NAME } from '../../host/cli/mcp.ts'
import type { ApiResponse } from '../../host/api/routes.ts'
import { BackendOpenError, TurnCancelled, TurnFailed, type ApprovalRequest, type BackendSink, type TurnActivityEvent } from '../../host/ports.ts'

const baseBot: Bot = {
  id: 'bot_agy',
  name: 'Aria',
  avatarColor: '#3a7bd9',
  homeDir: '/tmp/home/bot_agy',
  workingDirs: ['/work'],
  paused: false,
  agent: { kind: 'antigravity', command: '/opt/bin/agy', args: ['--agent', 'coder'] },
}

const turnInput = {
  operationId: 'turn:p1:bot_agy',
  trigger: { kind: 'post' as const, roomId: 'r1', postId: 'p1' },
  body: 'hello',
  catchUp: '',
}

interface FakeFrame {
  readonly id?: number
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: unknown
}

function makeFixture(
  t: TestContext,
  extra: Partial<AntigravityBackendOptions> = {},
  script?: (method: string, params: Record<string, unknown>, helpers: {
    readonly n: number
    readonly respond: (result: unknown) => void
    readonly fail: (code: number, message: string) => void
    readonly notify: (method: string, params: unknown) => void
    readonly askClient: (id: number, method: string, params: unknown) => Promise<unknown>
  }) => void,
) {
  const specs: SubprocessSpecLike[] = []
  const rpcCalls: Array<{ readonly n: number; readonly method: string; readonly params: Record<string, unknown> }> = []
  const sessions: string[] = []
  const revoked: string[] = []
  const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const registry = createCliIdentityRegistry()

  const backend = createAntigravityBackend({
    readSoul: async () => 'You are Aria.',
    readMemory: async () => 'Remembered fact.',
    mcpUrl: () => 'http://127.0.0.1:3999/dsh-bot-rooms/cli/mcp',
    issueToken: (id) => registry.issue(id),
    revokeToken: (tok) => { revoked.push(tok); registry.revoke(tok) },
    onSession: (_bot, _room, id) => { sessions.push(id) },
    log: (event, data) => { logs.push({ event, data }) },
    spawn(spec) {
      const n = specs.push(spec)
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const done = Promise.withResolvers<{ exitCode: number; signal: null }>()
      const clientReplies = new Map<number, (result: unknown) => void>()
      let buf = ''
      let currentSession = `sess-${String(n)}`
      const send = (frame: unknown): void => { stdout.write(`${JSON.stringify(frame)}\n`) }
      stdin.on('end', () => {
        stdout.end()
        done.resolve({ exitCode: 0, signal: null })
      })
      stdin.on('data', (chunk: Buffer) => {
        buf += chunk.toString()
        let idx: number
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim()
          buf = buf.slice(idx + 1)
          if (!line) continue
          const msg = JSON.parse(line) as FakeFrame
          if (msg.method === undefined && msg.id !== undefined && clientReplies.has(msg.id)) {
            const resolve = clientReplies.get(msg.id)!
            clientReplies.delete(msg.id)
            resolve(msg.result)
            continue
          }
          if (msg.method === undefined) continue
          const params = msg.params ?? {}
          rpcCalls.push({ n, method: msg.method, params })
          const respond = (result: unknown): void => { if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result }) }
          const fail = (code: number, message: string): void => { if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code, message } }) }
          const notify = (m: string, p: unknown): void => { send({ jsonrpc: '2.0', method: m, params: p }) }
          const askClient = (reqId: number, m: string, p: unknown): Promise<unknown> =>
            new Promise((resolve) => {
              clientReplies.set(reqId, resolve)
              send({ jsonrpc: '2.0', id: reqId, method: m, params: p })
            })
          if (script) {
            script(msg.method, params, { n, respond, fail, notify, askClient })
            continue
          }
          if (msg.method === 'initialize') {
            respond({
              protocolVersion: 1,
              authMethods: [{ id: 'oauth-personal', name: 'Google' }],
              agentCapabilities: {
                loadSession: true,
                sessionCapabilities: { resume: {}, load: {}, fork: {}, close: {} },
              },
            })
          } else if (msg.method === 'session/new') {
            respond({
              sessionId: currentSession,
              modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }] },
            })
          } else if (msg.method === 'session/resume' || msg.method === 'session/load') {
            if (params.sessionId === 'gone') {
              fail(-32002, 'Session not found: gone')
            } else {
              currentSession = String(params.sessionId)
              respond({
                sessionId: currentSession,
                modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }] },
              })
            }
          } else if (msg.method === 'session/fork') {
            currentSession = `fork-of-${String(params.sessionId)}`
            respond({ sessionId: currentSession })
          } else if (msg.method === 'session/set_mode' || msg.method === 'session/close') {
            respond({})
          } else if (msg.method === 'session/prompt') {
            notify('session/update', {
              sessionId: currentSession,
              update: { sessionUpdate: 'tool_call', toolCallId: 'tc_1', name: 'read_file', title: 'Read README.md', rawInput: { Path: 'README.md' } },
            })
            notify('session/update', {
              sessionId: currentSession,
              update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc_1', status: 'completed' },
            })
            notify('session/update', {
              sessionId: currentSession,
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `reply-${String(n)}` } },
            })
            respond({ stopReason: 'end_turn' })
          }
        }
      })
      return {
        stdin,
        stdout,
        done: done.promise,
        terminate() {
          stdout.end()
          done.resolve({ exitCode: 0, signal: null })
        },
        async waitForExit() {
          await done.promise
          return true
        },
      }
    },
    ...extra,
  })
  t.after(() => backend.dispose())
  return { backend, specs, rpcCalls, sessions, revoked, logs, registry }
}

test('argv, PATH fallback, allow rules, and two-gate refused flags (PI-1 / PI-3)', () => {
  for (const bad of [['acp'], ['--dangerously-skip-permissions'], ['--mode', 'plan'], ['--mode=auto'], ['--sandbox'], ['--stdio'], ['--login'], ['--worker']]) {
    assert.throws(() => agentRecordOf({ kind: 'antigravity', command: 'agy', args: bad }), /does not take/)
  }
  const dir = mkdtempSync(join(tmpdir(), 'agy-bin-'))
  try {
    const localBin = join(dir, '.local', 'bin')
    const binPath = join(localBin, 'agy')
    mkdirSync(localBin, { recursive: true })
    writeFileSync(binPath, '#!/bin/sh\nexit 0\n')
    chmodSync(binPath, 0o755)
    assert.equal(resolveAntigravityCommand('agy', { PATH: '/nonexistent', HOME: dir }), binPath, 'bare agy falls back to ~/.local/bin/agy')
    assert.equal(resolveAntigravityCommand('agy', { PATH: localBin, HOME: '/nowhere' }), 'agy', 'stays bare when PATH already has agy')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // PI-1: unset permission adds zero flags; PI-3: legacy stored refused flags are stripped at spawn.
  const none = buildAntigravityArgv('/opt/agy', ['--agent', 'x', '--dangerously-skip-permissions', '--mode', 'plan', 'acp'], { kind: 'none' })
  assert.deepEqual(none.argv, ['/opt/agy', 'acp', '--agent', 'x'])
  assert.deepEqual(none.dropped, ['--dangerously-skip-permissions', '--mode', 'acp'])
  assert.deepEqual(buildAntigravityArgv('/opt/agy', [], { kind: 'settings', mode: 'auto', allow: undefined }).argv, ['/opt/agy', 'acp', '--sandbox'])
  assert.deepEqual(buildAntigravityArgv('/opt/agy', [], { kind: 'settings', mode: 'bypassPermissions', allow: undefined }).argv, ['/opt/agy', 'acp', '--dangerously-skip-permissions'])

  assert.equal(allowRuleMatches(['read_file', 'run_command(git:*)'], 'read_file', undefined), true)
  assert.equal(allowRuleMatches(['run_command(git:*)'], 'run_command', 'git status -sb'), true)
  assert.equal(allowRuleMatches(['run_command(git:*)'], 'run_command', 'rm -rf /'), false)
  assert.equal(allowRuleMatches(['run_command(git:*)'], 'run_command', undefined), false)
})

test('trunk delivery, header-only MCP token, resume on turn 2, fork across processes, and session/close', async (t) => {
  const fx = makeFixture(t)
  const activities: TurnActivityEvent[] = []
  const sink: BackendSink = {
    onStatus() {},
    async onProgress() {},
    async onApproval() { return 'rejected' },
    onActivity(ev) { activities.push(ev) },
  }
  assert.equal(fx.backend.forkReady?.(baseBot.id, 'r1'), false, 'not fork-ready before any turn completes')
  const session = await fx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, sink)
  const out1 = await session.deliver(turnInput, AbortSignal.timeout(5_000))
  assert.equal(out1.text, 'reply-1')
  assert.deepEqual(fx.sessions, ['sess-1'])
  assert.equal(fx.backend.forkReady?.(baseBot.id, 'r1'), true, 'fork-ready after turn 1 completes')

  // Never calls `authenticate`, never leaks token into `process.env`, always sends `session/close` and revokes token.
  assert.equal(fx.rpcCalls.some((c) => c.method === 'authenticate'), false)
  assert.equal(fx.specs[0]?.env, undefined, 'no DSH_BOT_ROOMS_TOKEN in child env')
  const newCall = fx.rpcCalls.find((c) => c.method === 'session/new')!
  const mcpServers = newCall.params.mcpServers as Array<{ name: string; headers: Array<{ name: string; value: string }> }>
  assert.equal(mcpServers[0]?.name, MCP_BOT_SERVER_NAME)
  assert.equal(mcpServers[0]?.headers[0]?.name, CLI_TOKEN_HEADER)
  assert.equal(fx.revoked.length, 1, 'token revoked when delivery finished')
  assert.ok(fx.rpcCalls.some((c) => c.method === 'session/close' && c.params.sessionId === 'sess-1'))
  assert.ok(activities.some((a) => a.type === 'tool-start' && a.name === 'Read README.md'))
  assert.ok(activities.some((a) => a.type === 'tool-end' && a.outcome === 'done'))

  // Turn 2 resumes `sess-1`; a fork opens via `session/fork` on its own process without overwriting trunk session id.
  const out2 = await session.deliver({ ...turnInput, operationId: 'turn:p2:bot_agy' }, AbortSignal.timeout(5_000))
  assert.equal(out2.text, 'reply-2')
  assert.ok(fx.rpcCalls.some((c) => c.n === 2 && c.method === 'session/resume' && c.params.sessionId === 'sess-1'))

  const forkSession = await fx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1', fork: { turnOpId: 'turn:fork:1' } }, sink)
  const forkOut = await forkSession.deliver({ ...turnInput, operationId: 'turn:fork:1' }, AbortSignal.timeout(5_000))
  assert.equal(forkOut.text, 'reply-3')
  assert.ok(fx.rpcCalls.some((c) => c.n === 3 && c.method === 'session/fork' && c.params.sessionId === 'sess-1'))
  assert.ok(fx.rpcCalls.some((c) => c.n === 3 && c.method === 'session/close' && c.params.sessionId === 'fork-of-sess-1'))
  assert.deepEqual(fx.sessions, ['sess-1', 'sess-1'], 'fork session id is never written back to trunk row')
})

test('permissions: built-in bot_rooms MCP auto-allows, external MCP scopes toolName, set_mode / auto skip / dontAsk', async (t) => {
  let perm: EffectivePermission = { kind: 'settings', mode: 'acceptEdits', allow: undefined }
  const approvals: ApprovalRequest[] = []
  const fx = makeFixture(t, { effectivePermission: () => perm }, (method, _params, h) => {
    if (method === 'initialize') {
      h.respond({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } })
    } else if (method === 'session/new' || method === 'session/resume') {
      h.respond({
        sessionId: 'sess-p',
        modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }] },
      })
    } else if (method === 'session/set_mode' || method === 'session/close') {
      h.respond({})
    } else if (method === 'session/prompt') {
      void (async () => {
        // 1. Built-in room MCP tool → auto-allowed without hitting sink.onApproval.
        const r1 = await h.askClient(91, 'session/request_permission', {
          sessionId: 'sess-p',
          toolCall: { toolCallId: 'c1', name: 'call_mcp_tool', args: { ServerName: MCP_BOT_SERVER_NAME, ToolName: 'room_memory_write' } },
          options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
        }) as { outcome: { outcome: string; optionId?: string } }
        // 2. External MCP tool → reaches sink.onApproval as `mcp:ext/deploy`.
        const r2 = await h.askClient(92, 'session/request_permission', {
          sessionId: 'sess-p',
          toolCall: { toolCallId: 'c2', name: 'call_mcp_tool', args: { ServerName: 'ext', ToolName: 'deploy' }, title: 'Deploy prod' },
          options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
        }) as { outcome: { outcome: string; optionId?: string } }
        h.notify('session/update', {
          sessionId: 'sess-p',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${r1.outcome.optionId ?? r1.outcome.outcome}:${r2.outcome.optionId ?? r2.outcome.outcome}` } },
        })
        h.respond({ stopReason: 'end_turn' })
      })()
    }
  })

  const sink: BackendSink = {
    onStatus() {},
    async onProgress() {},
    async onApproval(req) { approvals.push(req); return 'allowed-once' },
  }
  const session = await fx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, sink)
  const out1 = await session.deliver(turnInput, AbortSignal.timeout(5_000))
  assert.equal(out1.text, 'allow:allow')
  assert.equal(approvals.length, 1, 'built-in room MCP tool bypassed approval card')
  assert.equal(approvals[0]?.toolName, 'mcp:ext/deploy')
  assert.ok(fx.rpcCalls.some((c) => c.method === 'session/set_mode' && c.params.modeId === 'accept-edits'))

  // `auto` when not in `availableModes` logs skip and still succeeds (PI-4); `dontAsk` denies without raising a card.
  perm = { kind: 'settings', mode: 'auto', allow: undefined }
  await session.deliver({ ...turnInput, operationId: 'turn:p2:bot_agy' }, AbortSignal.timeout(5_000))
  assert.ok(fx.specs[1]?.argv.includes('--sandbox'))
  assert.ok(fx.logs.some((l) => l.event === 'antigravity.setModeSkipped' && l.data.mode === 'auto'))

  approvals.length = 0
  perm = { kind: 'settings', mode: 'dontAsk', allow: undefined }
  const out3 = await session.deliver({ ...turnInput, operationId: 'turn:p3:bot_agy' }, AbortSignal.timeout(5_000))
  assert.equal(out3.text, 'allow:deny', 'built-in MCP still works under dontAsk, external tool is denied silently')
  assert.equal(approvals.length, 0)
})

test('-32000 Authentication required fails with sign-in instructions; -32002 falls back to session/new; worker resume fallback', async (t) => {
  const authFx = makeFixture(t, { knownSession: () => 'old-id' }, (method, _params, h) => {
    if (method === 'initialize') h.respond({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } })
    else if (method === 'session/resume') h.fail(-32000, 'Authentication required')
    else h.fail(-32603, 'should not reach session/new on auth failure')
  })
  const s1 = await authFx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, { onStatus() {}, async onProgress() {}, async onApproval() { return 'rejected' } })
  await assert.rejects(s1.deliver(turnInput, AbortSignal.timeout(5_000)), (err: unknown) => {
    assert.ok(err instanceof BackendOpenError)
    assert.equal(err.kind, 'config')
    assert.match(err.message, /agy acp --login/)
    return true
  })

  // `-32002` on worker resume falls back to `session/new` with `freshBrief` and reports `mode: 'fresh'`.
  const reported: Array<{ mode: string; sessionId: string | undefined }> = []
  const workerStatuses: string[] = []
  const wFx = makeFixture(t)
  const worker = await wFx.backend.openWorker({ bot: baseBot, cwd: '/work' }, {
    worktreePath: '/work/wt',
    dispatchId: 'disp_1',
    roomId: 'r1',
    resumeSessionId: 'gone',
    task: 'resume task',
    freshBrief: 'fresh fallback brief',
    onSession(info) { reported.push(info) },
    sink: {
      onStatus(st) { workerStatuses.push(st.kind) },
      async onProgress() {},
      async onApproval() { return 'rejected' },
    },
  })
  await worker.ended
  assert.deepEqual(reported, [{ mode: 'fresh', sessionId: 'sess-1' }])
  assert.deepEqual(workerStatuses, ['idle'])
  const workerNew = wFx.rpcCalls.find((c) => c.method === 'session/new')!
  assert.equal((workerNew.params.mcpServers as Array<{ name: string }>)[0]?.name, MCP_WORKER_SERVER_NAME)
  const workerPrompt = wFx.rpcCalls.find((c) => c.method === 'session/prompt')!
  assert.equal((workerPrompt.params.prompt as Array<{ text: string }>)[0]?.text, 'fresh fallback brief')
})

test('loopback HTTP MCP route: auth fence, bot vs worker tool catalogs, room_memory_write, and room_ask_user round-trip', async (t) => {
  const registry = createCliIdentityRegistry()
  const botToken = registry.issue({ botId: baseBot.id, dispatchId: undefined, roomId: 'r1' })
  const workerToken = registry.issue({ botId: baseBot.id, dispatchId: 'disp_9', roomId: 'r1' })
  const dispatched: Array<{ verb: string; body: unknown }> = []
  const dispatcher: CliDispatcher = async (verb, body) => {
    dispatched.push({ verb, body })
    return { written: true }
  }
  const fx = makeFixture(t)
  const handler = createMcpRouteHandler({
    globalToken: 'global_secret_token_0123456789',
    resolveIdentity: registry.resolve,
    dispatch: dispatcher,
    onQuestion: fx.backend.askQuestion,
  })

  async function callHttp(opts: { remote?: string; token?: string; method?: string; body?: unknown }): Promise<{ status: number; json: unknown }> {
    const raw = opts.body === undefined ? '' : JSON.stringify(opts.body)
    const req = Object.assign(Readable.from(raw ? [Buffer.from(raw)] : []), {
      method: opts.method ?? 'POST',
      headers: opts.token === undefined ? {} : { [CLI_TOKEN_HEADER]: opts.token },
      socket: { remoteAddress: opts.remote ?? '127.0.0.1' },
    }) as unknown as CliRequest
    let status = 200
    let out = ''
    const res: ApiResponse = {
      writeHead(code) { status = code; return res },
      end(chunk?: string) { out = chunk ?? '' },
    }
    await (handler as (rq: CliRequest, rs: ApiResponse) => Promise<void>)(req, res)
    return { status, json: out ? JSON.parse(out) : undefined }
  }

  assert.equal((await callHttp({ remote: '10.0.0.2', token: botToken, body: {} })).status, 403, 'non-loopback rejected')
  assert.equal((await callHttp({ token: 'wrong', body: {} })).status, 401, 'bad token rejected')
  assert.equal((await callHttp({ token: 'global_secret_token_0123456789', body: {} })).status, 403, 'unbound global token rejected')
  assert.equal((await callHttp({ token: botToken, body: { jsonrpc: '2.0', method: 'notifications/initialized' } })).status, 202)

  const botList = await callHttp({ token: botToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const botToolNames = ((botList.json as { result: { tools: Array<{ name: string }> } }).result.tools).map((x) => x.name)
  assert.ok(botToolNames.includes('room_memory_write') && botToolNames.includes('room_ask_user'))
  assert.equal(botToolNames.includes('room_worker_done'), false)

  const workerList = await callHttp({ token: workerToken, body: { jsonrpc: '2.0', id: 2, method: 'tools/list' } })
  const workerToolNames = ((workerList.json as { result: { tools: Array<{ name: string }> } }).result.tools).map((x) => x.name)
  assert.deepEqual(workerToolNames, ['room_progress', 'room_worker_done', 'room_prev_round'])

  const memRes = await callHttp({
    token: botToken,
    body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'room_memory_write', arguments: { delta: 'hello' } } },
  })
  assert.equal((memRes.json as { result: { isError?: boolean } }).result.isError, undefined)
  assert.deepEqual(dispatched[0], { verb: 'memory-write', body: { delta: 'hello', botId: baseBot.id, roomId: 'r1' } })

  // Round-trip `room_ask_user` while a turn is actively running on `liveBackend`.
  const liveBackend = createAntigravityBackend({
    readSoul: async () => '',
    readMemory: async () => '',
    spawn(spec) {
      void spec
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const done = Promise.withResolvers<{ exitCode: number; signal: null }>()
      stdin.on('end', () => { stdout.end(); done.resolve({ exitCode: 0, signal: null }) })
      stdin.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString().split('\n').filter(Boolean)) {
          const msg = JSON.parse(line) as FakeFrame
          if (msg.method === 'initialize') stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } } })}\n`)
          else if (msg.method === 'session/new') stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-live' } })}\n`)
          else if (msg.method === 'session/close') stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
          else if (msg.method === 'session/prompt') {
            void (async () => {
              const raw = JSON.stringify({
                jsonrpc: '2.0', id: 7, method: 'tools/call',
                params: { name: 'room_ask_user', arguments: { questions: [{ question: 'Target?', options: [{ label: 'alpha' }, { label: 'beta' }] }] } },
              })
              const req = Object.assign(Readable.from([Buffer.from(raw)]), {
                method: 'POST', headers: { [CLI_TOKEN_HEADER]: botToken }, socket: { remoteAddress: '127.0.0.1' },
              }) as unknown as CliRequest
              let out = ''
              const res: ApiResponse = { writeHead() { return res }, end(c?: string) { out = c ?? '' } }
              await (liveMcp as (rq: CliRequest, rs: ApiResponse) => Promise<void>)(req, res)
              const parsed = JSON.parse((JSON.parse(out) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text) as { answers: Record<string, string[]> }
              stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-live', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `ans:${parsed.answers['Target?']?.[0] ?? ''}` } } } })}\n`)
              stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })}\n`)
            })()
          }
        }
      })
      return { stdin, stdout, done: done.promise, terminate() { stdout.end(); done.resolve({ exitCode: 0, signal: null }) }, async waitForExit() { await done.promise; return true } }
    },
  })
  t.after(() => liveBackend.dispose())
  const liveMcp = createMcpRouteHandler({
    globalToken: 'global_secret_token_0123456789',
    resolveIdentity: registry.resolve,
    dispatch: dispatcher,
    onQuestion: liveBackend.askQuestion,
  })
  const liveSession = await liveBackend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, {
    onStatus() {},
    async onProgress() {},
    async onApproval() { return 'rejected' },
    async onQuestion() { return { kind: 'answered', choices: [['beta']] } },
  })
  const liveOut = await liveSession.deliver(turnInput, AbortSignal.timeout(5_000))
  assert.equal(liveOut.text, 'ans:beta')
})

test('itemsAutoCreate controls TASK_ITEMS_RULE_MCP in member prompt and never appears for workers', async (t) => {
  const defaultPrompt = systemPromptAppendOf({ botName: 'Aria', soul: 'Soul.', memory: 'Mem.', isWorker: false, hasMcp: true })
  assert.ok(defaultPrompt.includes(TASK_ITEMS_RULE_MCP), 'member prompt includes TASK_ITEMS_RULE_MCP by default')
  const explicitTrue = systemPromptAppendOf({ botName: 'Aria', soul: 'Soul.', memory: 'Mem.', isWorker: false, hasMcp: true, itemsAutoCreate: true })
  assert.ok(explicitTrue.includes(TASK_ITEMS_RULE_MCP), 'member prompt includes TASK_ITEMS_RULE_MCP when itemsAutoCreate is true')
  const explicitFalse = systemPromptAppendOf({ botName: 'Aria', soul: 'Soul.', memory: 'Mem.', isWorker: false, hasMcp: true, itemsAutoCreate: false })
  assert.equal(explicitFalse.includes(TASK_ITEMS_RULE_MCP), false, 'member prompt omits TASK_ITEMS_RULE_MCP when itemsAutoCreate is false')
  const noMcp = systemPromptAppendOf({ botName: 'Aria', soul: 'Soul.', memory: 'Mem.', isWorker: false, hasMcp: false, itemsAutoCreate: true })
  assert.equal(noMcp.includes(TASK_ITEMS_RULE_MCP), false, 'member prompt omits TASK_ITEMS_RULE_MCP without MCP')
  const workerPrompt = systemPromptAppendOf({ botName: 'Aria', soul: 'Soul.', memory: 'Mem.', isWorker: true, hasMcp: true, itemsAutoCreate: true })
  assert.equal(workerPrompt.includes(TASK_ITEMS_RULE_MCP), false, 'worker prompt never includes TASK_ITEMS_RULE_MCP')

  const sink: BackendSink = { onStatus() {}, async onProgress() {}, async onApproval() { return 'rejected' } }
  const appendOf = (calls: ReadonlyArray<{ readonly method: string; readonly params: Record<string, unknown> }>): string => {
    const newCall = calls.find((c) => c.method === 'session/new')!
    return ((newCall.params._meta as { antigravity?: { systemPrompt?: { append?: string } } } | undefined)?.antigravity?.systemPrompt?.append) ?? ''
  }

  const autoFx = makeFixture(t)
  const sAuto = await autoFx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, sink)
  await sAuto.deliver(turnInput, AbortSignal.timeout(5_000))
  assert.ok(appendOf(autoFx.rpcCalls).includes(TASK_ITEMS_RULE_MCP), 'backend member turn includes TASK_ITEMS_RULE_MCP when itemsAutoCreate !== false')

  const manualFx = makeFixture(t, { itemsAutoCreate: false })
  const sManual = await manualFx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, sink)
  await sManual.deliver(turnInput, AbortSignal.timeout(5_000))
  assert.equal(appendOf(manualFx.rpcCalls).includes(TASK_ITEMS_RULE_MCP), false, 'backend member turn omits TASK_ITEMS_RULE_MCP when itemsAutoCreate === false')

  const workerFx = makeFixture(t, { itemsAutoCreate: true })
  const worker = await workerFx.backend.openWorker({ bot: baseBot, cwd: '/work' }, {
    worktreePath: '/work/wt', dispatchId: 'disp_rule', roomId: 'r1', task: 'work', sink,
  })
  await worker.ended
  assert.equal(appendOf(workerFx.rpcCalls).includes(TASK_ITEMS_RULE_MCP), false, 'backend worker never includes TASK_ITEMS_RULE_MCP')
})

test('session/load returning {} without sessionId preserves knownId with resumed: true when resume capability is absent', async (t) => {
  const loadOnlyScript = (
    method: string,
    params: Record<string, unknown>,
    h: {
      readonly respond: (result: unknown) => void
      readonly fail: (code: number, message: string) => void
      readonly notify: (method: string, params: unknown) => void
    },
  ): void => {
    if (method === 'initialize') {
      h.respond({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { close: {} },
        },
      })
    } else if (method === 'session/load') {
      h.respond({})
    } else if (method === 'session/prompt') {
      h.notify('session/update', {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `loaded:${String(params.sessionId)}` } },
      })
      h.respond({ stopReason: 'end_turn' })
    } else if (method === 'session/close') {
      h.respond({})
    } else {
      h.fail(-32601, `unexpected method ${method}`)
    }
  }

  const trunkFx = makeFixture(t, { knownSession: () => 'known-trunk-id' }, loadOnlyScript)
  const sink: BackendSink = { onStatus() {}, async onProgress() {}, async onApproval() { return 'rejected' } }
  const session = await trunkFx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, sink)
  const out = await session.deliver(turnInput, AbortSignal.timeout(5_000))
  assert.equal(out.text, 'loaded:known-trunk-id')
  assert.deepEqual(trunkFx.sessions, ['known-trunk-id'])
  assert.ok(trunkFx.rpcCalls.some((c) => c.method === 'session/load' && c.params.sessionId === 'known-trunk-id'))
  assert.equal(trunkFx.rpcCalls.some((c) => c.method === 'session/new'), false, 'must not fall back to session/new')

  const reported: Array<{ mode: string; sessionId: string | undefined }> = []
  const workerFx = makeFixture(t, {}, loadOnlyScript)
  const worker = await workerFx.backend.openWorker({ bot: baseBot, cwd: '/work' }, {
    worktreePath: '/work/wt',
    dispatchId: 'disp_load_empty',
    roomId: 'r1',
    resumeSessionId: 'known-worker-id',
    task: 'resume task',
    freshBrief: 'fresh fallback brief',
    onSession(info) { reported.push(info) },
    sink,
  })
  await worker.ended
  assert.deepEqual(reported, [{ mode: 'resume', sessionId: 'known-worker-id' }], 'resumed: true preserves knownId')
  const promptCall = workerFx.rpcCalls.find((c) => c.method === 'session/prompt')!
  assert.equal(promptCall.params.sessionId, 'known-worker-id')
  assert.equal((promptCall.params.prompt as Array<{ text: string }>)[0]?.text, 'resume task')
})

test('modelsUnavailableIn and executorFailureOf classify real agy acp failure shapes without false positives', () => {
  assert.equal(modelsUnavailableIn({
    sessionId: 's1',
    models: { availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini Neon (High)' }] },
    configOptions: [{ id: 'model', category: 'model' }, { id: 'mode', category: 'mode' }],
  }), false)
  assert.equal(modelsUnavailableIn({
    sessionId: 's1',
    modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] },
    configOptions: [{ id: 'mode', category: 'mode' }],
  }), true, 'configOptions without model and without models object signals cold-boot loadCodeAssist failure')
  assert.equal(modelsUnavailableIn({ sessionId: 's1', models: { availableModels: [] } }), true)
  assert.equal(modelsUnavailableIn({ sessionId: 's1', modes: { currentModeId: 'default' } }), false, 'minimal fake server stays compatible')

  assert.match(
    executorFailureOf('\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n') ?? '',
    /MODEL_PLACEHOLDER_M532/,
  )
  assert.match(
    executorFailureOf('\n⚠ failed to construct executor: plan model not specified; you must specify a valid model\n') ?? '',
    /plan model not specified/,
  )
  assert.equal(
    executorFailureOf('Explanation:\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532'),
    undefined,
    'multi-line prose mentioning the error is not misclassified',
  )
})

test('cold-boot missing models retries handshake before prompt, and persistent failure rejects with retryable BackendOpenError', async (t) => {
  const sink: BackendSink = { onStatus() {}, async onProgress() {}, async onApproval() { return 'rejected' } }
  const recoverFx = makeFixture(t, { limits: { openRetryDelaysMs: [0, 0] } }, (method, _params, h) => {
    if (method === 'initialize') {
      h.respond({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } })
    } else if (method === 'session/new') {
      if (h.n < 3) {
        h.respond({ sessionId: `broken-${String(h.n)}`, modes: { availableModes: [{ id: 'default' }] }, configOptions: [{ id: 'mode', category: 'mode' }] })
      } else {
        h.respond({
          sessionId: 'healthy-3',
          models: { availableModels: [{ modelId: 'gemini-4-neon-high' }] },
          configOptions: [{ id: 'model', category: 'model' }, { id: 'mode', category: 'mode' }],
        })
      }
    } else if (method === 'session/prompt') {
      h.notify('session/update', { sessionId: 'healthy-3', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok-after-retry' } } })
      h.respond({ stopReason: 'end_turn' })
    } else if (method === 'session/close') {
      h.respond({})
    }
  })
  const s1 = await recoverFx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, sink)
  const out = await s1.deliver(turnInput, AbortSignal.timeout(5_000))
  assert.equal(out.text, 'ok-after-retry')
  assert.equal(recoverFx.specs.length, 3)
  assert.equal(recoverFx.rpcCalls.filter((c) => c.method === 'session/prompt').length, 1, 'broken processes never receive session/prompt')
  assert.deepEqual(recoverFx.sessions, ['healthy-3'], 'broken session ids are never persisted')
  assert.equal(recoverFx.revoked.length, 3, 'every attempt revokes its MCP token')
  assert.equal(recoverFx.logs.filter((l) => l.event === 'antigravity.openRetry').length, 2)

  const failFx = makeFixture(t, { limits: { openRetryDelaysMs: [0, 0] } }, (method, _params, h) => {
    if (method === 'initialize') h.respond({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } })
    else if (method === 'session/new') h.respond({ sessionId: `broken-${String(h.n)}`, configOptions: [{ id: 'mode', category: 'mode' }] })
    else if (method === 'session/close') h.respond({})
  })
  const s2 = await failFx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, sink)
  await assert.rejects(s2.deliver(turnInput, AbortSignal.timeout(5_000)), (err: unknown) => {
    assert.ok(err instanceof BackendOpenError)
    assert.equal(err.retryable, true)
    assert.match(err.message, /available models/i)
    return true
  })
  assert.equal(failFx.specs.length, 3)
  assert.equal(failFx.rpcCalls.some((c) => c.method === 'session/prompt'), false)
  assert.deepEqual(failFx.sessions, [])
})

test('fake end_turn executor failure retries fresh/resumed sessions and rejects with TurnFailed when persistent', async (t) => {
  const sink: BackendSink = { onStatus() {}, async onProgress() {}, async onApproval() { return 'rejected' } }

  // Fresh session: attempt 1 emits executor warning -> resets line.id and uses session/new on attempt 2.
  const freshFx = makeFixture(t, { limits: { openRetryDelaysMs: [0, 0] } }, (method, _params, h) => {
    if (method === 'initialize') h.respond({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } })
    else if (method === 'session/new') h.respond({ sessionId: `fresh-${String(h.n)}` })
    else if (method === 'session/close') h.respond({})
    else if (method === 'session/prompt') {
      const text = h.n === 1 ? '\n⚠ failed to construct executor: plan model not specified; you must specify a valid model\n' : 'clean-fresh-reply'
      h.notify('session/update', { sessionId: `fresh-${String(h.n)}`, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } })
      h.respond({ stopReason: 'end_turn' })
    }
  })
  const freshSession = await freshFx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, sink)
  const freshOut = await freshSession.deliver(turnInput, AbortSignal.timeout(5_000))
  assert.equal(freshOut.text, 'clean-fresh-reply')
  assert.equal(freshFx.rpcCalls.filter((c) => c.method === 'session/new').length, 2, 'fresh retry calls session/new instead of resuming empty trajectory')
  assert.equal(freshFx.logs.filter((l) => l.event === 'antigravity.executorRetry').length, 1)

  // Resumed session: preserves knownSession on retry; persistent failure rejects with TurnFailed (never leaks warning).
  const resumeFx = makeFixture(t, { knownSession: () => 'existing-sess', limits: { openRetryDelaysMs: [0, 0] } }, (method, params, h) => {
    if (method === 'initialize') h.respond({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } })
    else if (method === 'session/resume') h.respond({ sessionId: String(params.sessionId) })
    else if (method === 'session/close') h.respond({})
    else if (method === 'session/prompt') {
      const text = h.n === 1 ? '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n' : 'resumed-ok'
      h.notify('session/update', { sessionId: 'existing-sess', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } })
      h.respond({ stopReason: 'end_turn' })
    }
  })
  const resumeSession = await resumeFx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, sink)
  assert.equal((await resumeSession.deliver(turnInput, AbortSignal.timeout(5_000))).text, 'resumed-ok')
  assert.equal(resumeFx.rpcCalls.filter((c) => c.method === 'session/resume' && c.params.sessionId === 'existing-sess').length, 2)

  const persistentFx = makeFixture(t, { knownSession: () => 'existing-sess', limits: { openRetryDelaysMs: [0, 0] } }, (method, params, h) => {
    if (method === 'initialize') h.respond({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } })
    else if (method === 'session/resume') h.respond({ sessionId: String(params.sessionId) })
    else if (method === 'session/close') h.respond({})
    else if (method === 'session/prompt') {
      h.notify('session/update', { sessionId: 'existing-sess', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n' } } })
      h.respond({ stopReason: 'end_turn' })
    }
  })
  const persistSession = await persistentFx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, sink)
  await assert.rejects(persistSession.deliver(turnInput, AbortSignal.timeout(5_000)), (err: unknown) => {
    assert.ok(err instanceof TurnFailed)
    assert.match(err.reason, /MODEL_PLACEHOLDER_M532/)
    return true
  })
  assert.equal(persistentFx.specs.length, 3)
})

test('fork and worker retry missing-models/executor failures cleanly, and cancel wakes backoff immediately', async (t) => {
  const sink: BackendSink = { onStatus() {}, async onProgress() {}, async onApproval() { return 'rejected' } }

  // Fork: attempt 1 open misses models, attempt 2 open succeeds then prompt emits executor warning, attempt 3 forks original trunk id and succeeds.
  const forkFx = makeFixture(t, { knownSession: () => 'trunk-1', limits: { openRetryDelaysMs: [0, 0] } }, (method, params, h) => {
    if (method === 'initialize') h.respond({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { fork: {}, close: {} } } })
    else if (method === 'session/fork') {
      if (h.n === 1) h.respond({ sessionId: 'fork-bad-1', configOptions: [{ id: 'mode', category: 'mode' }] })
      else h.respond({ sessionId: `fork-${String(h.n)}-of-${String(params.sessionId)}`, models: { availableModels: [{ modelId: 'm1' }] } })
    } else if (method === 'session/close') {
      h.respond({})
    } else if (method === 'session/prompt') {
      const text = h.n === 2 ? '\n⚠ failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found\n' : 'fork-ok'
      h.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } })
      h.respond({ stopReason: 'end_turn' })
    }
  })
  const forkSession = await forkFx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1', fork: { turnOpId: 'turn:fork:r' } }, sink)
  const forkOut = await forkSession.deliver({ ...turnInput, operationId: 'turn:fork:r' }, AbortSignal.timeout(5_000))
  assert.equal(forkOut.text, 'fork-ok')
  const forkCalls = forkFx.rpcCalls.filter((c) => c.method === 'session/fork')
  assert.deepEqual(forkCalls.map((c) => c.params.sessionId), ['trunk-1', 'trunk-1', 'trunk-1'], 'fork retries always target original trunk session')

  // Worker: persistent executor failure reports status 'error' instead of 'idle'.
  const workerStatuses: Array<{ kind: string; reason?: string }> = []
  const wFx = makeFixture(t, { limits: { openRetryDelaysMs: [0, 0] } }, (method, _params, h) => {
    if (method === 'initialize') h.respond({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } })
    else if (method === 'session/new') h.respond({ sessionId: `w-${String(h.n)}` })
    else if (method === 'session/close') h.respond({})
    else if (method === 'session/prompt') {
      h.notify('session/update', { sessionId: `w-${String(h.n)}`, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n⚠ failed to construct executor: plan model not specified\n' } } })
      h.respond({ stopReason: 'end_turn' })
    }
  })
  const worker = await wFx.backend.openWorker({ bot: baseBot, cwd: '/work' }, {
    worktreePath: '/work/wt',
    dispatchId: 'disp_exec_fail',
    roomId: 'r1',
    task: 'work',
    sink: { onStatus(st) { workerStatuses.push(st) }, async onProgress() {}, async onApproval() { return 'rejected' } },
  })
  await worker.ended
  assert.equal(wFx.specs.length, 3)
  assert.equal(workerStatuses.length, 1)
  assert.equal(workerStatuses[0]?.kind, 'error')
  assert.match(workerStatuses[0]?.reason ?? '', /failed to construct executor/)

  // Cancel during retry backoff exits promptly with TurnCancelled instead of waiting 5s.
  const cancelFx = makeFixture(t, { limits: { openRetryDelaysMs: [5_000] } }, (method, _params, h) => {
    if (method === 'initialize') h.respond({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } })
    else if (method === 'session/new') h.respond({ sessionId: 'broken-cancel', configOptions: [{ id: 'mode', category: 'mode' }] })
    else if (method === 'session/close') h.respond({})
  })
  const cSession = await cancelFx.backend.open({ bot: baseBot, cwd: '/work', roomId: 'r1' }, sink)
  const ac = new AbortController()
  const started = Date.now()
  setTimeout(() => { ac.abort('cancelled by user') }, 30)
  await assert.rejects(cSession.deliver(turnInput, ac.signal), (err: unknown) => err instanceof TurnCancelled)
  assert.ok(Date.now() - started < 1_000, 'backoff woke immediately on abort')
})
