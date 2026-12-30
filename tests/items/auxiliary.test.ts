import assert from 'node:assert/strict'
import test from 'node:test'
import { createTaskSummary } from '../../host/items/auxiliary.ts'

test('real bindSlot and block assembly with local services, no model traffic', async () => {
  const id = 'bot-rooms-task-summary'
  const tasks = new Map<string, unknown[]>()
  const auxiliary = {
    tasks, preferences: new Map([[id, {}]]),
    checkDeclaration(task: { id: string }) { assert.equal(task.id, id) },
    register(task: { id: string }) { tasks.set(task.id, [task]) },
    select: () => ({ route: { provider: 'test', model: 'local' }, configure: () => ({}) }),
  }
  let finish: string | undefined = 'stop'
  const llm = {
    async prepareCall(options: unknown) {
      assert.deepEqual(options, { provider: 'test', model: 'local', maxTokens: 2048 })
      return {
        config: {},
        async *stream(input: { purpose: string; system: string; messages: { content: { text: string }[] }[] }) {
          assert.equal(input.purpose, id)
          assert.equal(input.system, 'system')
          assert.deepEqual(JSON.parse(input.messages[0]!.content[0]!.text), { text: 'test', bots: [] })
          yield { type: 'reasoning-delta', index: 0, text: 'ignored' }
          yield { type: 'text-delta', index: 1, text: '[' }
          yield { type: 'text-delta', index: 1, text: ']' }
          if (finish) yield { type: 'finish', reason: { kind: finish } }
        },
      }
    },
  }
  const ctx = {
    fiber: { entry: { options: { id: 'bot-rooms' } } },
    get: (key: string) => key === 'auxiliaryModel' ? auxiliary : llm,
    inject: (_keys: string[], fn: (child: unknown) => void) => fn({ auxiliaryModel: auxiliary, effect: (f: () => void) => f() }),
  }
  const model = await createTaskSummary(ctx as never)
  assert.ok(model)
  assert.deepEqual(tasks.get(id)?.[0], {
    id, defaultModel: 'auxiliary', defaultEffort: 'lowest', notice: 'history', rowId: 'bot-rooms',
    label: { en: 'Bot room tasks', zh: '机器人房间任务总结' }, settingsNs: 'auxiliary-model-' + id,
  })
  const run = () => model.run({ system: 'system', text: 'test', bots: [] }, new AbortController().signal)
  assert.deepEqual(await run(), { finish: 'stop', text: '[]' })
  finish = 'length'
  assert.equal((await run()).finish, 'length')
  finish = undefined
  assert.equal((await run()).finish, 'incomplete')
})
