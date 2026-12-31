/**
 * `host/backends/cli-prompt` — the one CLI usage text both CLI backends hand to an agent (ADR-13): every verb of `bin/bot-rooms.mjs`
 * the caller is allowed is named with its identity bound, so the prompt and the script stay one contract. Design 010 added
 * `dispatch-follow-up` to the bot section (after `dispatch`) and `prev-round` to the worker section.
 */
import { TASK_ITEMS_RULE, TASK_ITEMS_RULE_CLI, TASK_ITEMS_RULE_MCP } from '../../host/backends/itemRule.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { cliSection, workerCliSection } from '../../host/backends/cli-prompt.ts'

const CLI = '/pkg/bin/bot-rooms.mjs'

describe('backends/cli-prompt (one contract for cli-acp and claude-stream-json, ADR-13)', () => {
  it('the bot section names every bot verb with --bot-id bound, and design 010\'s dispatch-follow-up right after dispatch', () => {
    const section = cliSection('bot-1', CLI)
    const disabled = cliSection('bot-1', CLI, false)
    assert.ok(!disabled.includes(TASK_ITEMS_RULE_CLI))
    assert.ok(section.includes('do not duplicate the item already opened for an @-mentioned turn'))
    assert.ok(!disabled.includes('do not duplicate the item already opened for an @-mentioned turn'))
    assert.match(TASK_ITEMS_RULE, /不要再调用 item_add 重复建单/u)
    assert.match(TASK_ITEMS_RULE_CLI, /do not call item-add to create a duplicate/u)
    assert.match(TASK_ITEMS_RULE_MCP, /do not call room_item_add to create a duplicate/u)
    assert.ok(disabled.includes('item-update --bot-id bot-1 --item-id <itemId>'))
    for (const verb of ['item-update', 'item-ask']) assert.ok(section.includes(verb + ' --bot-id bot-1 [--item-id <itemId>]'))
    assert.ok(section.indexOf('item-ask --bot-id') < section.indexOf(TASK_ITEMS_RULE_CLI))
    assert.ok(section.indexOf(TASK_ITEMS_RULE_CLI) < section.indexOf('handoff-reply --bot-id'))
    assert.match(section, /^## bot-rooms CLI \(local; already authenticated through the environment — never print the token\)/u)
    for (const verb of ['memory-write', 'item-add', 'item-update', 'item-ask', 'handoff-reply', 'dispatch', 'dispatch-follow-up']) {
      assert.ok(section.includes(`node "${CLI}" ${verb} --bot-id bot-1 `), verb)
    }
    // #32: a CLI-kind bot could only change items; the create line comes first and names the room like dispatch does.
    assert.match(section, /item-add --bot-id bot-1 --room-id .* --title/u)
    assert.ok(section.indexOf('item-add --bot-id bot-1') < section.indexOf('item-update --bot-id bot-1'), 'the create line precedes the update line')
    assert.match(section, /dispatch --bot-id bot-1 --room-id/u)
    assert.ok(section.indexOf('dispatch --bot-id bot-1') < section.indexOf('dispatch-follow-up --bot-id bot-1'), 'the follow-up line follows the dispatch line')
    assert.match(section, /dispatch-follow-up --bot-id bot-1 --dispatch-id .* --revision ".*" --mode <resume\|fresh>/u)
    assert.match(section, /SAME worktree and branch/u)
    assert.match(section, /still running is cancelled first/u)
    // R2: the bot chooses the mode, so the text says what each one is for and that the answer's mode reports a fallback.
    assert.match(section, /resume continues the previous round's agent session with the revision as its next message/u)
    assert.match(section, /fresh starts a new session that gets only a pointer and the revision and reads the previous round on demand/u)
    assert.match(section, /The answer's mode is the one that ran: a resume whose session could not be restored opens fresh/u)
    // The verb answers only after the cancel, the retire wait (≤ 10 s) and the new spawn: longer than the bin's default 30 s,
    // and a timed-out call still opens its round — so the line says to raise the timeout and not to retry.
    assert.match(section, /--mode <resume\|fresh> \[--timeout-ms 120000\]/u)
    assert.match(section, /a call that timed out still opens its round/u)
    assert.match(section, /instead of dispatching the task again into a new worktree/u, 'the bot is told to continue a task, not to re-dispatch it')
    assert.doesNotMatch(section, /prev-round/u, 'the worker verb is not offered to a bot')
  })

  it('the worker section names progress, worker-done and design 010\'s prev-round with the bound dispatch id, and no bot verb', () => {
    const section = workerCliSection(CLI, 'disp_1')
    assert.ok(!section.includes(TASK_ITEMS_RULE_CLI))
    for (const verb of ['progress', 'worker-done', 'prev-round']) {
      assert.ok(section.includes(`node "${CLI}" ${verb} --dispatch-id disp_1`), verb)
    }
    assert.match(section, /read it with: node "\/pkg\/bin\/bot-rooms.mjs" prev-round --dispatch-id disp_1/u)
    // R2: a fresh follow-up round is briefed with a pointer only, so the worker section offers the previous round's facts.
    assert.match(section, /need what the previous round did/u)
    assert.doesNotMatch(section, /--bot-id/u)
    assert.doesNotMatch(section, /dispatch-follow-up/u, 'a worker does not follow up on workers')
  })
})
