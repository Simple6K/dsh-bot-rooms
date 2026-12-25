/**
 * Worker-scope tools (design 3.5 worker contract, I8, Orca algorithm ⑥): registered only into the
 * scope of a worker session — the backend binds `{ botId, dispatchId }` when it hands the scope
 * over (3.4 `ToolContext`), so `worker_done` needs no dispatch id and a worker can never report
 * for another dispatch. `bot-rooms_worker_shell` runs one command inside the worker's own worktree
 * (cwd bound, never an argument); it is the one tool tied to the local machine.
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { Dispatch } from '../../shared/domain/types.ts'
import { bool, closed, defineTool, enumeration, int, json, req, str, type ToolDefinition } from './define.ts'
import { reportProgress, runTool, TOOL_LIMITS, type BotToolContext } from './botTools.ts'
import { ToolFailure, toolFailureOf } from './errors.ts'
import { TOOL_NAMES } from './names.ts'
import type { ShellRunner, ShellResult } from './shell.ts'

export interface WorkerToolContext extends BotToolContext {
  readonly dispatchId: string
  readonly shell: ShellRunner
  /** Called after a successful `worker_done`, so the session's worker binding is released. */
  readonly onDone?: ((sessionId: string | undefined) => void) | undefined
}

function runningDispatch(ctx: WorkerToolContext): Dispatch {
  const dispatch = ctx.facade.dispatch.get(ctx.dispatchId)
  if (dispatch === undefined) throw new BotRoomsError('UnknownDispatch', ctx.dispatchId)
  if (dispatch.state !== 'running') throw new BotRoomsError('AlreadyReported', `${ctx.dispatchId} is ${dispatch.state}`)
  return dispatch
}

const shellResultOutput = closed({
  ok: req(bool()),
  exit_code: req(json('Number, or null when the command was killed by the timeout.')),
  signal: req(json('Signal name when killed, else null.')),
  stdout: req(str()), stderr: req(str()), truncated: req(bool()), timed_out: req(bool()),
})

export function createWorkerTools(ctx: WorkerToolContext): ToolDefinition[] {
  const run = (signal: AbortSignal, body: () => Promise<unknown>) => runTool(ctx.log, signal, body)

  return [
    defineTool({
      name: TOOL_NAMES.progressUpdate,
      description: `Report one step of your progress (≤ ${String(TOOL_LIMITS.stepMax)} characters); it is appended to your progress card in the room. Report meaningful steps only.`,
      parameters: { step: req(str('The progress line.')) },
      output: closed({ ok: req(bool()), dispatch_id: req(str()) }),
      environment: 'independent',
      execute: (args, exec) => run(exec.signal, async () => {
        runningDispatch(ctx)
        await reportProgress(ctx, ctx.dispatchId, args.step)
        return { ok: true, dispatch_id: ctx.dispatchId }
      }),
    }),

    defineTool({
      name: TOOL_NAMES.workerDone,
      description: 'Report that your task is finished — exactly once, as the last thing you do. outcome succeeded means the task was completed; failed means it was not (say why in body). body: three sentences — what you did, what you found, what remains.',
      parameters: {
        outcome: req(enumeration(['succeeded', 'failed'], 'succeeded if the task was completed, otherwise failed.')),
        subject: req(str('Short status line, 1..200 characters.')),
        body: req(str(`What you did, found and what remains, ≤ ${String(TOOL_LIMITS.taskMax)} characters.`)),
      },
      output: closed({ ok: req(bool()), dispatch_id: req(str()), outcome: req(str()) }),
      environment: 'independent',
      execute: (args, exec) => {
        const subject = args.subject.trim()
        if (subject.length === 0 || subject.length > 200) return Promise.reject(new ToolFailure('InvalidArguments', 'subject must be 1..200 characters'))
        return run(exec.signal, async () => {
          // I8: `worker_done` takes effect once per dispatch (AlreadyReported afterwards).
          await ctx.facade.dispatch.report(ctx.dispatchId, { dispatchId: ctx.dispatchId, outcome: args.outcome, subject, body: args.body })
          ctx.log('worker.done', { botId: ctx.botId, dispatchId: ctx.dispatchId, outcome: args.outcome })
          ctx.onDone?.(ctx.sessionId)
          return { ok: true, dispatch_id: ctx.dispatchId, outcome: args.outcome }
        })
      },
    }),

    defineTool({
      name: TOOL_NAMES.workerPrevRound,
      description: 'Read the previous round of your task — you are a follow-up round working in the same worktree and branch: its complete task, how it ended, its report, its last progress steps and the commits of the whole task so far. Call it when the summary in your task is not enough. Takes no arguments: the previous round is the one your own dispatch follows. null when you are the first round.',
      // Design 010 N6: no parameters — the dispatch is the scope binding, so a worker can never read another lineage's round.
      parameters: {},
      output: closed({ previous: req(json('The previous round ({round, task, state, report, lastSteps, commits, branch, baseCommit}; report null when it has none), or null for a first round.')) }),
      environment: 'independent',
      execute: (_args, exec) => run(exec.signal, async () => {
        runningDispatch(ctx)
        const previous = await ctx.facade.dispatch.previousRound(ctx.dispatchId)
        ctx.log('worker.prevRound', { botId: ctx.botId, dispatchId: ctx.dispatchId, round: previous?.round ?? null })
        // `undefined` is not a lossless JSON value: the one optional field becomes null for the model.
        return { previous: previous === undefined ? null : { ...previous, report: previous.report ?? null, lastSteps: [...previous.lastSteps], commits: [...previous.commits] } }
      }),
    }),

    defineTool({
      name: TOOL_NAMES.workerShell,
      description: `Run one shell command inside your worktree (your cwd; you cannot change it). Default timeout ${String(TOOL_LIMITS.shellDefaultTimeoutMs / 1000)} s, at most ${String(TOOL_LIMITS.shellMaxTimeoutMs / 1000)} s. Output beyond ${String(TOOL_LIMITS.shellOutputMax)} characters per stream is cut to its tail.`,
      parameters: {
        command: req(str('The shell command line (/bin/sh -c).')),
        timeout_ms: int(`Timeout in milliseconds, 1..${String(TOOL_LIMITS.shellMaxTimeoutMs)}; default ${String(TOOL_LIMITS.shellDefaultTimeoutMs)}.`),
      },
      output: shellResultOutput,
      execute: (args, exec) => run(exec.signal, async () => {
        const dispatch = runningDispatch(ctx)
        const timeoutMs = args.timeout_ms ?? TOOL_LIMITS.shellDefaultTimeoutMs
        if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > TOOL_LIMITS.shellMaxTimeoutMs) {
          throw new ToolFailure('InvalidArguments', `timeout_ms must be 1..${String(TOOL_LIMITS.shellMaxTimeoutMs)}`)
        }
        let result: ShellResult
        try {
          result = await ctx.shell({ cwd: dispatch.worktreePath, command: args.command, timeoutMs, maxOutputChars: TOOL_LIMITS.shellOutputMax }, exec.signal)
        } catch (error) {
          throw toolFailureOf(error)
        }
        ctx.log('worker.shell', { botId: ctx.botId, dispatchId: ctx.dispatchId, exitCode: result.exitCode, timedOut: result.timedOut })
        return { ok: true, exit_code: result.exitCode, signal: result.signal, stdout: result.stdout, stderr: result.stderr, truncated: result.truncated, timed_out: result.timedOut }
      }),
    }),
  ]
}
