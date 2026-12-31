/**
 * Loopback Streamable HTTP MCP face over `CliDispatcher` (design 016 §3 / §4.1):
 * `agy acp` mounts this endpoint per session (`mcpServers: [{ type: 'http', name, url, headers }]`) with its
 * minted `x-bot-rooms-token` in the HTTP header rather than `process.env`. Bot turns and workers use distinct
 * server names (`bot_rooms` vs `bot_rooms_worker`) because `agy` caches tool schemas by `ServerName` on disk.
 */
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { z } from 'zod'
import { CLI_REQUEST_SCHEMAS, CLI_TOKEN_HEADER } from '../../shared/protocol/cli.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { CliVerb } from '../../shared/protocol/routes.ts'
import type { Question } from '../../shared/domain/types.ts'
import type { ApiResponse } from '../api/routes.ts'
import { readBody } from '../api/routes.ts'
import { isRecord } from '../backends/process.ts'
import { askQuestionsOf } from '../backends/questions.ts'
import { WorktreeFailed, type QuestionOutcome } from '../ports.ts'
import { CLI_LOG_PREFIX, isLoopback, tokenMatches, type CliDispatcher, type CliIdentity, type CliRequest } from './index.ts'

export const MCP_BOT_SERVER_NAME = 'bot_rooms'
export const MCP_WORKER_SERVER_NAME = 'bot_rooms_worker'
export const ROOM_ASK_USER_TOOL = 'room_ask_user'

export interface McpQuestionRequest {
  readonly title: string
  readonly questions: readonly Question[]
  readonly callId: string
}

export type McpQuestionHandler = (identity: CliIdentity, request: McpQuestionRequest) => Promise<QuestionOutcome | undefined>

interface McpToolDef {
  readonly verb: CliVerb
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

const BOT_TOOL_DESCRIPTIONS = {
  'memory-write': 'Append a concise note to your persistent MEMORY.md.',
  'item-add': 'Create a tracked work item you own in the current room (`planned`).',
  'item-update': 'Update a work item status, note, comment, title, or description.',
  'item-ask': 'Post a structured question card attached to a work item.',
  'handoff-reply': 'Accept or decline a peer hand-off sent to you.',
  'dispatch': 'Dispatch a background worker in an isolated git worktree of the repository.',
  'dispatch-follow-up': 'Open a follow-up round of one of your workers in the same worktree (`resume` or `fresh`).',
} as const satisfies Partial<Record<CliVerb, string>>

const WORKER_TOOL_DESCRIPTIONS = {
  'progress': 'Report a meaningful progress step to your worker card in the room.',
  'worker-done': 'Report final worker completion (`succeeded` or `failed`) exactly once.',
  'prev-round': 'Read the previous round details (task, report, steps, commits) of this worker lineage.',
} as const satisfies Partial<Record<CliVerb, string>>

function buildSpecs(descriptions: Partial<Record<CliVerb, string>>, boundKeys: readonly string[]): readonly McpToolDef[] {
  return Object.entries(descriptions).map(([verb, description]) => {
    const raw = z.toJSONSchema(CLI_REQUEST_SCHEMAS[verb as CliVerb]) as Record<string, unknown>
    const { $schema: _dropped, ...schema } = raw
    const props = isRecord(schema.properties) ? { ...schema.properties } : {}
    for (const key of boundKeys) delete props[key]
    const required = Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === 'string' && !boundKeys.includes(key)) : []
    return {
      verb: verb as CliVerb,
      name: `room_${verb.replaceAll('-', '_')}`,
      description,
      inputSchema: { ...schema, properties: props, required },
    }
  })
}

const ASK_USER_TOOL_SCHEMA = {
  name: ROOM_ASK_USER_TOOL,
  description: 'Show a multiple-choice question card in the room during your turn and wait for the human answer.',
  inputSchema: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: 1,
        maxItems: LIMITS.askQuestionsMax,
        items: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'Question prompt shown on the card.' },
            header: { type: 'string', description: 'Optional short section header.' },
            multiSelect: { type: 'boolean', description: 'Allow selecting more than one option.' },
            options: {
              type: 'array',
              minItems: 1,
              maxItems: LIMITS.askOptionsMax,
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  description: { type: 'string' },
                },
                required: ['label'],
              },
            },
          },
          required: ['question', 'options'],
        },
      },
    },
    required: ['questions'],
  },
} as const

