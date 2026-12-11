#!/usr/bin/env node
/**
 * The bundled prompt MCP server of dsh-bot-rooms (S2; `docs/ref/evidence/ccb-dev-prompt-channel.md`):
 * one stdio JSON-RPC instance per claude-code / ccb-dev child, zero dependencies. Claude Code is
 * started with `--mcp-config <private json> --permission-prompt-tool mcp__bot_rooms_prompt__bot_rooms_prompt`
 * and calls `bot_rooms_prompt` with `{tool_name, input, tool_use_id}` whenever a tool needs a
 * permission decision (`print.ts:4433-4442`); this script forwards the call to the host's `prompt`
 * CLI verb with the child's own token and returns the host's decision as the text the CLI parses
 * (`PermissionPromptToolResultSchema.ts:44-77`). Anything that goes wrong is a deny — never an allow.
 *
 * Env (`--mcp-config` `env`, written by the backend): BOT_ROOMS_PROMPT_URL (the full `…/cli/prompt`
 * endpoint), BOT_ROOMS_PROMPT_TOKEN (the child's token; never written anywhere), BOT_ROOMS_PROMPT_TIMEOUT_MS.
 * Nothing is ever logged: stderr is captured by the CLI, and a token must not reach it.
 */
import { createInterface } from 'node:readline'

const TOOL_NAME = 'bot_rooms_prompt'
const TOKEN_HEADER = 'x-bot-rooms-token'
const LINE_MAX_BYTES = 1024 * 1024

const url = process.env.BOT_ROOMS_PROMPT_URL ?? ''
const token = process.env.BOT_ROOMS_PROMPT_TOKEN ?? ''
const timeoutMs = Number(process.env.BOT_ROOMS_PROMPT_TIMEOUT_MS) > 0 ? Number(process.env.BOT_ROOMS_PROMPT_TIMEOUT_MS) : 3 * 60 * 60 * 1000 + 60_000

/** Every request still waiting on the host is aborted when the CLI goes away (stdin closes). */
const lifetime = new AbortController()
process.stdin.once('close', () => { lifetime.abort(); process.exit(0) })
process.stdout.on('error', () => { lifetime.abort(); process.exit(0) })

const denyText = (message) => JSON.stringify({ behavior: 'deny', message })

async function forward(args) {
  if (url.length === 0 || token.length === 0) return denyText('the prompt channel is not configured')
  if (args === null || typeof args !== 'object' || typeof args.tool_name !== 'string' || args.tool_name.length === 0) {
    return denyText('the prompt request has no tool_name')
  }
  const input = args.input !== null && typeof args.input === 'object' && !Array.isArray(args.input) ? args.input : {}
  const body = { tool_name: args.tool_name, input, ...(typeof args.tool_use_id === 'string' && args.tool_use_id.length > 0 ? { tool_use_id: args.tool_use_id } : {}) }
  const timed = AbortSignal.timeout(timeoutMs)
  const signal = AbortSignal.any([lifetime.signal, timed])
  try {
    const response = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', [TOKEN_HEADER]: token }, body: JSON.stringify(body), signal,
    })
    const text = await response.text()
    let payload
    try { payload = JSON.parse(text) } catch { return denyText(`the prompt channel answered ${response.status} with a non-JSON body`) }
    if (!response.ok || payload?.ok !== true) return denyText(`the prompt channel refused the request (${String(payload?.code ?? response.status)})`)
    const result = payload.result
    if (result?.behavior === 'allow' && result.updatedInput !== null && typeof result.updatedInput === 'object') return JSON.stringify({ behavior: 'allow', updatedInput: result.updatedInput })
    if (result?.behavior === 'deny' && typeof result.message === 'string') return JSON.stringify({ behavior: 'deny', message: result.message })
    return denyText('the prompt channel answered with an unknown decision')
  } catch (error) {
    return denyText(signal.aborted ? 'the prompt channel closed before the room decided' : `the prompt channel failed (${error?.name === 'TimeoutError' ? 'timeout' : 'network error'})`)
  }
}

const respond = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
const fail = (id, code, message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`)

async function handle(message) {
  if (message === null || typeof message !== 'object' || typeof message.method !== 'string') return
  const { id } = message
  const reply = id === undefined ? () => undefined : respond.bind(null, id)
  // Notifications (initialized, cancelled, progress) get no response; a request without an id cannot be answered.
  switch (message.method) {
    case 'initialize':
      return reply({
        protocolVersion: typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'dsh-bot-rooms-prompt', version: '1.0.0' },
      })
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({
        tools: [{
          name: TOOL_NAME,
          description: 'Asks the dsh-bot-rooms room for a permission decision: a question card for AskUserQuestion, an approval card for anything else.',
          inputSchema: {
            type: 'object',
            properties: {
              tool_name: { type: 'string', description: 'The name of the tool requesting permission' },
              input: { type: 'object', description: 'The input for the tool' },
              tool_use_id: { type: 'string', description: 'The unique tool use request ID' },
            },
            required: ['tool_name', 'input'],
          },
        }],
      })
    case 'tools/call': {
      if (id === undefined) return
      if (message.params?.name !== TOOL_NAME) return fail(id, -32602, `Unknown tool: ${String(message.params?.name)}`)
      return reply({ content: [{ type: 'text', text: await forward(message.params?.arguments) }] })
    }
    default:
      // A request for anything else (resources, prompts, sampling…) is refused by the protocol; notifications pass silently.
      if (id !== undefined) fail(id, -32601, `Method not found: ${message.method}`)
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on('line', (line) => {
  if (line.length > LINE_MAX_BYTES) { fail(null, -32600, 'request too large'); return }
  let message
  try { message = JSON.parse(line) } catch { fail(null, -32700, 'parse error'); return }
  void handle(message).catch(() => { if (message?.id !== undefined) fail(message.id, -32603, 'internal error') })
})
