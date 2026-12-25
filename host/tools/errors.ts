/**
 * Model-facing failures of the `bot-rooms_*` tools (design 3.4 failure column). A `BotRoomsError`
 * from the Facade is mapped to a `ToolFailure` whose message tells the model what happened and what
 * to do; anything else is surfaced with its text (never swallowed) and logged by the caller. The dsh
 * pipeline renders a throw as the model-facing `Error: <message>` result
 * (`dsh/packages/core/tools/src/pipeline.ts:840-847`).
 */
import { BotRoomsError, type ErrorCode } from '../../shared/protocol/errors.ts'

export class ToolFailure extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ToolFailure'
    this.code = code
  }
}

/** Message per error code; `detail` is the Facade's own detail after the `code:` prefix. */
const MESSAGES: Partial<Record<ErrorCode, (detail: string) => string>> = {
  RoomNotFound: () => 'That room does not exist.',
  NotMember: () => 'You are not a member of that room.',
  BotNotFound: () => 'That bot does not exist.',
  ItemNotFound: () => 'No work item with that id exists.',
  ItemClosed: () => 'The work item is closed. A bot may reopen its own item only to planned or working, and never one a human canceled.',
  // One sentence for both sources: the item tools / `dispatch` (an item of another bot) and `dispatch_follow_up` (another bot's dispatch).
  NotOwner: () => 'Only the owner bot may change that work item or follow up that dispatch.',
  ItemHasOpenWork: (detail) => `The work item still has open work (${detail}). Wait for the workers to finish, or ask the human to close it.`,
  AskClosed: () => 'The question is no longer open.',
  NotAddressee: () => 'That hand-off is addressed to another bot; only the addressee can answer it.',
  AlreadyAnswered: (detail) => `That hand-off is already answered (${detail}); nothing more to do.`,
  UnknownDispatch: () => 'No dispatch of yours with that id exists.',
  AlreadyReported: () => 'This worker already reported; worker_done takes effect once per dispatch.',
  InvalidOutcome: () => 'outcome must be succeeded or failed.',
  TooManyWorkers: (detail) => `Too many workers are running (${detail}); wait for one to finish.`,
  FollowUpLimit: (detail) => `This task has reached its round limit (${detail}); start a new task with bot-rooms_dispatch.`,
  NotYourRepo: (detail) => `repo must be the room's working directory or inside it, or one of your working directories or inside one (${detail}); omit it to use the room default.`,
  NoDefaultWorkingDir: () => 'No repo was given and the room has no default working directory; pass repo.',
  WorktreeFailed: (detail) => `git worktree failed: ${detail}`,
  BackendUnavailable: (detail) => `This bot cannot run workers: ${detail}`,
  MemoryWriteFailed: (detail) => `Writing memory failed (${detail}); try again later with a shorter delta.`,
  RoomQueueFull: () => 'The room is busy right now; try again shortly.',
  GlobalTurnQueueFull: () => 'Too many turns are waiting right now; try again shortly.',
  TurnNotFound: () => 'That turn does not exist.',
  InvalidCardTransition: () => 'That card can no longer change.',
}

/** Map one thrown value to the failure the model reads. */
export function toolFailureOf(error: unknown): ToolFailure {
  if (error instanceof ToolFailure) return error
  if (error instanceof BotRoomsError) {
    const detail = error.message.startsWith(`${error.code}:`) ? error.message.slice(error.code.length + 1).trim() : ''
    const render = MESSAGES[error.code]
    if (render !== undefined) return new ToolFailure(error.code, render(detail))
    return new ToolFailure(error.code, detail.length === 0 ? error.code : `${error.code}: ${detail}`)
  }
  const text = error instanceof Error ? error.message : String(error)
  return new ToolFailure('InternalError', `unexpected failure: ${text}`)
}
