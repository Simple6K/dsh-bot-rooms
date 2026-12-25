/**
 * Test double for `ctx.subprocess.spawn`: `node:child_process.spawn` shaped as the structural
 * `SubprocessHandleLike` the CLI adapters accept (`stdin` / `stdout` pipes, `stderr` piped or
 * inherited as the spec asks, `done`, idempotent `terminate`, `waitForExit(signal)` over the
 * child's exit). #4: it mirrors the production local seam (`dsh-subprocess-local`): POSIX children
 * run in a detached process group, `terminate()` signals the whole group (SIGTERM, then SIGKILL
 * after `graceMs`), and `waitForExit()` waits until the group is empty — not only the direct child.
 * The env is scrubbed the way the seam scrubs it (`scrubbedEnv`: credential-named and `DSH_*` entries dropped) before
 * the spec's explicit entries are merged — the adapters rely on that scrub (`spawnEnvOf`: 「explicit env merges after
 * the scrub」), and a bot session running the suite carries a live `DSH_BOT_ROOMS_*` set that must not reach a fake
 * CLI (#29).
 * Records every spec and every terminate call so tests can assert on env, cwd and the F5 ladder.
 */
import { spawn as nodeSpawn, spawnSync, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { SubprocessHandleLike, SubprocessSpecLike } from '../../../host/backends/process.ts'
import { scrubbedEnv } from '../../../host/tools/shell.ts'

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
      cwd: spec.cwd, stdio: ['pipe', 'pipe', spec.stdio.stderr], env: { ...scrubbedEnv(), ...(spec.env ?? {}) },
      detached: process.platform !== 'win32', windowsHide: process.platform === 'win32',
    })
    const pid = child.pid
    let exited = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const groupAlive = (): boolean => {
      if (pid === undefined || process.platform === 'win32') return false
      try {
        process.kill(-pid, 0)
        return true
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM'
      }
    }
    const signalGroup = (signal: NodeJS.Signals): void => {
      if (pid === undefined) return
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
        return
      }
      try {
        process.kill(-pid, signal)
      } catch {
        try {
          child.kill(signal)
        } catch {
          // The child and its group are already gone.
        }
      }
    }
    // Like the real seam (`types.ts:169-196`): `done` resolves with exit facts, and rejects for a spawn failure (ENOENT ...).
    const exit = new Promise<{ readonly exitCode: number | null; readonly signal: string | null }>((resolve, reject) => {
      child.once('exit', (exitCode, signal) => {
        exited = true
        if (!groupAlive() && killTimer !== undefined) clearTimeout(killTimer)
        resolve({ exitCode, signal: signal ?? null })
      })
      child.once('error', (error) => {
        exited = true
        if (killTimer !== undefined) clearTimeout(killTimer)
        reject(error)
      })
    })
    let escalated = false
    const record: RecordedSpawn = {
      spec, child, terminates: 0,
      handle: {
        stdin: child.stdin ?? undefined,
        stdout: child.stdout ?? undefined,
        stderr: child.stderr ?? undefined,
        done: exit,
        terminate: () => {
          record.terminates += 1
          if (escalated) return
          escalated = true
          signalGroup('SIGTERM')
          // Production stages TERM before KILL: the group gets `graceMs` to go, then SIGKILL reaches every member.
          killTimer = setTimeout(() => {
            if (!exited || groupAlive()) signalGroup('SIGKILL')
          }, spec.graceMs)
          killTimer.unref?.()
        },
        waitForExit: async (signal) => {
          // The managed range is the whole group: a child that exited while its descendants still hold the group is not gone.
          if (exited && !groupAlive()) return true
          if (signal?.aborted === true) return false
          return await new Promise<boolean>((resolve) => {
            let done = false
            let timer: ReturnType<typeof setInterval> | undefined
            const finish = (value: boolean): void => {
              if (done) return
              done = true
              if (timer !== undefined) clearInterval(timer)
              if (exited && !groupAlive() && killTimer !== undefined) clearTimeout(killTimer)
              signal?.removeEventListener('abort', onAbort)
              resolve(value)
            }
            const onAbort = (): void => { finish(false) }
            signal?.addEventListener('abort', onAbort, { once: true })
            timer = setInterval(() => { if (exited && !groupAlive()) finish(true) }, 10)
          })
        },
      },
    }
    calls.push(record)
    return record.handle
  }
  return Object.assign(spawn, { calls })
}

export const fakeAcpServer = fileURLToPath(new URL('../fake-acp-server.mjs', import.meta.url))
