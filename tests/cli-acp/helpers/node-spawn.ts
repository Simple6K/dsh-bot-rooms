/**
 * Test double for `ctx.subprocess.spawn`: `node:child_process.spawn` shaped as the structural
 * `SubprocessHandleLike` the CLI adapters accept (`stdin` / `stdout` pipes, `stderr` piped or
 * inherited as the spec asks, `done`, idempotent `terminate`, `waitForExit(signal)` over the
 * child's exit). Records every spec and every terminate call so tests can assert on env, cwd and
 * the F5 ladder.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { SubprocessHandleLike, SubprocessSpecLike } from '../../../host/backends/process.ts'

export interface RecordedSpawn {
  readonly spec: SubprocessSpecLike
  readonly child: ChildProcess
  readonly handle: SubprocessHandleLike
  terminates: number
}

export interface NodeSpawn {
  (spec: SubprocessSpecLike): SubprocessHandleLike
  readonly calls: RecordedSpawn[]
}

export function createNodeSpawn(): NodeSpawn {
  const calls: RecordedSpawn[] = []
  const spawn = (spec: SubprocessSpecLike): SubprocessHandleLike => {
    const child = nodeSpawn(spec.argv[0] as string, [...spec.argv.slice(1)], {
      cwd: spec.cwd, stdio: ['pipe', 'pipe', spec.stdio.stderr], env: { ...process.env, ...(spec.env ?? {}) },
    })
    // Like the real seam (`types.ts:169-196`): `done` resolves with exit facts, and rejects for a spawn failure (ENOENT ...).
    const exit = new Promise<{ readonly exitCode: number | null; readonly signal: string | null }>((resolve, reject) => {
      child.once('exit', (exitCode, signal) => { resolve({ exitCode, signal: signal ?? null }) })
      child.once('error', (error) => { reject(error) })
    })
    const record: RecordedSpawn = {
      spec, child, terminates: 0,
      handle: {
        stdin: child.stdin ?? undefined,
        stdout: child.stdout ?? undefined,
        stderr: child.stderr ?? undefined,
        done: exit,
        terminate: () => { record.terminates += 1; if (child.exitCode === null) child.kill('SIGTERM') },
        waitForExit: async (signal) => {
          if (child.exitCode !== null) return true
          const aborted = new Promise<false>((resolve) => {
            signal?.addEventListener('abort', () => { resolve(false) }, { once: true })
          })
          return Promise.race([exit.then(() => true), aborted])
        },
      },
    }
    calls.push(record)
    return record.handle
  }
  return Object.assign(spawn, { calls })
}

export const fakeAcpServer = fileURLToPath(new URL('../fake-acp-server.mjs', import.meta.url))
