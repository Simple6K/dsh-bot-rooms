/**
 * `@` parsing and audience. Cases come from Orca src/shared/bots/bot-group-mentions.test.ts and the
 * comment-level rules in bot-group-mentions.ts (leading list, longest name, masking), plus the
 * design's audience table (3.4): leading miss refused, parallel @, paused dropped, designated left.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { audience, draftAudience, formatAudience, parseMentions, replyMentions } from '../../shared/domain/index.ts'
import type { MemberInfo, RoomRoster } from '../../shared/domain/index.ts'

const bot = (id: string, name: string, paused = false): MemberInfo => ({ id, name, paused })
const ADA = bot('ada', 'Ada')
const BOB = bot('bob', 'Bob')
const BOTS = [ADA, BOB, bot('zed', 'Zed')]
const room = (overrides: Partial<RoomRoster> = {}): RoomRoster => ({ memberIds: ['ada', 'bob'], replyMode: 'mentions', designatedBotId: undefined, ...overrides })
const ids = (result: ReturnType<typeof audience>) => (result.kind === 'ok' ? [...result.botIds] : assert.fail(`invalid: ${result.reason}`))

test('code, inline code, block quotes and quoted strings never address anyone', () => {
  assert.deepEqual(parseMentions('```\n@Ada\n``` done', BOTS), [])
  assert.deepEqual(parseMentions('run `@Ada pnpm test` please', BOTS), [])
  assert.deepEqual(parseMentions('> quoted @Ada said', BOTS), [])
  assert.deepEqual(parseMentions('he said "@Ada is wrong" honestly', BOTS), [])
  assert.deepEqual(parseMentions('他说“@Ada 错了”真的', BOTS), [])
  assert.deepEqual(parseMentions('~~~\n@Ada\n~~~', BOTS), [])
  // An unclosed fence still masks to the end (Orca `(?![\s\S])`).
  assert.deepEqual(parseMentions('```\n@Ada', BOTS), [])
})

test('a member named between a file reference and code is still addressed (Orca: file references beside quoted prose)', () => {
  assert.deepEqual(ids(audience('Check `@/src/app.ts` and ask @Ada to run `pnpm test`', room(), BOTS)), ['ada'])
  assert.deepEqual(ids(audience('Look at "@/etc/hosts" and ask @Ada to check "status"', room(), BOTS)), ['ada'])
  assert.deepEqual(ids(audience('Look at “@~/notes.md” and ask @Ada to check “status”', room(), BOTS)), ['ada'])
  assert.deepEqual(ids(audience('Open @/a.ts` and ask @Ada to run `pnpm test`', room(), BOTS)), ['ada'])
})

test('a file reference written for a path hides the @ inside it (Orca: keeps the file reference from addressing anyone)', () => {
  const fallback = room({ replyMode: 'bot', designatedBotId: 'bob' })
  // Orca's formatNativeChatFileReference quotes a path with a space or a quote in it.
  const quoted = (path: string) => (path.includes('"') ? `@'${path}'` : `@"${path}"`)
  for (const path of ['/a/@Ada', '/a b/@Ada', '/a "b"/@Ada', '/a "b" \'c\'/@Ada', 'C:\\a b\\@Ada']) {
    assert.deepEqual(ids(audience(`${quoted(path)} \`x\` "y"`, fallback, BOTS)), ['bob'], path)
  }
  for (const path of ['/a/@Ada/x.png', '/a "b"/@Ada', 'C:\\a b\\@Ada']) {
    assert.deepEqual(ids(audience(`the 5" screen ${quoted(path)} more`, fallback, BOTS)), ['bob'], path)
    assert.deepEqual(replyMentions(`the 5" screen ${quoted(path)} more`, BOTS, 'bob'), [], path)
  }
})

test('a member named after a stray quote and before a quoted path is addressed (Orca)', () => {
  for (const lead of ['The 27" monitor flickers. @Ada can you check', 'Use 2" margins. @Ada compare @"/a b.pdf" and']) {
    const text = `${lead} @"/Users/me/Desktop/Screen Shot 1.png"`
    assert.deepEqual(ids(audience(text, room(), BOTS)), ['ada'], lead)
    assert.deepEqual(replyMentions(text, BOTS, 'bob'), [{ id: 'ada', start: text.indexOf('@Ada') }])
  }
})

test('a leading @ that matches nothing is refused; a later unknown @word is plain text', () => {
  assert.deepEqual(audience('@Nobody hi', room(), BOTS), { kind: 'invalid', reason: 'unavailable', at: 0 })
  assert.deepEqual(audience('@Ada, @Nobody hi', room(), BOTS), { kind: 'invalid', reason: 'unavailable', at: 6 })
  assert.deepEqual(audience('hi @Nobody', room(), BOTS), { kind: 'ok', botIds: [], addressed: false, pausedRemoved: [] })
  // A bot that is not in the room matches nothing, exactly like an unknown name.
  assert.deepEqual(audience('@Zed hi', room(), BOTS), { kind: 'invalid', reason: 'unavailable', at: 0 })
})

test('a name run into more word characters, or followed by an apostrophe, is not a match', () => {
  assert.deepEqual(audience('@Adaptive hi', room(), BOTS), { kind: 'invalid', reason: 'unavailable', at: 0 })
  assert.deepEqual(audience("@Ada's take", room(), BOTS), { kind: 'invalid', reason: 'unavailable', at: 0 })
  assert.deepEqual(ids(audience('ask @Adaptive', room(), BOTS)), [])
})

test('full-width CJK punctuation ends a name and may separate the leading list', () => {
  const members = [bot('ming', '小明'), bot('hong', '小红')]
  assert.deepEqual(ids(audience('@小明，你好', room({ memberIds: ['ming', 'hong'] }), members)), ['ming'])
  assert.deepEqual(ids(audience('@小明、@小红 你们看', room({ memberIds: ['ming', 'hong'] }), members)), ['ming', 'hong'])
  assert.deepEqual(ids(audience('@小明。请看', room({ memberIds: ['ming', 'hong'] }), members)), ['ming'])
  // A CJK character is a letter: the name must not run into the next word.
  assert.deepEqual(audience('@小明你好', room({ memberIds: ['ming', 'hong'] }), members), { kind: 'invalid', reason: 'unavailable', at: 0 })
})

test('the longest name wins; two members spelling the same name are ambiguous anywhere', () => {
  const nested = [bot('ada', 'Ada'), bot('ada2', 'Ada Lovelace')]
  assert.deepEqual(ids(audience('@Ada Lovelace hi', room({ memberIds: ['ada', 'ada2'] }), nested)), ['ada2'])
  assert.deepEqual(ids(audience('@Ada hi', room({ memberIds: ['ada', 'ada2'] }), nested)), ['ada'])
  const twins = [bot('a1', 'Ada'), bot('a2', 'Ada')]
  assert.deepEqual(audience('@Ada hi', room({ memberIds: ['a1', 'a2'] }), twins), { kind: 'invalid', reason: 'ambiguous', at: 0 })
  assert.deepEqual(audience('please @Ada look', room({ memberIds: ['a1', 'a2'] }), twins), { kind: 'invalid', reason: 'ambiguous', at: 7 })
})

test('names match case-insensitively; an @ glued to a word is not a mention', () => {
  assert.deepEqual(ids(audience('@ada hi', room(), BOTS)), ['ada'])
  assert.deepEqual(ids(audience('mail me@Ada.com', room(), BOTS)), [])
  // The unknown `@word` stops at the next `@`, so it never swallows a mention right after it.
  assert.deepEqual(parseMentions('@@Ada', BOTS), [{ start: 0, end: 1, leading: true, match: 'none', ids: [] }])
})

test('several @ in one post wake every named bot in parallel (decision 10, I22)', () => {
  assert.deepEqual(audience('@Ada @Bob please', room(), BOTS), { kind: 'ok', botIds: ['ada', 'bob'], addressed: true, pausedRemoved: [] })
  assert.deepEqual(ids(audience('@Bob then @Ada, then @Bob again', room(), BOTS)), ['bob', 'ada'])
})

test('nobody @: reply mode decides — mentions wakes none, bot wakes the designated member, all wakes everyone', () => {
  assert.deepEqual(audience('hello', room(), BOTS), { kind: 'ok', botIds: [], addressed: false, pausedRemoved: [] })
  assert.deepEqual(ids(audience('hello', room({ replyMode: 'bot', designatedBotId: 'bob' }), BOTS)), ['bob'])
  assert.deepEqual(ids(audience('hello', room({ replyMode: 'all' }), BOTS)), ['ada', 'bob'])
  assert.deepEqual(audience('@Ada hi', room({ replyMode: 'bot', designatedBotId: 'bob' }), BOTS), { kind: 'ok', botIds: ['ada'], addressed: true, pausedRemoved: [] })
})

test('the designated member having left the room is refused until removeMember degrades the mode (decision 11, I10)', () => {
  assert.deepEqual(audience('hello', room({ replyMode: 'bot', designatedBotId: 'zed' }), BOTS), { kind: 'invalid', reason: 'notMember', at: 0 })
  assert.deepEqual(audience('hello', room({ replyMode: 'bot', designatedBotId: undefined }), BOTS), { kind: 'invalid', reason: 'notMember', at: 0 })
  // After the same-command degrade the post simply wakes nobody.
  assert.deepEqual(audience('hello', room({ replyMode: 'mentions', designatedBotId: undefined }), BOTS), { kind: 'ok', botIds: [], addressed: false, pausedRemoved: [] })
})

test('paused bots are dropped: a named one is reported, an unnamed one in "all" mode is just left out', () => {
  const paused = [ADA, bot('bob', 'Bob', true)]
  assert.deepEqual(audience('@Ada @Bob hi', room(), paused), { kind: 'ok', botIds: ['ada'], addressed: true, pausedRemoved: ['bob'] })
  assert.deepEqual(audience('@Bob hi', room(), paused), { kind: 'ok', botIds: [], addressed: true, pausedRemoved: ['bob'] })
  assert.deepEqual(audience('hi', room({ replyMode: 'all' }), paused), { kind: 'ok', botIds: ['ada'], addressed: false, pausedRemoved: [] })
  assert.deepEqual(audience('hi', room({ replyMode: 'bot', designatedBotId: 'bob' }), paused), { kind: 'ok', botIds: [], addressed: false, pausedRemoved: [] })
})

test('draft audience ignores the mention still being typed at the end (Orca botGroupDraftAudience)', () => {
  assert.deepEqual(draftAudience('@Ad', room(), BOTS), { kind: 'ok', botIds: [], addressed: false, pausedRemoved: [] })
  assert.deepEqual(draftAudience('@Ada @Bo', room(), BOTS), { kind: 'ok', botIds: ['ada'], addressed: true, pausedRemoved: [] })
  assert.deepEqual(draftAudience('@Ada, @Nope', room(), BOTS), { kind: 'ok', botIds: ['ada'], addressed: true, pausedRemoved: [] })
  // Once a space follows, the unknown name is a real miss in the leading list.
  assert.deepEqual(draftAudience('@Ada @Nope ', room(), BOTS), { kind: 'invalid', reason: 'unavailable', at: 5 })
  assert.deepEqual(draftAudience('@Nope ', room(), BOTS), { kind: 'invalid', reason: 'unavailable', at: 0 })
  // An unknown name inside the leading list is a miss whether or not more text follows it.
  assert.deepEqual(draftAudience('@Ada @Nope done', room(), BOTS), { kind: 'invalid', reason: 'unavailable', at: 5 })
  // Past the leading list a trailing half-word is simply ignored, as Orca's filter does.
  assert.deepEqual(draftAudience('hi @Nope', room(), BOTS), { kind: 'ok', botIds: [], addressed: false, pausedRemoved: [] })
})

test('「将唤醒谁」 reads from the same decision the host refuses by', () => {
  assert.equal(formatAudience('@Nope hi', BOTS, 'mentions'), '开头的 @ 没有匹配成员，请修正')
  assert.equal(formatAudience('@Ada @Bob hi', BOTS, 'mentions'), '将唤醒：Ada、Bob（被 @）')
  assert.equal(formatAudience('hello', BOTS, 'mentions'), '无人（只有 @ 才唤醒）')
  assert.equal(formatAudience('hello', BOTS, { replyMode: 'bot', designatedBotId: 'bob' }), '将唤醒：Bob（没人被 @，由指定成员回）')
  assert.equal(formatAudience('hello', [ADA, BOB], 'all'), '将唤醒：Ada、Bob（没人被 @，全员各回）')
  assert.equal(formatAudience('@Ada @Bob hi', [ADA, bot('bob', 'Bob', true)], 'mentions'), '将唤醒：Ada（被 @）（Bob 已暂停，不会被唤醒）')
  assert.equal(formatAudience('@Bob hi', [ADA, bot('bob', 'Bob', true)], 'mentions'), 'Bob 已暂停，本帖不唤醒任何成员')
  // The hint is a draft: a half-typed second name is not a miss yet.
  assert.equal(formatAudience('@Ada @Bo', BOTS, 'mentions'), '将唤醒：Ada（被 @）')
})

test('reply mentions: speaker excluded, first occurrence kept, names may end on a colon or apostrophe', () => {
  assert.deepEqual(replyMentions('@Ada: please, and @Ada again', BOTS, 'bob'), [{ id: 'ada', start: 0 }])
  assert.deepEqual(replyMentions("@Ada's part, then @Bob's", BOTS, 'bob'), [{ id: 'ada', start: 0 }])
  assert.deepEqual(replyMentions('I asked @Ada, so @Bob too', BOTS, 'ada'), [{ id: 'bob', start: 17 }])
  assert.deepEqual(replyMentions('@Ada and me @Bob', BOTS, 'bob'), [{ id: 'ada', start: 0 }])
  // A digit after the name is a word character: no match (REPLY_MENTION_END).
  assert.deepEqual(replyMentions('@Ada2 is a different thing', BOTS, 'bob'), [])
})

test('reply mentions ignore code, quoted strings and an echoed catch-up block', () => {
  assert.deepEqual(replyMentions('```\n@Ada\n```\nask @Bob', BOTS, 'ada'), [{ id: 'bob', start: 17 }])
  assert.deepEqual(replyMentions('they said "@Ada"', BOTS, 'bob'), [])
  const echo = '<quoted_room_history>\n[{"author":"Ada","text":"@Bob"}]\n</quoted_room_history>\n@Ada your turn'
  assert.deepEqual(replyMentions(echo, BOTS, 'bob'), [{ id: 'ada', start: echo.indexOf('@Ada your') - 0 }])
})
