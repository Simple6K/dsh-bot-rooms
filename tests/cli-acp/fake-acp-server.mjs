#!/usr/bin/env node
/**
 * Fake ACP agent for the cli-acp tests: JSON-RPC 2.0 over stdio (one message per line), the
 * method set of `@agentclientprotocol/sdk` 1.4 and a `--mode` that selects one behaviour:
 *
 *   echo            reply `turn <n>: <last line of the prompt>` after a thought + a tool_call (with a rawInput) + its completion
 *   permission      ask `session/request_permission` (bash "run tests") before replying
 *                   `permission:<outcome>[:<optionId>]`; `--cancel` answers a cancel with stopReason cancelled
 *   permission-hold ask and never answer the prompt on cancel (the client must terminate us)
 *   cancel          hold the first prompt until `session/cancel`, then answer stopReason `cancelled`
 *   cancel-silent   hold the first prompt and ignore `session/cancel` (never answered)
 *   hold            hold the first prompt (for BackendSession.cancel tests)
 *   crash           exit 3 on the first prompt (F5)
 *   reload-hang     never answer `session/load` / `session/resume` (a slow agent: the client's handshake timeout is the resume's verdict)
 *   garbage         five bad lines, then a normal reply
 *   garbage-forever twenty bad lines and nothing else (F6a)
 *   handler-errors  six malformed `session/update` frames on the first prompt, then stay silent
 *   worker-cli     a dispatched worker: on a worker prompt (`You are a dispatched worker`) run the
 *                  `node "<cli>" progress …` and `worker-done …` lines it quotes against the real
 *                  `bin/bot-rooms.mjs` (two progress steps, then `worker-done --outcome succeeded`),
 *                  reply `worker reported`; any other prompt behaves like `echo`
 *
 *   fork-refuse     (with --fork) answer `session/fork` with -32000 "cannot fork now" — an agent that has the method but cannot fork right now
 *
 * Options: --fork (design 011: advertise `sessionCapabilities.fork`; answer `session/fork` with a new session `sess-fork-<n>` that
 *                  serves prompts on its own — every prompt's updates and reply name the session the prompt named), --slow-init <ms> (answer
 *                  `initialize` only after <ms>: an open observably in flight), --auth (require `authenticate` before any session method), --mode auth-reject (with --auth:
 *                  answer every `authenticate` with -32603 "Internal error" + data.details "Authentication
 *                  not implemented", like a real `ws acp` with no login), --cwd-out (print the session
 * cwd in every reply), --env-out <NAME> (print that env var in every reply), --echo-full (echo the
 * whole prompt instead of its last line), --token-in-tool (echo mode: the token env in the tool title
 * and command, like an agent that printed its own env), --record <path> (append one JSON line per session method
 * received — initialize excluded — with the method, its sessionId / cwd and the prompt's text, so a test can read
 * which session/load, session/resume or session/new the client asked for and what it prompted).
 */
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const argv = process.argv.slice(2)
const arg = (name) => { const i = argv.indexOf(name); return i === -1 ? undefined : argv[i + 1] }
const has = (name) => argv.includes(name)
const mode = arg('--mode') ?? 'echo'
const record = arg('--record')
const knownSessions = new Set(['sess-known'])
const holds = mode === 'cancel' || mode === 'cancel-silent' || mode === 'hold'
/** prompt id → the session it was held for; `session/cancel` answers the held prompts of the cancelled session only. */
const held = new Map()
let promptCount = 0
// Design 011: every session this process serves (the loaded / new one and each `session/fork` child) with its cwd; a prompt's updates
// and reply name the session the prompt named, so a trunk held on its prompt and a fork answering on its own keep apart.
const sessions = new Map()
/** The sessions whose first prompt the hold modes already hold (the hold is per session, so a fork's own prompt is answered). */
const promptedOnce = new Set()
let forks = 0