const NO_DUP_ADD_HINT = ' Do not call this for an @-mentioned task: the system already opened an item for this turn.'
const OMIT_ITEM_ID_HINT = ' Omit itemId inside a turn the human @-ed you about: the system tracks that item.'
const BOT_TOOLS_MANUAL = buildSpecs(BOT_TOOL_DESCRIPTIONS, ['botId', 'roomId'])
const BOT_TOOLS_AUTO = buildSpecs({
  ...BOT_TOOL_DESCRIPTIONS,
  'item-add': `${BOT_TOOL_DESCRIPTIONS['item-add']}${NO_DUP_ADD_HINT}`,
  'item-update': `${BOT_TOOL_DESCRIPTIONS['item-update']}${OMIT_ITEM_ID_HINT}`,
  'item-ask': `${BOT_TOOL_DESCRIPTIONS['item-ask']}${OMIT_ITEM_ID_HINT}`,
}, ['botId', 'roomId'])
const WORKER_TOOLS = buildSpecs(WORKER_TOOL_DESCRIPTIONS, ['dispatchId'])

const BOT_TOOL_SET = new Set<string>([...BOT_TOOLS_MANUAL.map((tool) => tool.name), ROOM_ASK_USER_TOOL])
const WORKER_TOOL_SET = new Set<string>(WORKER_TOOLS.map((tool) => tool.name))

/** Whether an ACP `call_mcp_tool` permission request targets this session's own built-in room MCP server. */
export function isBuiltInRoomMcpTool(serverName: unknown, toolName: unknown, isWorker: boolean): boolean {
  if (typeof serverName !== 'string' || typeof toolName !== 'string') return false
  if (isWorker) return serverName === MCP_WORKER_SERVER_NAME && WORKER_TOOL_SET.has(toolName)
  return serverName === MCP_BOT_SERVER_NAME && BOT_TOOL_SET.has(toolName)
}

