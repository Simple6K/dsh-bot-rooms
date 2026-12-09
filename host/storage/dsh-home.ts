/**
 * `$DSH_HOME` resolution and the `data` category path — a local mirror of
 * `@deepseek-ai/dsh-home-paths` (`packages/util/home-paths/src/index.ts:127-137` `resolveDshHome`,
 * `:211-214` `dshPath`), which is not declared in package.json yet. Precedence: explicit path,
 * non-blank `$DSH_HOME`, then `~/.dsh`. Read lazily so tests can point the env at a temp dir.
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const DSH_HOME_ENV = 'DSH_HOME'
const DSH_HOME_DIR_NAME = '.dsh'
/** Decision 13: `$DSH_HOME/data/<this>/bots/<id>/`. */
export const BOT_HOME_ROOT_NAME = 'dsh-bot-rooms'

export type Env = Readonly<Record<string, string | undefined>>

function expandHomePath(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/** Blank / whitespace-only `$DSH_HOME` counts as unset (never resolves to the cwd). */
export function resolveDshHome(env: Env = process.env): string {
  const fromEnv = env[DSH_HOME_ENV]
  const selected = fromEnv !== undefined && fromEnv.trim().length > 0 ? fromEnv : join(homedir(), DSH_HOME_DIR_NAME)
  return resolve(expandHomePath(selected))
}

/** `dshPath('data', ...segments)` without creating anything. */
export function dataPath(...segments: string[]): string {
  return join(resolveDshHome(), 'data', ...segments)
}

/** Absolute bot home directory (decision 13). */
export function botHomeDir(botId: string, env: Env = process.env): string {
  return join(resolveDshHome(env), 'data', BOT_HOME_ROOT_NAME, 'bots', botId)
}
