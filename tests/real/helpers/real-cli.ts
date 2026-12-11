/**
 * Shared seam for the real-CLI tests (`tests/real`): locate a CLI on the PATH, mask anything
 * token-shaped before it is printed, give each test a private empty cwd under the temp dir, and
 * bound every turn. Nothing here reads, writes or prints a credential — the masking is the last
 * line of defence for whatever a real agent prints.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

/** A turn of a real agent: well under the task's 120 s, and above any slow model start. */
export const TURN_TIMEOUT_MS = 110_000

/** 32+ chars of base64 / hex / url-safe runs: what a minted token looks like on this host (`host/cli` `generateToken`). */
const TOKEN_SHAPED = /\b[A-Za-z0-9_-]{32,}\b/gu

/** Masks every token-shaped run so a real agent's output can be printed in a failure message. */
export function mask(text: string): string {
  return text.replace(TOKEN_SHAPED, '[token]')
}

export interface RealCli {
  readonly command: string
  readonly version: string
}

/**
 * The CLI named `command` on the PATH, or undefined. `probe` is the argv that prints a version
 * (bounded at 20 s: a CLI that hangs on `--version` is treated as absent so the suite still runs).
 */
export function findCli(command: string, probe: readonly string[] = ['--version']): RealCli | undefined {
  const which = spawnSync('which', [command], { encoding: 'utf8', timeout: 20_000 })
  if (which.status !== 0 || which.stdout.trim().length === 0) return undefined
  const version = spawnSync(command, [...probe], { encoding: 'utf8', timeout: 20_000, env: { ...process.env } })
  return { command: which.stdout.trim(), version: (version.stdout ?? version.stderr ?? '').trim().split('\n')[0] ?? '' }
}

/** A private empty working directory under the temp dir; removed with the test. */
export function freshCwd(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => { rmSync(dir, { recursive: true, force: true }) })
  return dir
}

/** A turn that never settles past the bound fails with the cause, so a hung agent cannot hold the suite. */
export function withTurnTimeout<T>(work: Promise<T>, what: string, ms = TURN_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { reject(new Error(`${what} did not finish within ${String(ms)} ms`)) }, ms)
    timer.unref?.()
  })
  return Promise.race([work, timeout]).finally(() => { if (timer !== undefined) clearTimeout(timer) })
}

/**
 * Runs `work` with a hard bound. The original error object is rethrown (its class and fields —
 * `BackendOpenError.kind`, `TurnFailed.reason` — are what the caller inspects); only `message` is
 * prefixed with `what` and token-masked.
 */
export async function bounded<T>(work: () => Promise<T>, what: string, ms?: number): Promise<T> {
  try {
    return await withTurnTimeout(work(), what, ms)
  } catch (error) {
    if (error instanceof Error) {
      error.message = `${what}: ${mask(error.message)}`
      throw error
    }
    throw new Error(`${what}: ${mask(String(error))}`)
  }
}
