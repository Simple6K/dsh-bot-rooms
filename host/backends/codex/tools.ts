import { z } from 'zod'
import { CLI_REQUEST_SCHEMAS } from '../../../shared/protocol/cli.ts'
import type { CliVerb } from '../../../shared/protocol/routes.ts'
import type { CliDispatcher } from '../../cli/index.ts'
import type { BackendSink } from '../../ports.ts'
import { causeOf, isRecord, stripInvisible, type SpawnIdentity } from '../process.ts'
import { askQuestionsOf } from '../questions.ts'

const botTools = {
  'memory-write': 'Append a note to your persistent memory.',
  'item-add': 'Create a work item you own in this room.',
  'item-update': 'Update an item you own. Use to for a status change.',
  'item-ask': 'Ask the human a multiple-choice question about an item.',
  'handoff-reply': 'Accept or decline a hand-off by its handoffId.',
  dispatch: 'Start a worker in a separate git worktree. Pass itemId to wake its owner on completion.',
  'dispatch-follow-up': 'Continue a dispatch in the same worktree. Resume its session or choose fresh.',
} as const
const workerTools = {
  progress: 'Report a meaningful step to your dispatch card.',
  'worker-done': 'Report exactly once when finished. Set outcome to succeeded or failed.',
  'prev-round': 'Read the previous round of this dispatch, including its report and commits.',
} as const

/** Derive the model schema from the same request that the host validates. Identity never comes from the model. */
function specs(tools: Partial<Record<CliVerb, string>>, worker: boolean) {
  return Object.entries(tools).map(([verb, description]) => {
    const { $schema, ...inputSchema } = z.toJSONSchema(CLI_REQUEST_SCHEMAS[verb as CliVerb])
    const bound = worker ? ['dispatchId'] : ['botId', 'roomId']
    for (const key of bound) delete inputSchema.properties?.[key]
    inputSchema.required = inputSchema.required?.filter(key => !bound.includes(key)) ?? []
    const name = 'room_' + verb.replaceAll('-', '_')
    return { verb: verb as CliVerb, spec: { type: 'function', name, description, inputSchema } }
  })
}

const manual = specs(botTools, false)
const noDupAdd = ' Do not call this for an @-mentioned task: the system already opened an item for this turn.'
const omit = ' Omit itemId inside a turn the human @-ed you about: the system tracks that item.'
const members = specs({
  ...botTools,
  'item-add': botTools['item-add'] + noDupAdd,
  'item-update': botTools['item-update'] + omit,
  'item-ask': botTools['item-ask'] + omit,
}, false)
const workers = specs(workerTools, true)

export interface ToolContext extends SpawnIdentity {
  readonly itemsAutoCreate?: boolean | undefined
  readonly sink: BackendSink
  readonly dispatch?: CliDispatcher | undefined
  readonly isAllowed?: ((botId: string, toolName: string) => boolean) | undefined
}

export function roomTools(ctx: ToolContext) {
  const tools = ctx.dispatchId !== undefined ? workers : ctx.itemsAutoCreate === false ? manual : members
  let prompts = 0
  return {
    specs: ctx.dispatch ? tools.map(t => t.spec) : [],
    async request(method: string, params: Record<string, unknown>, turnOpId: string) {
      if (method === 'item/tool/call') {
        const tool = tools.find(t => t.spec.name === params.tool)
        const reply = (success: boolean, text: string) => ({ success, contentItems: [{ type: 'inputText', text }] })
        if (!ctx.dispatch || !tool || !isRecord(params.arguments) || params.namespace != null) return reply(false, 'Unavailable room tool')
        const identity = { botId: ctx.botId, dispatchId: ctx.dispatchId, roomId: ctx.roomId, turnOpId: ctx.turnOpId }
        const bound = ctx.dispatchId === undefined ? { botId: ctx.botId, roomId: ctx.roomId } : { dispatchId: ctx.dispatchId }
        try {
          const result = await ctx.dispatch(tool.verb, { ...params.arguments, ...bound }, identity)
          return reply(true, JSON.stringify(result ?? null))
        } catch (error) {
          return reply(false, causeOf(error))
        }
      }
      if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' }
      if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null }
      const id = typeof params.approvalId === 'string' ? params.approvalId : params.itemId
      const callId = typeof id === 'string' ? id : ''
      const blocked = !callId || ++prompts > 64
      if (method === 'item/tool/requestUserInput') {
        const raw = params.questions
        if (blocked || ctx.dispatchId !== undefined || !ctx.sink.onQuestion || !Array.isArray(raw)
          || raw.some(q => !isRecord(q) || q.isSecret === true || typeof q.id !== 'string')) return { answers: {} }
        const card = askQuestionsOf(params)
        if (!card) return { answers: {} }
        const result = await ctx.sink.onQuestion({ ...card, toolName: 'request_user_input', turnOpId, callId })
        if (result.kind !== 'answered') return { answers: {} }
        return { answers: Object.fromEntries(raw.map((q, i) => [q.id, { answers: result.choices[i] ?? [] }])) }
      }
      const command = method === 'item/commandExecution/requestApproval'
      if (!command && method !== 'item/fileChange/requestApproval') throw new Error('Unsupported Codex request')
      const toolName = command ? 'Codex.commandExecution' : 'Codex.fileChange'
      const reason = ['command', 'cwd', 'grantRoot', 'networkApprovalContext', 'additionalPermissions', 'reason'].flatMap(key => {
        const value = params[key]
        return value == null ? [] : [key + ': ' + stripInvisible(typeof value === 'string' ? value : JSON.stringify(value))]
      }).join('\n')
      if (Array.isArray(params.availableDecisions) && !params.availableDecisions.includes('accept')) {
        return { decision: params.availableDecisions.includes('decline') ? 'decline' : 'cancel' }
      }
      if (blocked || reason.length > 8000) return { decision: 'decline' }
      if (ctx.isAllowed?.(ctx.botId, toolName)) return { decision: 'accept' }
      const outcome = await ctx.sink.onApproval({ callId, toolName, turnOpId, dispatchId: ctx.dispatchId, reason })
      return { decision: outcome === 'allowed-once' ? 'accept' : 'decline' }
    },
  }
}
