/**
 * Fake Claude Code–family CLI for the stream-json backend tests: reads the stdin user message(s)
 * until EOF, then prints NDJSON frames the way `claude -p --output-format stream-json` does
 * (`system/init` → `assistant` → `result`) according to `--mode`. `--record <path>` writes the
 * argv it saw and the stdin lines so a test can assert on them. Never calls a model.
 *
 * Modes: echo (default) · tool · fail · crash · crash-after-init · bad:<n> · hang · control ·
 * resume-miss (fails like the real CLI when `--resume` names a session that has no transcript) ·
 * leak-token (prints the env token to stderr and exits 2) · leak-token-split (the same, written to stderr in two
 * pieces 60 ms apart so the token straddles a chunk boundary) · leak-text (succeeds, with the env token inside the reply
 * text) · abort-token (a result whose terminal_reason carries the env token → the turn cancels) · prompt[:hang] (S2: starts the prompt MCP
 * server named by `--mcp-config` the way the CLI does, runs the handshake and forwards each request of
 * `--prompt-requests '<json array>'` through `tools/call`; the reply text carries the server info, the
 * tool list, the config file's mode and every reply; `prompt:hang` never writes a result).
 */
import { spawn } from 'node:child_process'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const argv = process.argv.slice(2)
const arg = (name) => {
  const index = argv.indexOf(name)
  return index === -1 ? undefined : argv[index + 1]
}
const mode = arg('--mode') ?? 'echo'
const resume = arg('--resume')
const record = arg('--record')

