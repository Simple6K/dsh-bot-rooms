/**
 * Catch-up context (Orca src/shared/bots/bot-group.ts:146-199, bot-group-mention-handoffs.ts:203-250;
 * design I4 / I11 / I22). Lines are what was said since the bot's last non-failed turn in the room,
 * with other bots' completed replies in place; serialized JSON must fit CATCH_UP_MAX code units.
 */
import { LIMITS } from '../protocol/limits.ts'
import type { Author, CatchUpInput, CatchUpLine } from './types.ts'

/** Budget of the serialized catch-up (I11; Orca BOT_GROUP_CONTEXT_MAX). */
export const CATCH_UP_MAX = LIMITS.catchUpMax
/** Posts read back for a catch-up snapshot (Orca reserveGroupTurns page size). */
export const CATCH_UP_WINDOW = LIMITS.catchUpWindow
/** A reply longer than this is cut from the tail before entering a snapshot (Orca sliceTailAtCodeUnitLimit 16_000). */
export const REPLY_TEXT_MAX = LIMITS.postTextMax

/**
 * Room lines since this bot's last non-failed turn here (all of them if it never spoke), each post
 * followed by the other bots' completed replies to it. Its own replies are left out: it wrote them.
 */
export function catchUpLines({ messages, completed, botId }: CatchUpInput): CatchUpLine[] {
  const seen = messages.findLastIndex((message) => message.turns.some((turn) => turn.botId === botId && !turn.error))
  return messages.slice(Math.max(seen, 0)).flatMap((message, index) => {
    const lines: CatchUpLine[] = []
    // The post it last answered is not news; what followed it is.
    if (seen === -1 || index > 0) {
      lines.push({
        author: message.author, text: message.text,
        ...(message.images?.length ? { images: message.images } : {}),
        ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
      })
    }
    for (const turn of message.turns) {
      const text = turn.error ? undefined : completed.get(turn.operationId)
      if (text !== undefined && turn.botId !== botId) {
        lines.push({ author: { kind: 'bot', botId: turn.botId, name: turn.botName }, text })
      }
    }
    return lines
  })
}

/** Drop oldest lines until the JSON serialization fits CATCH_UP_MAX; the last `kept` lines always stay (I11). */
export function fitCatchUp(lines: readonly CatchUpLine[], kept = 0): string {
  let start = 0
  while (start < lines.length - kept && JSON.stringify(lines.slice(start)).length > CATCH_UP_MAX) {
    start += 1
  }
  return JSON.stringify(lines.slice(start))
}

/** Cut from the tail on a surrogate boundary so a code point is never split (Orca sliceTailAtCodeUnitLimit). */
export function cutTailAtCodeUnits(text: string, max: number = REPLY_TEXT_MAX): string {
  if (text.length <= max) {
    return text
  }
  const head = text.slice(0, max)
  // A trailing high surrogate would pair with the cut-off low surrogate.
  return /[\uD800-\uDBFF]/u.test(head.at(-1) ?? '') ? head.slice(0, -1) : head
}

/** `source` from `before` units ahead of `at` to `after` units past it, marked where cut. */
function excerpt(source: string, at: number, before: number, after: number): string {
  const from = Math.max(0, at - before)
  const to = Math.min(source.length, at + after)
  return `${from > 0 ? '…' : ''}${source.slice(from, to)}${to < source.length ? '…' : ''}`
}

/**
 * A hand-off target's snapshot plus the speaker's reply that named it, so the target sees why it
 * was woken however long the reply or its history was (Orca withNamingReply). The naming line is
 * the kept line: older history goes first, the naming line alone is shrunk around the `@`.
 */
export function withNamingReply(context: string, speaker: Author & { kind: 'bot' }, reply: string, mentionAt: number): string {
  const lines: CatchUpLine[] = JSON.parse(context) as CatchUpLine[]
  const naming = { author: speaker, text: reply }
  const index = lines.findIndex(
    (line) => line.text === reply && JSON.stringify(line.author) === JSON.stringify(speaker)
  )
  if (index !== -1) {
    return fitCatchUp(lines, lines.length - index)
  }
  let text = reply
  let before = mentionAt
  let after = reply.length - mentionAt
  while (JSON.stringify([{ author: speaker, text }]).length > CATCH_UP_MAX) {
    before = Math.floor(before / 2)
    after = Math.floor(after / 2)
    text = excerpt(reply, mentionAt, before, after)
  }
  return fitCatchUp([...lines, { ...naming, text }], 1)
}
