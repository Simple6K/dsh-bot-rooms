/**
 * Shared by the design 009 S3 receipt tests (`handoff-receipt.test.ts`, `handoff-receipt-edges.test.ts`): the
 * real composition root with two or three bots, a hand-off chain whose target ends as the test says, and readers
 * for the receipt turns and the end posts (the system posts that report how a turn ended, with their notice).
 */
import type { HandoffFailedTrigger, Post, SystemNotice, Turn } from '../../shared/domain/index.ts'
import { TurnFailed } from '../../host/ports.ts'
import { commandId, waitFor, type AppHarness, type ReplyScript } from '../helpers/app-harness.ts'

export interface Room {
  readonly alice: string
  readonly bob: string
  readonly roomId: string
}

export const BOOM = (): never => { throw new TurnFailed('boom-target') }

export async function roomWith(h: AppHarness, ...names: string[]): Promise<{ readonly bots: readonly string[]; readonly roomId: string }> {
  const { facade } = h.app()
  const bots: string[] = []
  for (const name of names) bots.push((await facade.bots.create({ name })).id)
  const roomId = (await facade.rooms.create({ name: 'receipt', memberIds: bots, replyMode: 'mentions' })).id
  return { bots, roomId }
}

/**
 * Alice asks, Bob is woken and ends as `bobEnds` says (a failure by default); Alice's own receipt replies 'ok'.
 * `settled` false returns while Bob is still running (a script that hangs). No tool is opened: an open tool voids
 * the idle deadline (N1b), which (b) needs.
 */
export async function chain(h: AppHarness, bobEnds: ReplyScript = BOOM, settled = true): Promise<Room> {
  const { facade } = h.app()
  const { bots, roomId } = await roomWith(h, 'Alice', 'Bob')
  const [alice, bob] = bots as [string, string]
  h.backend.script = ((botId, input) => {
    if (botId === alice) return input.trigger.kind === 'post' ? '@Bob please' : 'ok'
    return bobEnds(botId, input)
  }) as ReplyScript
  await facade.rooms.post({ roomId, authorId: 'human', text: '@Alice please', commandId: commandId() })
  const c = { alice, bob, roomId }
  if (settled) await waitFor(() => handoffsOf(h, c), (turns) => turns.some((turn) => turn.state === 'failed' || turn.state === 'cancelled'), 'Bob woken and ended')
  else await waitFor(() => handoffsOf(h, c), (turns) => turns.some((turn) => turn.state === 'delivered'), 'Bob woken and running')
  return c
}

export const handoffsOf = (h: AppHarness, c: Pick<Room, 'bob' | 'roomId'>): Turn[] =>
  h.app().facade.turns.list(c.roomId).filter((turn) => turn.botId === c.bob && turn.trigger.kind === 'handoff')

export const handoffOf = (h: AppHarness, c: Pick<Room, 'bob' | 'roomId'>): Turn => handoffsOf(h, c)[0]!

export const receiptsOf = (h: AppHarness, c: Pick<Room, 'alice' | 'roomId'>): Turn[] =>
  h.app().facade.turns.list(c.roomId).filter((turn) => turn.botId === c.alice && turn.trigger.kind === 'handoff_failed')

export const triggerOf = (turn: Turn): HandoffFailedTrigger => turn.trigger as HandoffFailedTrigger

export const waitReceipts = (h: AppHarness, c: Pick<Room, 'alice' | 'roomId'>, count: number): Promise<Turn[]> =>
  waitFor(() => receiptsOf(h, c), (turns) => turns.length >= count, `${String(count)} receipt(s) reserved`).then((turns) => turns.slice(0, count))

/** The system posts that report how the given turn ended (「… 回合失败 / 已取消 / 已超时取消」), oldest first — the hand-off notice 「已交接给 X」 carries the same turnOpId and is left out. */
export async function endPostsOf(h: AppHarness, roomId: string, turnOpId: string): Promise<Post[]> {
  return (await h.app().facade.posts.page(roomId)).filter((post) => post.author.kind === 'system' && post.turnOpId === turnOpId && post.text.includes('回合'))
}

export const noticeOf = async (h: AppHarness, roomId: string, turnOpId: string): Promise<SystemNotice | undefined> =>
  (await waitFor(() => endPostsOf(h, roomId, turnOpId), (posts) => posts.length > 0, 'the failure post'))[0]!.notice

/** The receipt state an end post's notice carries; `undefined` for a notice without a receipt. */
export const receiptStateOf = (post: Post): string | undefined => {
  const notice = post.notice
  return notice?.kind === 'turn-failed' || notice?.kind === 'turn-cancelled' ? notice.receipt?.state : undefined
}

export const logsOf = (h: AppHarness, event: string): Array<Record<string, unknown>> => h.logs.filter((entry) => entry.event === event).map((entry) => entry.data)