const stdinLines = []
const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => { if (line.trim().length > 0) stdinLines.push(line) })
rl.on('close', () => {
  if (record !== undefined) writeFileSync(record, `${JSON.stringify({ argv, stdinLines })}\n`)
  const user = stdinLines.length === 0 ? {} : JSON.parse(stdinLines[0])
  const prompt = String(user?.message?.content ?? '')
  const sessionId = resume ?? 'sess-fresh-1'
  const out = (frame) => { process.stdout.write(`${JSON.stringify(frame)}\n`) }
  const init = () => out({ type: 'system', subtype: 'init', session_id: sessionId, cwd: process.cwd(), model: 'fake-model', tools: ['Bash'], uuid: 'init-uuid' })
  const assistant = (content, extra = {}) => out({ type: 'assistant', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'fake-model', content, stop_reason: null, usage: { input_tokens: 0, output_tokens: 0 } }, parent_tool_use_id: null, session_id: sessionId, ...extra })
  const result = (frame) => out({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1, num_turns: 1, result: '', stop_reason: 'end_turn', session_id: sessionId, uuid: 'result-uuid', ...frame })

  if (mode === 'leak-token') {
    process.stderr.write(`config failed, token is ${process.env.DSH_BOT_ROOMS_TOKEN}\n`)
    process.exit(2)
  }
  if (mode === 'leak-token-split') {
    const token = process.env.DSH_BOT_ROOMS_TOKEN ?? 'none'
    const half = Math.floor(token.length / 2)
    process.stderr.write('boot\n')
    process.stderr.write(`config failed, token is ${token.slice(0, half)}`)
    setTimeout(() => { process.stderr.write(`${token.slice(half)}\n`); process.exit(2) }, 60)
    return
  }
  if (mode === 'crash') {
    process.stderr.write('Error: something exploded\n    at boot (cli.ts:1)\n')
    process.exit(3)
  }
  if (mode === 'crash-after-init') {
    init()
    process.stderr.write('Error: died after init\n')
    process.exit(3)
  }
  if (mode === 'hang') {
    init()
    assistant([{ type: 'text', text: 'still working' }])
    setInterval(() => undefined, 1_000)
    return
  }
  if (mode === 'control') {
    init()
    out({ type: 'control_request', request_id: 'req_1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf /' }, tool_use_id: 'toolu_9' } })
    result({ result: 'done anyway' })
    return
  }
  if (mode === 'resume-miss' && resume !== undefined) {
    // The real CLI's shape for a `--resume` without a transcript (E2 probe (d)): one error result, a new session id, exit 1.
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, duration_ms: 0, stop_reason: null, errors: [`No conversation found with session ID: ${resume}`], session_id: 'sess-unrelated', total_cost_usd: 0, permission_denials: [] })
    process.exit(1)
  }
  if (mode === 'fail') {
    init()
    result({ subtype: 'error_max_turns', is_error: true, stop_reason: null, errors: ['Reached max turns (1).'], result: undefined })
    process.exit(1)
  }
  init()
  if (mode === 'prompt' || mode === 'prompt:hang') {
    void runPrompts().then((text) => {
      assistant([{ type: 'text', text }])
      if (mode === 'prompt:hang') {
        setInterval(() => undefined, 1_000)
        return
      }
      result({ result: 'final text' })
    }).catch((error) => {
      assistant([{ type: 'text', text: `PROMPT-FAILED ${String(error)}` }])
      result({ result: 'final text' })
    })
    return
  }
  if (mode === 'abort-token') {
    // An aborted turn whose terminal_reason carries the token (the agent echoed its env into it).
    result({ subtype: 'success', terminal_reason: `aborted by ${process.env.DSH_BOT_ROOMS_TOKEN ?? 'none'}` })
    return
  }
  if (mode === 'leak-text') {
    assistant([{ type: 'text', text: `the token is ${process.env.DSH_BOT_ROOMS_TOKEN ?? 'none'}, here is the reply` }])
    result({ result: `final text ${process.env.DSH_BOT_ROOMS_TOKEN ?? 'none'}` })
    return
  }
  if (mode === 'tool') {
    assistant([{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo hi' } }])
    // A sub-agent's own init frame (Orca filters these too): its session id must never become the bot's.
    out({ type: 'system', subtype: 'init', session_id: 'sess-child', parent_tool_use_id: 'toolu_1' })
    assistant([{ type: 'text', text: 'INNER (a sub-agent frame, not the reply)' }], { parent_tool_use_id: 'toolu_1', session_id: 'sess-child' })
    assistant([{ type: 'thinking', thinking: 'let me think', signature: 'opaque-signature-value' }])
  }
  assistant([{ type: 'text', text: `Part one for ${prompt}` }])
  if (mode === 'tool') assistant([{ type: 'text', text: 'after the tool' }])
  if (mode.startsWith('bad:')) {
    const count = Number(mode.slice(4))
    for (let index = 0; index < count; index += 1) process.stdout.write(index % 2 === 0 ? 'not json at all\n' : '[1, 2, 3]\n')
  }
  result({ result: 'final text' })
})

/** S2: behave like the CLI's MCP client — start the configured stdio server, handshake, forward every request. */
async function runPrompts() {
  const configPath = arg('--mcp-config')
  const toolName = arg('--permission-prompt-tool')
  const requests = JSON.parse(arg('--prompt-requests') ?? '[]')
  if (configPath === undefined) return 'PROMPT-NONE (no --mcp-config)'
  const config = JSON.parse(readFileSync(configPath, 'utf8'))
  const server = config.mcpServers[Object.keys(config.mcpServers)[0]]
  const child = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map()
  let nextId = 1
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    const resolve = pending.get(message.id)
    if (message.id !== undefined && resolve !== undefined) {
      pending.delete(message.id)
      resolve(message)
    }
  })
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, resolve)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    // Unref'd: a late timer must never be what keeps the fake (and with it the turn) alive.
    setTimeout(() => { if (pending.delete(id)) reject(new Error(`timeout waiting for ${method}`)) }, 20_000).unref()
  })
  const hello = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } })
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
  const list = await call('tools/list', {})
  const replies = []
  for (const request of requests) {
    const reply = await call('tools/call', { name: toolName.split('__').at(-1), arguments: request })
    replies.push({ id: reply.id, error: reply.error, text: reply.result?.content?.[0]?.text, isError: reply.result?.isError })
  }
  child.stdin.end()
  child.kill()
  return [
    `PROMPT-SERVER ${hello.result?.serverInfo?.name} ${hello.result?.protocolVersion}`,
    `PROMPT-TOOLS ${JSON.stringify(list.result?.tools?.map((tool) => tool.name))} SCHEMA ${JSON.stringify(list.result?.tools?.[0]?.inputSchema?.required)}`,
    `PROMPT-MODE ${configPath.endsWith('.json') ? 'json ' : ''}${(statSync(configPath).mode & 0o777).toString(8)} DIR ${(statSync(configPath.replace(/\/[^/]+$/u, '')).mode & 0o777).toString(8)}`,
    `PROMPT-REPLIES ${JSON.stringify(replies)}`,
  ].join('\n')
}
