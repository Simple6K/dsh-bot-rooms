import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test, { type TestContext } from 'node:test'
import { createCodexBackend, type CodexOptions } from '../../host/backends/codex/index.ts'
import { roomTools } from '../../host/backends/codex/tools.ts'
import type { SubprocessSpecLike } from '../../host/backends/process.ts'
import { agentRecordOf } from '../../host/bots/index.ts'
import { TurnCancelled, TurnFailed, type BackendSink, type TurnActivityEvent } from '../../host/ports.ts'
import type { Bot } from '../../shared/domain/types.ts'

const bot: Bot = {
  id: 'ada', name: 'Ada', avatarColor: '#123456', homeDir: '/bot', workingDirs: [], paused: false,
  agent: { kind: 'codex', command: '/local path/codex', args: ['--model=local', '--effort=persistent'] },
}
const input = { bot, roomId: 'a', cwd: '/work' }
const turn = { body: 'question', operationId: 'op', trigger: { kind: 'post' as const, postId: 'p', roomId: 'a' }, catchUp: '' }
const sink: BackendSink = {
  onStatus() {}, async onProgress() {}, async onApproval() { return 'rejected' },
}
const signal = () => AbortSignal.timeout(3000)

function fixture(t: TestContext, extra: Partial<CodexOptions> = {}, requiresOpenaiAuth = false) {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const specs: SubprocessSpecLike[] = []
  const closed: number[] = []
  const sessions: string[] = []
  const started = Promise.withResolvers<void>()
  const backend = createCodexBackend({
    readSoul: async () => 'soul', readMemory: async () => 'memory', handshakeMs: 1000,
    onSession: (_bot, _room, id) => { sessions.push(id) },
    dispatch: async () => ({}),
    spawn(spec) {
      const n = specs.push(spec)
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const done = Promise.withResolvers<{ exitCode: number; signal: null }>()
      const send = (frame: unknown) => stdout.write(JSON.stringify(frame) + '\n')
      let threadId = 'thread-' + n
      stdin.on('data', chunk => {
        const msg = JSON.parse(chunk.toString())
        assert.equal(msg.jsonrpc, undefined)
        const { method, params, id } = msg
        calls.push({ method, params })
        const respond = (result: unknown) => send({ id, result })
        if (method === 'initialize') respond({})
        if (method === 'account/read') {
          assert.equal(params.refreshToken, false)
          respond({ account: null, requiresOpenaiAuth })
        }
        if (method.startsWith('thread/')) {
          if (method === 'thread/resume') {
            // The CLI's two wordings for a stored id that cannot be resumed: a thread without a rollout, a non-UUID id.
            if (params.threadId === 'gone') return send({ id, error: { code: -32600, message: 'no rollout found' } })
            if (params.threadId === 'malformed') return send({ id, error: { code: -32600, message: 'invalid session id: malformed' } })
            threadId = params.threadId
          }
          respond({ thread: { id: threadId } })
        }
        if (method !== 'turn/start') return
        const turnId = 'turn-' + n
        const body = params.input[0].text
        respond({ turn: { id: turnId } })
        started.resolve()
        if (body === 'stall') return
        if (body === 'crash') return stdout.end()
        const item = (method: string, item: unknown, thread = threadId) => send({ method, params: { threadId: thread, turnId, item } })
        item('item/started', { id: 'tool', type: 'commandExecution', command: 'pwd' })
        item('item/completed', { id: 'tool', type: 'commandExecution', status: 'completed' })
        item('item/completed', { id: 'msg', type: 'agentMessage', text: 'working', phase: 'commentary' })
        if (body !== 'silent') item('item/completed', { id: 'msg', type: 'agentMessage', text: 'answer', phase: 'final_answer' })
        item('item/completed', { id: 'msg', type: 'agentMessage', text: 'wrong' }, 'other')
        send({ method: 'turn/completed', params: { threadId, turn: {
          id: turnId, status: body === 'fail' ? 'failed' : 'completed', error: { message: 'model unavailable' },
        } } })
      })
      return {
        stdin, stdout, done: done.promise,
        terminate() { closed.push(n); stdout.end(); done.resolve({ exitCode: 0, signal: null }) },
        async waitForExit() { await done.promise; return true },
      }
    },
    ...extra,
  })
  t.after(() => backend.dispose())
  return { backend, calls, specs, closed, sessions, started: started.promise }
}

test('Codex keeps the executable as one argv element and bounds user options', () => {
  for (const args of [['--listen', 'off'], ['--yolo'], ['--model='], ['--config=x'], ['-m', 'a', '--help']]) {
    assert.throws(() => agentRecordOf({ kind: 'codex', command: 'codex', args }), /--model/)
  }
  assert.deepEqual(agentRecordOf(bot.agent), bot.agent)
})

