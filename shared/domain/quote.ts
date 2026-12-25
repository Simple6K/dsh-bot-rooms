/**
 * Quote reply (product rule 2026-12-14: 「引用 = 隐式 @」): a human post may quote one bot's message.
 * Pure helpers shared by the host (the post that lands, the turn body) and the client (the quote a
 * draft carries). Who a quote wakes is `audience` in `mentions.ts`.
 */
import { LIMITS } from '../protocol/limits.ts'
import { cutTailAtCodeUnits } from './catchUp.ts'
import type { Post, ReplyRef } from './types.ts'

/**
 * A bot's own post — a plain message or one of its cards (approval, question, worker) — is speech a
 * person can point at (2026-12-18: cards joined, a terminated worker card is quoted like a reply).
 */
export function isQuotable(
  post: Pick<Post, 'kind' | 'author'>,
): post is Post & { readonly author: { readonly kind: 'bot'; readonly botId: string; readonly name: string } } {
  return (post.kind === 'message' || post.kind === 'card') && post.author.kind === 'bot'
}

/** The human's own earlier message (2026-12-18): quoted as data; the quote wakes nobody by itself. */
export function isOwnMessage(post: Pick<Post, 'kind' | 'author'>): boolean {
  return post.kind === 'message' && post.author.kind === 'human'
}

/**
 * A system notice about one turn (「X 回合失败」「X 的回合已取消」) is quotable too: the quote
 * addresses the bot whose turn it was (resolved by the caller from the turn record), so asking
 * 「为什么会失败」 reaches it. A system line without a turn is not (a multi-target 「已交接给 X、Y」;
 * the single-target one carries its target's turn and is quotable, `host/rooms` writes the id).
 */
export function isQuotableNotice(post: Pick<Post, 'kind' | 'turnOpId'>): post is Post & { readonly turnOpId: string } {
  return post.kind === 'system' && post.turnOpId !== undefined
}

/** The quoted reply as one line: whitespace collapsed, cut from the tail with an ellipsis. */
export function quoteExcerpt(text: string, max: number = LIMITS.quoteExcerptMax): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  if (line.length <= max) return line
  return `${cutTailAtCodeUnits(line, max - 1).trimEnd()}…`
}

/** What a post stores and the wire carries for its quote (a snapshot: the quoted post never changes, I14). */
export function replyRefOf(post: Post, noticeBot?: { readonly id: string; readonly name: string }): ReplyRef {
  if (isQuotable(post)) return { postId: post.id, botId: post.author.botId, name: post.author.name, excerpt: quoteExcerpt(post.text) }
  if (isOwnMessage(post)) return { postId: post.id, name: '', excerpt: quoteExcerpt(post.text) }
  if (noticeBot !== undefined && post.kind === 'system') return { postId: post.id, botId: noticeBot.id, name: noticeBot.name, excerpt: quoteExcerpt(post.text) }
  throw new TypeError(`post ${post.id} is not a quotable post`)
}

/** The quoted reply as the turn body repeats it: whole when short, else the head with a marker. */
export function quotedReplyText(text: string, max: number = LIMITS.quoteTextMax): string {
  const cut = cutTailAtCodeUnits(text, max)
  return cut === text ? text : `${cut}\n… (quoted reply cut here)`
}
