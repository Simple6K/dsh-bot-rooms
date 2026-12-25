/**
 * Design 010 §3: the two CLI verbs the kinds without model tools use — `dispatch-follow-up` (a bot opens the next round of
 * its own lineage) and `prev-round` (a worker reads its previous round). Their bodies are the token-guarded wire; the verb
 * cases themselves (`host/cli`) are covered by `tests/cli-acp/cli-follow-up.test.ts`.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { FOLLOW_UP_MODES } from '../../shared/protocol/enums.ts'
import { CLI_REQUEST_SCHEMAS, parseCliRequest } from '../../shared/protocol/cli.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { CLI_VERBS, cliRoutePath } from '../../shared/protocol/routes.ts'

test('dispatch-follow-up takes a bot id, the tip\'s dispatch id, a revision of 1..itemTextMax and a REQUIRED mode of resume | fresh (design 010 R2)', () => {
  const body = { botId: 'b1', dispatchId: 'disp_1', revision: 'also cover the edge case', mode: 'fresh' }
  assert.deepEqual(parseCliRequest('dispatch-follow-up', body), { ...body, type: 'dispatch-follow-up' })
  assert.deepEqual(parseCliRequest('dispatch-follow-up', { ...body, mode: 'resume' }), { ...body, mode: 'resume', type: 'dispatch-follow-up' })
  const schema = CLI_REQUEST_SCHEMAS['dispatch-follow-up']
  assert.equal(schema.safeParse({ ...body, revision: 'x'.repeat(LIMITS.itemTextMax) }).success, true)
  assert.equal(schema.safeParse({ ...body, revision: 'x'.repeat(LIMITS.itemTextMax + 1) }).success, false, 'over the bound')
  assert.equal(schema.safeParse({ ...body, revision: '' }).success, false, 'an empty revision')
  assert.equal(schema.safeParse({ botId: 'b1', dispatchId: 'disp_1', mode: 'fresh' }).success, false, 'revision is required')
  assert.equal(schema.safeParse({ botId: 'b1', revision: 'r', mode: 'fresh' }).success, false, 'the tip is named, never the body\'s room')
  assert.equal(schema.safeParse({ dispatchId: 'disp_1', revision: 'r', mode: 'fresh' }).success, false, 'botId repeats the token\'s identity')
  // The bot chooses how to continue (R2): a missing or unknown mode never reaches the host, so it never cancels a running tip.
  assert.equal(schema.safeParse({ botId: 'b1', dispatchId: 'disp_1', revision: 'r' }).success, false, 'mode is required')
  assert.equal(schema.safeParse({ ...body, mode: '' }).success, false, 'an empty mode')
  assert.equal(schema.safeParse({ ...body, mode: 'new' }).success, false, 'not a mode')
  assert.equal(schema.safeParse({ ...body, mode: 'FRESH' }).success, false, 'case-sensitive')
  assert.equal(schema.safeParse({ ...body, mode: 'fresh', resume: true }).success, true, 'unknown keys are stripped')
})

test('prev-round takes exactly the caller\'s dispatch id; without it the verb is invalidRequest', () => {
  assert.deepEqual(parseCliRequest('prev-round', { dispatchId: 'disp_2' }), { dispatchId: 'disp_2', type: 'prev-round' })
  assert.throws(() => parseCliRequest('prev-round', {}), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
  assert.equal(CLI_REQUEST_SCHEMAS['prev-round'].safeParse({ dispatchId: '' }).success, false)
  // The previous round is never a parameter: the record's `followUpOf` decides (a worker token asks only about its own round).
  assert.equal(CLI_REQUEST_SCHEMAS['prev-round'].safeParse({ dispatchId: 'disp_2', prevDispatchId: 'other' }).success, true, 'unknown keys are stripped; `prevDispatchId` decides nothing')
})

test('both verbs are registered routes under the CLI prefix, one path each', () => {
  for (const verb of ['dispatch-follow-up', 'prev-round'] as const) {
    assert.ok((CLI_VERBS as readonly string[]).includes(verb), verb)
    assert.ok(verb in CLI_REQUEST_SCHEMAS, `${verb} has a schema`)
    assert.equal(cliRoutePath(verb), `/dsh-bot-rooms/cli/${verb}`)
  }
  assert.deepEqual([...FOLLOW_UP_MODES], ['resume', 'fresh'], 'the wire enumerates exactly the two modes (the domain union mirrors it, I15)')
})