test('Codex selects the final answer, resumes by room, forks without replacing the trunk and closes each child', async t => {
  const { backend, calls, specs, closed, sessions } = fixture(t)
  const events: TurnActivityEvent[] = []
  const s = await backend.open(input, { ...sink, onActivity: event => events.push(event) })
  assert.equal(backend.forkReady?.('ada', 'a'), false, 'a thread that was just started has no rollout to fork from (L21)')
  assert.deepEqual(await s.deliver(turn, signal()), { text: 'answer' })
  assert.deepEqual(await backend.probeReply(bot, 'op'), { kind: 'text', text: 'answer' })
  assert.deepEqual(events.filter(e => e.type !== 'heartbeat').map(e => e.type), ['tool-start', 'tool-end'])
  assert.deepEqual(specs[0]?.argv, ['/local path/codex', 'app-server', '--listen', 'stdio://'])
  assert.equal(specs[0]?.env, undefined)
  const config = calls.find(c => c.method === 'thread/start')!.params
  assert.equal(config.model, 'local')
  assert.equal(config.approvalPolicy, 'never') // DECISIONS AO-1: no cards
  assert.equal(config.sandbox, 'danger-full-access')
  assert.deepEqual(config.config, { model_reasoning_effort: 'persistent' }) // DECISIONS AO-3: --effort reaches the thread
  assert.match(String(config.developerInstructions), /soul.*memory/s)
  assert.equal(backend.forkReady?.('ada', 'a'), true)
  const f = await backend.open({ ...input, fork: { turnOpId: 'fork' } }, sink)
  await f.deliver({ ...turn, operationId: 'fork' }, signal())
  await (await backend.open({ ...input, roomId: 'b' }, sink)).deliver({ ...turn, operationId: 'b' }, signal())
  await s.deliver({ ...turn, operationId: 'next' }, signal())
  assert.deepEqual(calls.filter(c => c.method.startsWith('thread/')).map(c => [c.method, c.params.threadId]),
    [['thread/start', undefined], ['thread/fork', 'thread-1'], ['thread/start', undefined], ['thread/resume', 'thread-1']])
  assert.deepEqual(sessions, ['thread-1', 'thread-3', 'thread-1'])
  assert.deepEqual(closed, [1, 2, 3, 4])
})

test('Codex: a trunk with a stored thread id is fork-ready before any turn of this process; a thread started here becomes so only after a turn', async t => {
  const { backend, calls } = fixture(t, { knownSession: (_bot, room) => room === 'a' ? 'thread-9' : undefined })
  const a = await backend.open(input, sink)
  const b = await backend.open({ ...input, roomId: 'b' }, sink)
  assert.equal(backend.forkReady?.('ada', 'a'), true, 'a thread a previous process recorded has a rollout (L21)')
  assert.equal(backend.forkReady?.('ada', 'b'), false, 'this process has not connected the trunk yet: nothing says a rollout exists')
  await a.deliver(turn, signal())
  assert.equal(backend.forkReady?.('ada', 'a'), true, 'thread/resume answered')
  await assert.rejects(b.deliver({ ...turn, operationId: 'b', body: 'fail' }, signal()), TurnFailed)
  assert.equal(backend.forkReady?.('ada', 'b'), false, 'the thread id is known but no turn of it finished: a fork would be refused')
  await b.deliver({ ...turn, operationId: 'b' }, signal())
  assert.equal(backend.forkReady?.('ada', 'b'), true, 'a turn finished on the started thread')
  // The failed turn still started the thread; the next delivery resumes it by the id it got.
  assert.deepEqual(calls.filter(c => c.method.startsWith('thread/')).map(c => [c.method, c.params.threadId]), [['thread/resume', 'thread-9'], ['thread/start', undefined], ['thread/resume', 'thread-2']])
})

test('Codex rejects silent, failed and crashed turns and cancellation never wedges the next delivery', async t => {
  const { backend, closed, started } = fixture(t)
  const s = await backend.open(input, sink)
  const controller = new AbortController()
  const running = s.deliver({ ...turn, body: 'stall' }, controller.signal)
  await started
  controller.abort('stop')
  await assert.rejects(running, TurnCancelled)
  for (const body of ['silent', 'fail', 'crash']) await assert.rejects(s.deliver({ ...turn, body }, signal()), TurnFailed)
  assert.deepEqual(await s.deliver(turn, signal()), { text: 'answer' })
  assert.equal(closed.length, 5)
})

test('Codex worker falls back only on a missing rollout and uses the fresh brief and its own worktree', async t => {
  const { backend, calls, specs, sessions, closed } = fixture(t)
  const seen: unknown[] = []
  const worker = await backend.openWorker(input, {
    task: 'revision', freshBrief: 'fresh brief', resumeSessionId: 'gone', dispatchId: 'd', worktreePath: '/worker',
    onSession: s => seen.push(s), sink: { ...sink, onStatus: status => seen.push(status) },
  })
  await worker.ended
  assert.deepEqual(seen, [{ mode: 'fresh', sessionId: 'thread-1' }, { kind: 'idle' }])
  assert.deepEqual(sessions, [])
  assert.equal(specs[0]?.cwd, '/worker')
  assert.deepEqual(calls.at(-1)?.params.input, [{ type: 'text', text: 'fresh brief', text_elements: [] }])
  assert.deepEqual(closed, [1])
})