export interface McpRouteDeps {
  readonly globalToken: string
  readonly resolveIdentity?: ((token: string) => CliIdentity | undefined) | undefined
  readonly dispatch: CliDispatcher
  readonly onQuestion?: McpQuestionHandler | undefined
  readonly itemsAutoCreate?: boolean | undefined
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

function sendJson(res: ApiResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

function toolReply(text: string, isError = false): { readonly content: readonly [{ readonly type: 'text'; readonly text: string }]; readonly isError?: true } {
  return isError ? { content: [{ type: 'text', text }], isError: true } : { content: [{ type: 'text', text }] }
}

function formatToolError(error: unknown): string {
  if (error instanceof BotRoomsError) return `${error.code}: ${error.message}`
  if (error instanceof WorktreeFailed) return `WorktreeFailed: ${error.stderr || error.message}`
  return error instanceof Error ? error.message : String(error)
}

export function createMcpRouteHandler(deps: McpRouteDeps): WebRoute['handler'] {
  const log = deps.log ?? (() => undefined)
  let askSeq = 0

  async function callTool(identity: CliIdentity, params: unknown): Promise<ReturnType<typeof toolReply>> {
    if (!isRecord(params) || typeof params.name !== 'string') return toolReply('Missing MCP tool name', true)
    const rawArgs = params.arguments === undefined ? {} : params.arguments
    if (!isRecord(rawArgs)) return toolReply('MCP tool arguments must be an object', true)
    const isWorker = identity.dispatchId !== undefined
    if (!isWorker && params.name === ROOM_ASK_USER_TOOL) {
      if (deps.onQuestion === undefined) return toolReply('Question cards are not available for this backend', true)
      const parsed = askQuestionsOf(rawArgs)
      if (parsed === undefined) return toolReply('Invalid questions payload: provide 1–4 questions, each with question and 1–6 options ({ label, description? })', true)
      askSeq += 1
      const outcome = await deps.onQuestion(identity, { ...parsed, callId: `mcp_ask_${String(askSeq)}` })
      if (outcome === undefined) return toolReply('No active room turn is waiting to show a question card', true)
      if (outcome.kind === 'denied') return toolReply(JSON.stringify({ answered: false, message: outcome.message }))
      const answers = Object.fromEntries(parsed.questions.map((question, index) => [question.prompt, outcome.choices[index] ?? []]))
      return toolReply(JSON.stringify({ answered: true, answers }))
    }
    const catalog = isWorker ? WORKER_TOOLS : BOT_TOOLS_MANUAL
    const tool = catalog.find((candidate) => candidate.name === params.name)
    if (tool === undefined) return toolReply(`Unknown room tool: ${params.name}`, true)
    const bound = isWorker
      ? { dispatchId: identity.dispatchId }
      : { botId: identity.botId, ...(identity.roomId === undefined ? {} : { roomId: identity.roomId }) }
    try {
      const result = await deps.dispatch(tool.verb, { ...rawArgs, ...bound }, identity)
      return toolReply(JSON.stringify(result ?? null))
    } catch (error) {
      return toolReply(formatToolError(error), true)
    }
  }

  return (async (req: CliRequest, res: ApiResponse) => {
    if (!isLoopback(req.socket?.remoteAddress)) {
      log(`${CLI_LOG_PREFIX}auth.fail`, { verb: 'mcp', reason: 'non-loopback peer' })
      sendJson(res, 403, { ok: false, code: 'unauthorized', message: 'local only' })
      return
    }
    const presented = req.headers[CLI_TOKEN_HEADER]
    const identity = typeof presented === 'string' && presented.length > 0 ? deps.resolveIdentity?.(presented) : undefined
    if (identity === undefined) {
      const isGlobal = tokenMatches(deps.globalToken, presented)
      log(`${CLI_LOG_PREFIX}auth.fail`, { verb: 'mcp', reason: isGlobal ? 'unbound token' : 'bad token' })
      sendJson(res, isGlobal ? 403 : 401, { ok: false, code: isGlobal ? 'unauthorized' : 'badToken' })
      return
    }
    if (req.method === 'DELETE') {
      res.writeHead(204, { 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, code: 'invalidRequest', message: 'POST only' })
      return
    }
    let body: unknown
    try {
      body = await readBody(req)
    } catch (error) {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: formatToolError(error) } })
      return
    }
    if (!isRecord(body) || typeof body.method !== 'string') {
      sendJson(res, 400, { jsonrpc: '2.0', id: isRecord(body) ? (body.id ?? null) : null, error: { code: -32600, message: 'Invalid JSON-RPC request' } })
      return
    }
    const id = body.id
    if (id === undefined) {
      res.writeHead(202, { 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    const isWorker = identity.dispatchId !== undefined
    switch (body.method) {
      case 'initialize': {
        const requestedVersion = isRecord(body.params) && typeof body.params.protocolVersion === 'string' ? body.params.protocolVersion : '2025-11-25'
        sendJson(res, 200, {
          jsonrpc: '2.0', id,
          result: {
            protocolVersion: requestedVersion,
            capabilities: { tools: {} },
            serverInfo: { name: isWorker ? MCP_WORKER_SERVER_NAME : MCP_BOT_SERVER_NAME, version: '0.1.0' },
          },
        })
        return
      }
      case 'ping':
        sendJson(res, 200, { jsonrpc: '2.0', id, result: {} })
        return
      case 'tools/list': {
        const botTools = deps.itemsAutoCreate === false ? BOT_TOOLS_MANUAL : BOT_TOOLS_AUTO
        const tools = isWorker
          ? WORKER_TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
          : [...botTools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })), ASK_USER_TOOL_SCHEMA]
        sendJson(res, 200, { jsonrpc: '2.0', id, result: { tools } })
        return
      }
      case 'tools/call':
        sendJson(res, 200, { jsonrpc: '2.0', id, result: await callTool(identity, body.params) })
        return
      default:
        sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${body.method}` } })
    }
  }) as WebRoute['handler']
}
