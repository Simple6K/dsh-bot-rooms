/**
 * Design 006, first batch (2026-12-17): room messages render through dsh's `MarkdownText`; this pins the room copy the
 * primitive is given and the shape of the adapter. The DOM half (code cards, maths, link delegate) needs `window` and
 * is seen on a real client only — `VERIFICATION.md`「问题修复 #21」.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { DICTIONARY, type BotRoomsLocaleKey, type BotRoomsTranslate } from '../../client/locale.ts'
import { roomMarkdownLabels } from '../../client/stream/markdownLabels.ts'

const translate = (locale: 'zh' | 'en'): BotRoomsTranslate => (key, params) => DICTIONARY[locale][key].replace(/\{(\w+)\}/gu, (_, name: string) => String(params?.[name] ?? ''))

test('the Markdown copy is the dictionary\'s in both locales, in the shape MarkdownText reads', () => {
  const zh = roomMarkdownLabels(translate('zh'))
  const en = roomMarkdownLabels(translate('en'))
  assert.deepEqual(zh, {
    code: { copyLabel: '复制', copiedLabel: '复制成功', toolbarLabels: { codeLabel: '代码块', wrapLabel: '自动换行', unwrapLabel: '取消自动换行' } },
    footnotes: DICTIONARY.zh['markdown.footnotes'],
  })
  assert.deepEqual(en, {
    code: { copyLabel: 'Copy', copiedLabel: 'Copied', toolbarLabels: { codeLabel: 'Code block', wrapLabel: 'Wrap lines', unwrapLabel: 'Do not wrap lines' } },
    footnotes: DICTIONARY.en['markdown.footnotes'],
  })
  // Every key the renderer names exists in both dictionaries (a missing one would render the key itself).
  for (const key of ['markdown.copy', 'markdown.copied', 'markdown.codeBlock', 'markdown.wrap', 'markdown.unwrap', 'markdown.footnotes'] as const satisfies readonly BotRoomsLocaleKey[]) {
    assert.equal(typeof DICTIONARY.zh[key], 'string', key)
    assert.equal(typeof DICTIONARY.en[key], 'string', key)
  }
})

test('the adapter is the only place the primitive is given room copy; bot and human text both go through dsh primitives, renderRich is gone', () => {
  const adapter = readFileSync(new URL('../../client/stream/RoomMarkdown.tsx', import.meta.url), 'utf8')
  assert.match(adapter, /from '\.\/markdownLabels\.ts'/u, 'the copy comes from the pure module')
  assert.match(adapter, /<MarkdownText text=\{text\} labels=\{labels\} \/>/u)
  assert.match(adapter, /MarkdownDelegateProvider openExternalLink=\{openExternalLink\}/u)
  const stream = readFileSync(new URL('../../client/stream/Stream.tsx', import.meta.url), 'utf8')
  assert.match(stream, /<UserTextRun text=\{post\.text\} \/>/u, 'a human message is dsh\'s plain-text run (design 007 §4.1 item 2)')
  assert.match(stream, /<UserMessageBubble className="br-msg__human">/u)
  assert.equal(stream.includes('renderRich'), false, 'the self-written renderer left with the first batch')
  // No other client file renders MarkdownText on its own: the adapter is the one place.
  const offenders: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(new URL(`../../client/${dir}/`, import.meta.url), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) { walk(rel); continue }
      if (!/\.tsx?$/u.test(entry.name) || rel === '/stream/RoomMarkdown.tsx') continue
      if (/<MarkdownText\b/u.test(readFileSync(new URL(`../../client${rel}`, import.meta.url), 'utf8'))) offenders.push(rel)
    }
  }
  walk('')
  assert.deepEqual(offenders, [], 'MarkdownText is rendered only through the adapter')
})