test('Codex worker treats the CLI\'s `invalid session id` like a missing rollout: fresh brief, no hard failure', async t => {
  const { backend, seen } = { ...fixture(t), seen: [] as unknown[] }
  const worker = await backend.openWorker(input, {
    task: 'revision', freshBrief: 'fresh brief', resumeSessionId: 'malformed', dispatchId: 'd', worktreePath: '/worker',
    onSession: s => seen.push(s), sink: { ...sink, onStatus: status => seen.push(status) },
  })
  await worker.ended
  assert.deepEqual(seen, [{ mode: 'fresh', sessionId: 'thread-1' }, { kind: 'idle' }])
})

test('Codex routes approvals and choice cards, blocks secret questions and keeps member and worker tools separate', async () => {
  const seen: unknown[] = []
  const ctx = {
    botId: 'ada', roomId: 'a', dispatchId: undefined,
    sink: {
      ...sink, async onApproval() { return 'allowed-once' as const },
      async onQuestion() { return { kind: 'answered' as const, choices: [['red']] } },
    },
    dispatch: async (verb: string, body: unknown) => { seen.push([verb, body]); return {} },
  }
  const member = roomTools(ctx)
  for (const name of ['room_item_update', 'room_item_ask']) {
    const tool = member.specs.find(s => s.name === name)!
    assert.match(tool.description, /Omit itemId/u)
    assert.doesNotMatch(roomTools({ ...ctx, itemsAutoCreate: false }).specs.find(s => s.name === name)!.description, /Omit itemId/u)
    assert.ok(!tool.inputSchema.required?.includes('itemId'))
  }
  assert.match(member.specs.find(s => s.name === 'room_item_add')!.description, /Do not call this for an @-mentioned task/u)
  assert.doesNotMatch(roomTools({ ...ctx, itemsAutoCreate: false }).specs.find(s => s.name === 'room_item_add')!.description, /Do not call this for an @-mentioned task/u)
  const worker = roomTools({ ...ctx, dispatchId: 'd' })
  const params = { itemId: 'i', questions: [{ id: 'q', question: 'Color?', options: [{ label: 'red' }] }] }
  assert.deepEqual(await member.request('item/tool/requestUserInput', params, 'op'), { answers: { q: { answers: ['red'] } } })
  assert.deepEqual(await worker.request('item/tool/requestUserInput', params, ''), { answers: {} })
  assert.deepEqual(await member.request('item/tool/requestUserInput', { ...params, questions: [{ ...params.questions[0], isSecret: true }] }, 'op'), { answers: {} })
  assert.deepEqual(await member.request('item/commandExecution/requestApproval', { itemId: 'cmd', command: 'pwd' }, 'op'), { decision: 'accept' })
  assert.deepEqual(await roomTools({ ...ctx, sink }).request('item/fileChange/requestApproval', { itemId: 'file' }, 'op'), { decision: 'decline' })
  const call = { tool: 'room_item_add', arguments: { botId: 'wrong', roomId: 'wrong', title: 'item' } }
  await member.request('item/tool/call', call, 'op')
  await worker.request('item/tool/call', call, '')
  await worker.request('item/tool/call', { tool: 'room_progress', arguments: { dispatchId: 'wrong', text: 'step' } }, '')
  assert.deepEqual(seen, [['item-add', { botId: 'ada', roomId: 'a', title: 'item' }], ['progress', { dispatchId: 'd', text: 'step' }]])
})

test('Codex explains missing login before sending the user message and closes its process', async t => {
  const { backend, calls, closed } = fixture(t, {}, true)
  const session = await backend.open(input, sink)
  await assert.rejects(session.deliver(turn, signal()), /login/)
  assert.deepEqual(calls.map(call => call.method), ['initialize', 'initialized', 'account/read'])
  assert.deepEqual(closed, [1])
})

test('Codex cancels a busy fork on room removal and preserves the other room', async t => {
  const { backend, started, closed } = fixture(t, { knownSession: () => 'saved' })
  const other = await backend.open({ ...input, roomId: 'b' }, sink)
  const fork = await backend.open({ ...input, fork: { turnOpId: 'op' } }, sink)
  const result = assert.rejects(fork.deliver({ ...turn, body: 'stall' }, signal()), TurnCancelled)
  await started
  await backend.disposeRoom?.(bot.id, 'a')
  await result
  assert.deepEqual(closed, [1])
  assert.deepEqual(await other.deliver(turn, signal()), { text: 'answer' })
})

test('a failed session write is retryable and no turn starts in a discarded worktree', async t => {
  const { backend, calls, closed } = fixture(t, {
    onSession: async () => {
      await backend.disposeRoom?.(bot.id, 'a')
      throw new Error('session write failed')
    },
  })
  const session = await backend.open(input, sink)
  await assert.rejects(session.deliver(turn, signal()), error => error instanceof TurnFailed && error.reason === 'session write failed')
  assert.equal(calls.some(c => c.method === 'turn/start'), false)
  assert.deepEqual(closed, [1])
})
