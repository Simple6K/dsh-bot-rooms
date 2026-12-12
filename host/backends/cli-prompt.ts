/**
 * The bot-rooms CLI usage text both CLI backends hand to an agent (`backends/cli-acp` writes it
 * into every prompt, `backends/claude-stream-json` into the appended system prompt), so the two
 * stay one contract (ADR-13): the verbs, the `--bot-id` binding and the rule that the token is
 * already in the environment and is never printed.
 */
export function cliSection(botId: string, cliPath: string): string {
  return [
    '## bot-rooms CLI (local; already authenticated through the environment — never print the token)',
    `- Remember something: node "${cliPath}" memory-write --bot-id ${botId} --text "<note>"`,
    `- Update a work item: node "${cliPath}" item-update --bot-id ${botId} --item-id <itemId> [--to <status>] [--note "<text>"] [--comment "<text>"]`,
    `- Ask the human about an item: node "${cliPath}" item-ask --bot-id ${botId} --item-id <itemId> --questions '<json array of {prompt, options}>'`,
    `- Answer a hand-off: node "${cliPath}" handoff-reply --bot-id ${botId} --handoff-id <id> --accept <true|false> [--reason "<text>"]`,
    `- Start a worker (a separate agent session in a new git worktree of the repository; it reports progress on a card in the room and ends with worker-done — up to 3 at a time for you): node "${cliPath}" dispatch --bot-id ${botId} --room-id <the room's name as written in your turn, or its id> --task "<the complete task>" [--repo <one of your working directories, exactly as it is written in your profile; the room's default when omitted>] [--item-id <id> to link a work item: its owner is woken when the worker reports, so pass it when the human asked you about that item]`,
  ].join('\n')
}

/**
 * The two verbs a worker has (`host/cli` refuses the worker verbs for any token not bound to that
 * dispatch, so the id in these lines is the one the child's own token carries — it cannot report
 * for another dispatch). The bot verbs are left out on purpose: a worker is not the bot.
 */
export function workerCliSection(cliPath: string, dispatchId: string): string {
  return [
    '## bot-rooms CLI (local; already authenticated through the environment — never print the token)',
    'The CLI is already authenticated for you: its token is in the environment variable DSH_BOT_ROOMS_TOKEN and the script path in DSH_BOT_ROOMS_CLI.',
    `- Report each meaningful step with: node "${cliPath}" progress --dispatch-id ${dispatchId} --text "<step>"`,
    `- When finished (or failed) report exactly once with: node "${cliPath}" worker-done --dispatch-id ${dispatchId} --subject "<summary>" --body "<details>" [--outcome failed]`,
    'The outcome is succeeded unless you pass --outcome failed; the body says in three sentences what you did, what you found, what remains.',
  ].join('\n')
}
