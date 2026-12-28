/** Only the model is user-selectable. The adapter owns the transport, sandbox and approval policy. */
export function codexModel(args: readonly string[]): string | undefined {
  if (args.length === 0) return undefined
  const model = args.length === 2 && (args[0] === '-m' || args[0] === '--model') ? args[1]
    : args.length === 1 && args[0]?.startsWith('--model=') ? args[0].slice(8) : undefined
  if (!model || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/u.test(model)) {
    throw new Error('Codex accepts only --model=<model> or no arguments')
  }
  return model
}
