import type { Context } from '@deepseek-ai/cordis'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { TaskSummaryModel } from './summary.ts'

const PURPOSE = 'bot-rooms-task-summary'
declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { [PURPOSE]: true }
  interface MessageSourceMap { [PURPOSE]: { kind: typeof PURPOSE } & ContextFormed }
}

/** Keep the peer optional even at module-load time on older dsh installations. */
export async function createTaskSummary(ctx: Context): Promise<TaskSummaryModel | undefined> {
  if (ctx.get('auxiliaryModel') === undefined) return undefined
  const { AuxiliaryModel } = await import('@deepseek-ai/dsh-auxiliary-model')
  const slot = AuxiliaryModel.bindSlot(ctx, {
    id: PURPOSE, defaultModel: 'auxiliary', defaultEffort: 'lowest', notice: 'history',
    label: { en: 'Bot room tasks', zh: '机器人房间任务总结' },
  }, 'bundle')
  const llm = ctx.get('llm')
  if (!llm) return undefined
  const { createUserMessage, BlockAssembler } = await import('@deepseek-ai/dsh-llm')
  return {
    async run({ system, text, bots }, signal) {
      const { route, configure } = await slot.resolve(undefined, signal)
      const call = await llm.prepareCall({ ...route, maxTokens: LIMITS.summaryMaxTokens }, signal, configure)
      const messages = [createUserMessage({
        content: [{ type: 'text', text: JSON.stringify({ text, bots }) }], source: { kind: PURPOSE },
      })]
      const assembler = new BlockAssembler()
      // BlockAssembler defaults to stop even when the stream ends without a finish frame.
      let finished = false
      for await (const chunk of call.stream({ ...call.config, purpose: PURPOSE, system, messages, signal })) {
        signal.throwIfAborted()
        if (chunk.type === 'finish') finished = true
        assembler.push(chunk)
      }
      return { finish: finished ? assembler.finish.kind : 'incomplete', text: assembler.blocks().map(b => b.type === 'text' ? b.text : '').join('') }
    },
  }
}