const send = (message) => { process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`) }
// The host closes the pipe as soon as worker-done settles the dispatch; a late frame must not crash the fake agent.
process.stdout.on('error', (error) => {
  if (!(error instanceof Error) || error.code !== 'EPIPE') throw error
  process.exit(0)
})
const reply = (id, result) => send({ id, result })
const fail = (id, code, message, data) => send({ id, error: { code, message, ...(data === undefined ? {} : { data }) } })

let authenticated = !has('--auth')
let sessionId
let sessionCwd
let prompts = 0
const pendingPrompts = new Map()

function chunks(text, sid = sessionId) {
  const half = Math.ceil(text.length / 2)
  send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.slice(0, half) } } } })
  send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.slice(half) } } } })
}

function normalReply(id, promptText, sid = sessionId) {
  prompts += 1
  send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } } } })
  // Design 008 S4: a `rawInput` the host reads the recognisable field of (a real agent sends the tool's input object).
  // `--token-in-tool`: an agent that echoes its own env into the tool title and command (the host must redact it).
  const leaked = has('--token-in-tool') ? ` ${process.env.DSH_BOT_ROOMS_TOKEN ?? ''}` : ''
  send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', kind: 'execute', title: `list files${leaked}`, status: 'pending', rawInput: { command: `ls -la src${leaked}` } } } })
  send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' } } })
  const lastLine = has('--echo-full') ? promptText : (promptText.trim().split('\n').filter((line) => line.trim().length > 0).at(-1) ?? '')
  const prefix = `${has('--cwd-out') ? `cwd=${sessions.get(sid) ?? sessionCwd} ` : ''}${arg('--env-out') !== undefined ? `env=${process.env[arg('--env-out')] ?? ''} ` : ''}`
  const text = `turn ${prompts}: ${prefix}${lastLine}`
  chunks(text, sid)
  reply(id, { stopReason: 'end_turn' })
}

function permissionRound(id, promptText, sid = sessionId) {
  prompts += 1
  send({
    id: `perm-${String(prompts)}`, method: 'session/request_permission',
    params: {
      sessionId: sid,
      toolCall: { toolCallId: `call-${String(prompts)}`, name: 'bash', kind: 'execute', title: 'run tests', status: 'pending' },
      options: [
        { optionId: 'opt-allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'opt-allow-always', name: 'Always allow', kind: 'allow_always' },
        { optionId: 'opt-reject', name: 'Reject', kind: 'reject_once' },
      ],
    },
  })
  const lastLine = has('--echo-full') ? promptText : (promptText.trim().split('\n').filter((line) => line.trim().length > 0).at(-1) ?? '')
  pendingPrompts.set(id, { lastLine, verdict: null, sid })
}

function settlePermission(id) {
  const entry = pendingPrompts.get(id)
  if (entry === undefined || entry.verdict === null) return
  const verdict = entry.verdict
  const cancelled = verdict.outcome === 'cancelled'
  chunks(`permission:${verdict.outcome}${verdict.optionId === undefined ? '' : `:${verdict.optionId}`} ${entry.lastLine}`, entry.sid)
  reply(id, { stopReason: cancelled ? 'cancelled' : 'end_turn' })
  pendingPrompts.delete(id)
}

/** Runs the CLI lines the worker prompt quotes (progress × 2, then worker-done) with the child's env. */
function workerCliRound(id, promptText) {
  const commands = [...promptText.matchAll(/node "([^"]+)" (progress|worker-done) --dispatch-id (\S+)/g)]
  if (commands.length === 0) {
    chunks('worker-cli: no CLI contract in the prompt')
    return reply(id, { stopReason: 'end_turn' })
  }
  const [, cliPath, , dispatchId] = commands[0]
  const run = (args) => spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', env: process.env })
  const outputs = []
  for (const step of ['read the task', 'ran the tests']) {
    const result = run(['progress', '--dispatch-id', dispatchId, '--text', step])
    outputs.push(result.status)
  }
  const done = run(['worker-done', '--dispatch-id', dispatchId, '--subject', 'tests green', '--body', 'did: ran; found: nothing; remains: nothing'])
  outputs.push(done.status)
  chunks(`worker reported ${outputs.join('/')}`)
  reply(id, { stopReason: 'end_turn' })
}

/** The `initialize` answer: protocol 1, load + resume, `fork` only with `--fork` (design 011 F7), auth methods only with `--auth`. */
function initializeResult() {
  return {
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, ...(has('--fork') ? { fork: {} } : {}) } },
    ...(has('--auth') ? { authMethods: [{ id: 'agent-login', name: 'Login' }, { type: 'terminal', id: 'tty', name: 'Terminal' }] } : {}),
  }
}

async function handle(message) {
  if (message.method === undefined) {
    // A response to our permission request: the first prompt still waiting for its verdict.
    const key = [...pendingPrompts.entries()].find(([, candidate]) => candidate.verdict === null)?.[0]
    const entry = key === undefined ? undefined : pendingPrompts.get(key)
    if (entry !== undefined) {
      entry.verdict = message.result?.outcome ?? { outcome: 'cancelled' }
      // Hold mode: a cancelled permission never settles the prompt — the client must terminate us.
      if (mode !== 'permission-hold' || entry.verdict.outcome !== 'cancelled') settlePermission(key)
    }
    return
  }
  const { id, params } = message
  const note = (method, extra) => { if (record !== undefined) appendFileSync(record, `${JSON.stringify({ method, ...extra })}\n`) }
  // `session/new` and `session/fork` are noted where their id is known (the answer's); every other session method here, as it came.
  if (record !== undefined && message.method.startsWith('session/') && message.method !== 'session/new' && message.method !== 'session/fork') {
    const promptText = (params?.prompt ?? []).map((block) => (block.type === 'text' ? block.text : '')).join('')
    note(message.method, { sessionId: params?.sessionId, cwd: params?.cwd, ...(promptText.length === 0 ? {} : { promptText }) })
  }
  switch (message.method) {
    case 'initialize':
      // `--slow-init <ms>`: an agent slow to answer (an open observably in flight — design 011: `canFork` is false until this lands).
      if (arg('--slow-init') !== undefined) setTimeout(() => reply(id, initializeResult()), Number(arg('--slow-init')))
      else reply(id, initializeResult())
      return
    case 'authenticate':
      // `auth-reject` (with --auth): refuse any method like a real `ws acp` with no login — -32603, the explanation only in data.details.
      if (mode === 'auth-reject') return fail(id, -32603, 'Internal error', { details: 'Authentication not implemented' })
      authenticated = params?.methodId === 'agent-login'
      if (authenticated) reply(id, {})
      else fail(id, -32000, 'authentication failed')
      return
    case 'session/load':
    case 'session/resume': {
      if (!authenticated) return fail(id, -32000, 'not authenticated')
      // `reload-hang`: an agent that never answers a load / resume (design 010 L29 for a timeout): recorded, never replied.
      if (mode === 'reload-hang') return
      if (!knownSessions.has(params?.sessionId)) return fail(id, -32002, 'session not found')
      sessionId = params.sessionId
      sessionCwd = params.cwd
      sessions.set(sessionId, sessionCwd)
      reply(id, { sessionId })
      return
    }
    case 'session/new': {
      if (!authenticated) return fail(id, -32000, 'not authenticated')
      sessionId = `sess-${String(process.pid)}`
      sessionCwd = params?.cwd
      sessions.set(sessionId, sessionCwd)
      note('session/new', { sessionId, cwd: params?.cwd })
      reply(id, { sessionId })
      return
    }
    case 'session/fork': {
      // Design 011: an agent without the capability answers method-not-found (a final refusal for the host); `fork-refuse` is an agent
      // that has it but cannot fork right now (a transient refusal).
      if (!has('--fork')) return fail(id, -32601, `method not found ${message.method}`)
      if (mode === 'fork-refuse') return fail(id, -32000, 'session busy: cannot fork now')
      forks += 1
      const forked = `sess-fork-${String(forks)}`
      sessions.set(forked, params?.cwd ?? sessionCwd)
      note('session/fork', { sessionId: forked, of: params?.sessionId, cwd: params?.cwd })
      reply(id, { sessionId: forked })
      return
    }
    case 'session/prompt': {
      const text = (params?.prompt ?? []).map((block) => (block.type === 'text' ? block.text : '')).join('')
      const sid = params?.sessionId ?? sessionId
      promptCount += 1
      switch (mode) {
        case 'worker-cli':
          if (!text.startsWith('You are a dispatched worker')) return normalReply(id, text, sid)
          return workerCliRound(id, text)
        case 'permission':
        case 'permission-hold':
          return permissionRound(id, text, sid)
        case 'crash':
          process.exit(3)
          return
        case 'garbage':
          for (let i = 0; i < 5; i += 1) process.stdout.write('this is not json\n')
          return normalReply(id, text, sid)
        case 'garbage-forever':
          for (let i = 0; i < 20; i += 1) process.stdout.write('{broken\n')
          return
        case 'handler-errors':
          for (let i = 0; i < 6; i += 1) send({ method: 'session/update', params: {} })
          return
        default:
          // The hold modes hold the FIRST prompt of a session: a held trunk and a fork answering on its own (design 011 L8) coexist.
          if (holds && !promptedOnce.has(sid)) {
            promptedOnce.add(sid)
            prompts += 1
            chunks(`holding ${text.trim().split('\n').at(-1) ?? ''}`, sid)
            held.set(id, sid)
            return
          }
          return normalReply(id, text, sid)
      }
    }
    case 'session/cancel': {
      if (mode !== 'cancel') return
      for (const [promptId, heldFor] of [...held]) {
        if (heldFor !== params?.sessionId) continue
        reply(promptId, { stopReason: 'cancelled' })
        held.delete(promptId)
      }
      return
    }
    default:
      if (id !== undefined) fail(id, -32601, `method not found ${message.method}`)
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
let buffer = ''
lines.on('line', (line) => {
  buffer += line
  // The client writes one complete JSON document per line; a line that is not complete is waited for.
  let parsed
  try { parsed = JSON.parse(buffer) } catch { return }
  buffer = ''
  void handle(parsed)
})
process.stdin.on('end', () => { process.exit(0) })
