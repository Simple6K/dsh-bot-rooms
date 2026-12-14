/**
 * `@` parsing and audience (Orca src/shared/bots/bot-group-mentions.ts:21-240; design 3.4 audience
 * table, decisions 7 / 8 / 10 / 11). Code, block quotes, quoted strings and `@path` file references
 * are blanked to equal-length spaces so every offset still indexes the original text.
 */
import type { Audience, Mention, MemberInfo, ReplyMention, RoomRoster } from './types.ts'

const MENTION_START = /(^|[^\p{L}\p{N}_.@])@/gu
/**
 * A post addresses `@Name` only where the name ends cleanly (Orca MENTION_END), with the full-width
 * CJK punctuation added: `@小明，你好` must address 小明 for the Chinese UI, not read as no match.
 */
const MENTION_END = /^(?:$|[\s,:;!?)]|[\uFF0C\u3001\uFF1A\uFF1B\uFF01\uFF1F\uFF09\u3002\uFF0E]|\.(?:[\s]|$))/u
/** A reply addresses `@Name` wherever the name is not run into more word characters (Orca REPLY_MENTION_END). */
const REPLY_MENTION_END = /^(?![\p{L}\p{N}_])/u
const LEADING_GAP = /^[\s,:!?\uFF0C\u3001\uFF1A\uFF01\uFF1F]*$/u
const QUOTED_ROOM_HISTORY = /<quoted_room_history>[\s\S]*?(?:<\/quoted_room_history>|(?![\s\S]))/gu
// Fenced and inline code, block quotes and quoted strings are data, never an address.
const UNADDRESSED_PROSE =
  /```[\s\S]*?(?:```|(?![\s\S]))|~~~[\s\S]*?(?:~~~|(?![\s\S]))|`[^`\n]*`|^[ \t]*>.*$|\u201c[^\u201d]*\u201d|"[^"\n]*"/gmu
// A dropped file's `@"path"` is blanked first, so a stray quote before it never pairs with its quote.
const QUOTED_FILE_REFERENCES = /@"(?:\\"|[^"])*"|@'[^']*'/gu
// A rooted `@/path` shares one left-to-right pass with prose: whichever span opens first owns its close.
const UNADDRESSED_TEXT = new RegExp(`@(?:[\\\\/~]|[a-zA-Z]:[\\\\/])\\S*|${UNADDRESSED_PROSE.source}`, 'gmu')
const blank = (span: string) => ' '.repeat(span.length)

const unique = (mentions: readonly Mention[]): string[] => [...new Set(mentions.flatMap((mention) => mention.ids))]

function scan(text: string, members: readonly MemberInfo[], nameEnd: RegExp): Mention[] {
  const mentions: Mention[] = []
  const named = members.filter((member) => member.name.length > 0)
  let leadingEnd: number | null = 0
  for (const found of text.matchAll(MENTION_START)) {
    const start = found.index + (found[1] ?? '').length
    // Matches never overlap: an `@` inside a name already matched is part of that name.
    if (start < (mentions.at(-1)?.end ?? 0)) {
      continue
    }
    const rest = text.slice(start)
    const leading: boolean = leadingEnd !== null && LEADING_GAP.test(text.slice(leadingEnd, start))
    const hits = named.filter(
      (member) =>
        rest.slice(1, 1 + member.name.length).toLocaleLowerCase() === member.name.toLocaleLowerCase() &&
        nameEnd.test(rest.slice(1 + member.name.length))
    )
    const longest = Math.max(0, ...hits.map((member) => member.name.length))
    const best = hits.filter((member) => member.name.length === longest)
    const mention: Mention =
      best.length > 0
        ? { start, end: start + 1 + longest, leading, match: best.length > 1 ? 'ambiguous' : 'member', ids: best.map((member) => member.id) }
        : {
            start,
            // Up to the next `@`, so an unknown name never swallows a mention right after it.
            end: start + (/^@[^\s@]*/u.exec(rest)?.[0].length ?? 1),
            leading,
            match: 'none',
            ids: []
          }
    mentions.push(mention)
    leadingEnd = leading ? mention.end : null
  }
  return mentions
}

/** The room's members as mentions may name them: only bots still in the roster (Orca roomNamed). */
function roomMembers(room: RoomRoster, members: readonly MemberInfo[]): MemberInfo[] {
  const roster = new Set(room.memberIds)
  return members.filter((member) => roster.has(member.id))
}

/**
 * Blank what can never hold an address. Quoted file references go first so a stray quote before
 * one never pairs with its opening quote (Orca roomMentions order).
 */
function mask(text: string, extra?: RegExp): string {
  const unquoted = extra ? text.replace(extra, blank) : text
  return unquoted.replace(QUOTED_FILE_REFERENCES, blank).replace(UNADDRESSED_TEXT, blank)
}

/** Mentions of a post, already masked; `members` are the names that may be spelled. */
function parse(text: string, members: readonly MemberInfo[]): Mention[] {
  return scan(mask(text), members, MENTION_END)
}

/**
 * Every `@` in a post that could address one of `members`: the longest name it spells, or `none`
 * with the unmatched `@word`. Longest wins; equal longest (two members with one name) is `ambiguous`.
 */
export function parseMentions(text: string, members: readonly MemberInfo[]): Mention[] {
  return parse(text, members)
}

/**
 * `@` members named in a bot reply, excluding the speaker, first occurrence per id (Orca
 * botGroupReplyMentions). Quoted room history goes first so an echo of a catch-up never wakes anyone.
 * Code is masked by the same regex as posts: there is no Markdown parser at L1 (Orca uses remark).
 */
export function replyMentions(prose: string, members: readonly MemberInfo[], speakerBotId: string): ReplyMention[] {
  const masked = mask(prose, QUOTED_ROOM_HISTORY)
  const named = new Map<string, number>()
  for (const mention of scan(masked, members, REPLY_MENTION_END)) {
    const [id] = mention.ids
    if (mention.match === 'member' && id !== undefined && id !== speakerBotId && !named.has(id)) {
      named.set(id, mention.start)
    }
  }
  return [...named].map(([id, start]) => ({ id, start }))
}

/** Mentions of a post with code, quotes and file references blanked in place; only room members are nameable. */
function postMentions(text: string, room: RoomRoster, members: readonly MemberInfo[]): Mention[] {
  return parse(text, roomMembers(room, members))
}

/**
 * The bot a quote addresses (product rule: 「引用 = 隐式 @」, 2026-12-14). It wakes like an `@`
 * except in `bot` mode, where only the designated member or an explicit `@` wakes and the quote is
 * context for whoever answers. A bot no longer in the room cannot be addressed by a quote either.
 */
function quotedAddress(quotedBotId: string | undefined, room: RoomRoster): string | undefined {
  if (quotedBotId === undefined || room.replyMode === 'bot' || !room.memberIds.includes(quotedBotId)) return undefined
  return quotedBotId
}

/** The audience table (design 3.4) over already-scanned mentions and the bot the post quotes. */
function resolve(mentions: readonly Mention[], room: RoomRoster, members: readonly MemberInfo[], quotedBotId?: string | undefined): Audience {
  const ambiguous = mentions.find((mention) => mention.match === 'ambiguous')
  if (ambiguous) {
    return { kind: 'invalid', reason: 'ambiguous', at: ambiguous.start }
  }
  const unavailable = mentions.find((mention) => mention.leading && mention.match === 'none')
  if (unavailable) {
    return { kind: 'invalid', reason: 'unavailable', at: unavailable.start }
  }
  const mentioned = unique(mentions)
  const quoted = quotedAddress(quotedBotId, room)
  const addressed = quoted === undefined || mentioned.includes(quoted) ? mentioned : [...mentioned, quoted]
  const designated = room.designatedBotId
  if (!addressed.length && room.replyMode === 'bot' && (designated === undefined || !room.memberIds.includes(designated))) {
    // removeMember already degraded the mode (I10); reaching here means the data is inconsistent.
    return { kind: 'invalid', reason: 'notMember', at: 0 }
  }
  const targets =
    addressed.length > 0
      ? addressed
      : room.replyMode === 'all'
        ? [...room.memberIds]
        : room.replyMode === 'bot' && designated !== undefined
          ? [designated]
          : []
  // Paused bots never enter an audience (2.4); only an explicitly addressed one is reported as removed.
  const paused = new Set(members.filter((member) => member.paused).map((member) => member.id))
  const botIds = targets.filter((id) => !paused.has(id))
  const pausedRemoved = addressed.length > 0 ? addressed.filter((id) => paused.has(id)) : []
  const byQuote = quoted !== undefined && !mentioned.includes(quoted)
  return {
    kind: 'ok', botIds, addressed: addressed.length > 0, pausedRemoved,
    ...(byQuote ? { quoted: mentioned.length > 0 ? 'added' as const : 'only' as const } : {}),
  }
}

/**
 * Who a post wakes (design 3.4 audience table). The same function feeds the host guard and the
 * client hint, so a preview can never disagree with the host's decision. Host maps `invalid`:
 * `unavailable` → MentionInvalid, `ambiguous` → MentionAmbiguous, `notMember` → NotMember.
 * `quotedBotId` is the author of the bot reply the post quotes, if any.
 */
export function audience(text: string, room: RoomRoster, members: readonly MemberInfo[], quotedBotId?: string | undefined): Audience {
  return resolve(postMentions(text, room, members), room, members, quotedBotId)
}

/**
 * Who a draft reaches: a `none` mention still being typed at the very end reaches no one yet
 * (Orca botGroupDraftAudience), so the hint does not flash "no match" on every keystroke.
 */
export function draftAudience(draft: string, room: RoomRoster, members: readonly MemberInfo[], quotedBotId?: string | undefined): Audience {
  const mentions = postMentions(draft, room, members).filter((mention) => !(mention.match === 'none' && mention.end === draft.length))
  return resolve(mentions, room, members, quotedBotId)
}

export type AudienceMode = RoomRoster['replyMode'] | Pick<RoomRoster, 'replyMode' | 'designatedBotId'>

/**
 * 「将唤醒谁」 under the composer (prototype audienceOf): Chinese, no i18n hook in v1. The words
 * come from the same `draftAudience` the host's refusal comes from, so they cannot disagree.
 */
export function formatAudience(draft: string, members: readonly MemberInfo[], mode: AudienceMode, quotedBotId?: string | undefined): string {
  const room: RoomRoster = {
    memberIds: members.map((member) => member.id),
    replyMode: typeof mode === 'string' ? mode : mode.replyMode,
    designatedBotId: typeof mode === 'string' ? undefined : mode.designatedBotId
  }
  const result = draftAudience(draft, room, members, quotedBotId)
  if (result.kind === 'invalid') {
    return result.reason === 'ambiguous'
      ? '这个 @ 对应多个同名成员，请改用完整名字'
      : result.reason === 'notMember'
        ? '指定成员已不在房间，请在房间头重新选择回复模式'
        : '开头的 @ 没有匹配成员，请修正'
  }
  const names = (ids: readonly string[]) => ids.map((id) => members.find((member) => member.id === id)?.name ?? id)
  if (result.addressed) {
    const paused = result.pausedRemoved.length > 0 ? `（${names(result.pausedRemoved).join('、')} 已暂停，不会被唤醒）` : ''
    if (result.botIds.length === 0) {
      return `${names(result.pausedRemoved).join('、')} 已暂停，本帖不唤醒任何成员`
    }
    // Short on purpose: the hint shares one line with the composer note in the narrow three-column layout.
    const why = result.quoted === 'only' ? '引用' : result.quoted === 'added' ? '被 @ 或引用' : '被 @'
    return `将唤醒：${names(result.botIds).join('、')}（${why}）${paused}`
  }
  if (room.replyMode === 'all') {
    return result.botIds.length > 0 ? `将唤醒：${names(result.botIds).join('、')}（没人被 @，全员各回）` : '全员已暂停，本帖不唤醒任何成员'
  }
  if (room.replyMode === 'bot') {
    return result.botIds.length > 0 ? `将唤醒：${names(result.botIds).join('、')}（没人被 @，由指定成员回）` : '指定成员已暂停，本帖不唤醒任何成员'
  }
  return '无人（只有 @ 才唤醒）'
}
