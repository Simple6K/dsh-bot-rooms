/**
 * Quote reply (product rule 2026-12-14: 「引用 = 隐式 @」): a human post may quote one bot's message.
 * Pure helpers shared by the host (the post that lands, the turn body) and the client (the quote a
 * draft carries). Who a quote wakes is `audience` in `mentions.ts`.
 */
import { LIMITS } from '../protocol/limits.ts'
import { cutTailAtCodeUnits } from './catchUp.ts'
import type { Post, ReplyRef } from './types.ts'

/** Only a bot's plain message is speech a person can point at; cards and system lines are not quoted. */
export function isQuotable(
  post: Pick<Post, 'kind' | 'author'>,
): post is Post & { readonly author: { readonly kind: 'bot'; readonly botId: string; readonly name: string } } {
  return post.kind === 'message' && post.author.kind === 'bot'
}

/** The quoted reply as one line: whitespace collapsed, cut from the tail with an ellipsis. */
export function quoteExcerpt(text: string, max: number = LIMITS.quoteExcerptMax): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  if (line.length <= max) return line
  return `${cutTailAtCodeUnits(line, max - 1).trimEnd()}…`
}

/** What a post stores and the wire carries for its quote (a snapshot: the quoted post never changes, I14). */
export function replyRefOf(post: Post): ReplyRef {
  if (!isQuotable(post)) throw new TypeError(`post ${post.id} is not a bot message`)
  return { postId: post.id, botId: post.author.botId, name: post.author.name, excerpt: quoteExcerpt(post.text) }
}

/** The quoted reply as the turn body repeats it: whole when short, else the head with a marker. */
export function quotedReplyText(text: string, max: number = LIMITS.quoteTextMax): string {
  const cut = cutTailAtCodeUnits(text, max)
  return cut === text ? text : `${cut}\n… (quoted reply cut here)`
}
