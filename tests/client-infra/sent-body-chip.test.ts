/**
 * #1 「查看发送内容」: a chip beside the catch-up chip under a bot reply; it reads the turn resource (the body the
 * record kept) on first click and shows it in a pre. Source pins — the chip needs `window`.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DICTIONARY, type BotRoomsLocaleKey } from '../../client/locale.ts'

test('#1: the chip sits with the catch-up chip under a bot reply, reads turn.body through readTurn, and has copy in both locales', () => {
  const stream = readFileSync(new URL('../../client/stream/Stream.tsx', import.meta.url), 'utf8')
  assert.match(stream, /<div className="br-turnchips">\s*<CatchUpChip [^>]*\/>\s*<SentBodyChip operationId=\{post\.turnOpId\} store=\{props\.store\} t=\{t\} \/>\s*<\/div>/u, 'both chips in one row, only for a bot reply with a turn')
  const chip = stream.slice(stream.indexOf('function SentBodyChip'), stream.indexOf('function CatchUpChip') > stream.indexOf('function SentBodyChip') ? stream.indexOf('function CatchUpChip') : undefined)
  assert.match(chip, /props\.store\.readTurn\(props\.operationId\)\s*\.then\(\(turn\) => \{ setText\(turn\?\.body \?\? ''\) \}\)/u, 'the body comes from the turn resource, read on first click')
  assert.match(chip, /data-bot-rooms-sent-body=\{props\.operationId\}/u)
  assert.match(chip, /text === '' \? props\.t\('stream\.sentBodyNone'\) : text/u, 'an older turn says so instead of showing nothing')
  assert.match(stream, /if \(text === undefined\) \{\s*void props\.store\.readTurn/u, 'fetched once, then kept')
  for (const key of ['stream.sentBody', 'stream.sentBodyNote', 'stream.sentBodyNone'] as const satisfies readonly BotRoomsLocaleKey[]) {
    assert.equal(typeof DICTIONARY.zh[key], 'string', key)
    assert.equal(typeof DICTIONARY.en[key], 'string', key)
  }
  assert.equal(DICTIONARY.zh['stream.sentBody'], '查看发送内容')
  assert.match(readFileSync(new URL('../../client/styles.css', import.meta.url), 'utf8'), /\.br-turnchips \{ display: flex; flex-wrap: wrap;/u)
})
