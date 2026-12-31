/**
 * The bot-rooms CLI usage text both CLI backends hand to an agent (`backends/cli-acp` writes it
 * into every prompt, `backends/claude-stream-json` into the appended system prompt), so the two
 * stay one contract (ADR-13): the verbs, the `--bot-id` binding and the rule that the token is
 * already in the environment and is never printed.
 */
import { TASK_ITEMS_RULE_CLI } from './itemRule.ts'

export function cliSection(botId: string, cliPath: string, autoCreate = true): string {
  const itemArg = autoCreate ? '[--item-id <itemId>]' : '--item-id <itemId>'
  const itemAddNote = autoCreate
    ? 'only for self-initiated work or a separate sub-task — do not duplicate the item already opened for an @-mentioned turn; planned; the answer carries its id'
    : 'a tracked unit of work the human can follow; planned; the answer carries its id'
  return [
    '## bot-rooms CLI (local; already authenticated through the environment — never print the token)',
    `- Remember something: node "${cliPath}" memory-write --bot-id ${botId} --text "<note>"`,
    `- Create a work item you own (${itemAddNote}): node "${cliPath}" item-add --bot-id ${botId} --room-id <the room's name as written in your turn, or its id> --title "<short title>" [--description "<what it is about>"]`,
    `- Update a work item: node "${cliPath}" item-update --bot-id ${botId} ${itemArg} [--to <status>] [--note "<text>"] [--comment "<text>"]`,
    `- Ask the human about an item: node "${cliPath}" item-ask --bot-id ${botId} ${itemArg} --questions '<json array of {prompt, options}>'`,
    ...(autoCreate ? [`- ${TASK_ITEMS_RULE_CLI}`] : []),
    `- Answer a hand-off: node "${cliPath}" handoff-reply --bot-id ${botId} --handoff-id <id> --accept <true|false> [--reason "<text>"]`,
    `- Start a worker (a separate agent session in a new git worktree of the repository; it reports progress on a card in the room and ends with worker-done — up to 3 at a time for you): node "${cliPath}" dispatch --bot-id ${botId} --room-id <the room's name as written in your turn, or its id> --task "<the complete task>" [--repo <one of your working directories, exactly as it is written in your profile; the room's default when omitted>] [--item-id <id> to link a work item: its owner is woken when the worker reports, so pass it when the human asked you about that item]`,
    `- Keep changing a task after its worker reported (change the ask, add what it missed, retry a failed one): node "${cliPath}" dispatch-follow-up --bot-id ${botId} --dispatch-id <the worker's dispatch id, as returned by dispatch or dispatch-follow-up> --revision "<what the new round must do>" --mode <resume|fresh> [--timeout-ms 120000] — the next round runs in the SAME worktree and branch and sees the previous rounds' commits and uncommitted work (a worker still running is cancelled first, which can outlast the default 30 s request timeout; a call that timed out still opens its round, so pass --timeout-ms rather than retrying). --mode is yours to choose: resume continues the previous round's agent session with the revision as its next message (it keeps its full context; right when the revision builds on what it just did); fresh starts a new session that gets only a pointer and the revision and reads the previous round on demand (right when the old context would mislead or you want a clean start). The answer's mode is the one that ran: a resume whose session could not be restored opens fresh. Use it instead of dispatching the task again into a new worktree. A task has a bounded number of rounds; when told it is reached, start a new task with dispatch.`,
  ].join('\n')
}

/**
 * The three verbs a worker has (`host/cli` refuses the worker verbs for any token not bound to that
 * dispatch, so the id in these lines is the one the child's own token carries — it cannot report
 * for another dispatch). The bot verbs are left out on purpose: a worker is not the bot. A follow-up
 * round opened fresh is briefed with a pointer only (design 010 R2): the previous round's facts come from `prev-round`.
 */
export function workerCliSection(cliPath: string, dispatchId: string): string {
  return [
    '## bot-rooms CLI (local; already authenticated through the environment — never print the token)',
    'The CLI is already authenticated for you: its token is in the environment variable DSH_BOT_ROOMS_TOKEN and the script path in DSH_BOT_ROOMS_CLI.',
    `- Report each meaningful step with: node "${cliPath}" progress --dispatch-id ${dispatchId} --text "<step>"`,
    `- When finished (or failed) report exactly once with: node "${cliPath}" worker-done --dispatch-id ${dispatchId} --subject "<summary>" --body "<details>" [--outcome failed]`,
    `- When you are a follow-up round of a task and need what the previous round did (its complete task, how it ended, its report, last steps, the task's commits), read it with: node "${cliPath}" prev-round --dispatch-id ${dispatchId}`,
    'The outcome is succeeded unless you pass --outcome failed; the body says in three sentences what you did, what you found, what remains.',
  ].join('\n')
}
