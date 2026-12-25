/**
 * The room's copy for dsh's `MarkdownText` (design 006, first batch), pure so the mapping is testable without a
 * DOM — `RoomMarkdown.tsx` needs `window` for the link delegate and Node loads no `.tsx` here.
 */
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type { BotRoomsTranslate } from '../locale.ts'

export function roomMarkdownLabels(t: BotRoomsTranslate): MarkdownLabels {
  return {
    code: {
      copyLabel: t('markdown.copy'),
      copiedLabel: t('markdown.copied'),
      toolbarLabels: {
        codeLabel: t('markdown.codeBlock'),
        wrapLabel: t('markdown.wrap'),
        unwrapLabel: t('markdown.unwrap'),
      },
    },
    footnotes: t('markdown.footnotes'),
  }
}
