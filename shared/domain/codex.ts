/**
 * The model and the reasoning effort are user-selectable (`--model=<m>`, `--effort=<level>`; the level is whatever
 * the CLI's model catalog lists, e.g. `high` or CC Switch's `persistent`). The adapter owns the transport, sandbox
 * and approval policy, so everything else is refused.
 */
export interface CodexOptions {
  readonly model: string | undefined
  readonly effort: string | undefined
}

const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/u
const FLAGS = { '--model': 'model', '-m': 'model', '--effort': 'effort', '--reasoning-effort': 'effort' } as const

export function codexOptions(args: readonly string[]): CodexOptions {
  const out: { model?: string; effort?: string } = {}
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? ''
    const eq = token.indexOf('=')
    const key = FLAGS[(eq === -1 ? token : token.slice(0, eq)) as keyof typeof FLAGS]
    const value = eq === -1 ? args[i + 1] : token.slice(eq + 1)
    if (key === undefined || !value || !NAME.test(value)) {
      throw new Error('Codex accepts only --model=<model> and --effort=<level>, or no arguments')
    }
    if (eq === -1) i += 1
    out[key] = value
  }
  return { model: out.model, effort: out.effort }
}
