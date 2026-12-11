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
  ].join('\n')
}
