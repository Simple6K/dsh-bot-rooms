/**
 * Shell runner behind `bot-rooms_worker_shell`: one `/bin/sh -c` command inside the worker's own
 * worktree, with a timeout and an output cap. The environment is the dsh scrub (`subprocess/src/
 * index.ts:54,73-77`): credential-shaped names (`KEY|PASSWORD|SECRET|TOKEN`) and every `DSH_*` name
 * are dropped, as for any harness child. Like `backends/git` this uses `node:child_process` for a
 * one-shot command (I-11).
 */
import { execFile } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'

export interface ShellRequest {
  readonly cwd: string
  readonly command: string
  readonly timeoutMs: number
  /** Per stream, in UTF-16 code units; the tail is kept and the result is marked truncated. */
  readonly maxOutputChars: number
}

export interface ShellResult {
  readonly exitCode: number | null
  readonly signal: string | null
  readonly stdout: string
  readonly stderr: string
  readonly truncated: boolean
  readonly timedOut: boolean
}

export type ShellRunner = (request: ShellRequest, signal?: AbortSignal) => Promise<ShellResult>

/** dsh `SENSITIVE_ENV_PATTERN` + the `DSH_` prefix; the same rule for every child this plugin spawns. */
export const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/i

export function scrubbedEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue
    if (SENSITIVE_ENV_PATTERN.test(key) || key.toUpperCase().startsWith('DSH_')) continue
    env[key] = value
  }
  return env
}

/** The one `execFile` shape the runner uses (utf8 default), so a test can inject a double. */
export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly timeout: number; readonly killSignal: 'SIGKILL'; readonly maxBuffer: number; readonly env: NodeJS.ProcessEnv },
  callback: (error: ExecError | null, stdout: string, stderr: string) => void,
) => ChildProcess

export interface ExecError extends Error {
  readonly code: number | string | null | undefined
  readonly killed: boolean | undefined
  readonly signal: NodeJS.Signals | null | undefined
}

const MAX_BUFFER = 4 * 1024 * 1024

function tail(text: string, max: number): { readonly text: string; readonly truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: `…${text.slice(text.length - max)}`, truncated: true }
}

export function createShellRunner(options: { readonly execFile?: ExecFileLike; readonly env?: NodeJS.ProcessEnv } = {}): ShellRunner {
  const exec: ExecFileLike = options.execFile ?? execFile as unknown as ExecFileLike
  return (request, signal) => new Promise<ShellResult>((resolve, reject) => {
    let aborted = false
    const child = exec('/bin/sh', ['-c', request.command], {
      cwd: request.cwd, timeout: request.timeoutMs, killSignal: 'SIGKILL', maxBuffer: MAX_BUFFER, env: scrubbedEnv(options.env),
    }, (error, stdout, stderr) => {
      // `killed` is set only when the runner killed the child: by the timeout (SIGKILL) or by an abort.
      const timedOut = error !== null && error.killed === true && !aborted && error.signal === 'SIGKILL'
      if (error !== null && !timedOut && aborted) {
        reject(new Error('shell command aborted'))
        return
      }
      if (error !== null && !timedOut && typeof error.code !== 'number') {
        reject(new Error(`shell could not run: ${error.message}`))
        return
      }
      const outCut = tail(stdout, request.maxOutputChars)
      const errCut = tail(stderr, request.maxOutputChars)
      resolve({
        exitCode: timedOut ? null : error === null ? 0 : (error.code as number),
        signal: timedOut ? 'SIGKILL' : null,
        stdout: outCut.text,
        stderr: errCut.text,
        truncated: outCut.truncated || errCut.truncated,
        timedOut,
      })
    })
    const onAbort = (): void => {
      aborted = true
      child.kill('SIGKILL')
    }
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    child.once('close', () => signal?.removeEventListener('abort', onAbort))
  })
}
