/**
 * What the 「引用」 button of a post quotes (product rule 2026-12-14 「引用 = 隐式 @」, widened 2026-12-18):
 * a bot's message or card → that bot; a turn notice (「X 回合失败」, carried by `turnOpId`) → the bot
 * of that turn, looked up in the snapshot's turn board and bot list; the human's own message → quoted
 * as data, no bot (`botId` absent); anything else → nothing to quote.
 */
import type { BotDto, PostDto, TurnBoardEntryDto } from '../../shared/protocol/dto.ts'
import { quoteExcerpt } from '../../shared/domain/index.ts'

export interface QuoteTarget {
  readonly postId: string
  /** Absent for the human's own message: the quote wakes nobody. */
  readonly botId?: string | undefined
  /** The quoted bot's name; '' for the human's own message. */
  readonly name: string
  readonly excerpt: string
}

export function quoteTargetOf(
  post: Pick<PostDto, 'id' | 'kind' | 'author' | 'text' | 'turnOpId'>,
  turns: ReadonlyMap<string, TurnBoardEntryDto>,
  bots: readonly Pick<BotDto, 'id' | 'name'>[],
): QuoteTarget | undefined {
  if ((post.kind === 'message' || post.kind === 'card') && post.author.kind === 'bot') {
    return { postId: post.id, botId: post.author.botId, name: post.author.name, excerpt: quoteExcerpt(post.text) }
  }
  if (post.kind === 'message' && post.author.kind === 'human') {
    return { postId: post.id, name: '', excerpt: quoteExcerpt(post.text) }
  }
  if (post.kind === 'system' && post.turnOpId !== undefined) {
    const botId = turns.get(post.turnOpId)?.botId
    const name = bots.find((bot) => bot.id === botId)?.name
    if (botId === undefined || name === undefined) return undefined
    return { postId: post.id, botId, name, excerpt: quoteExcerpt(post.text) }
  }
  return undefined
}
