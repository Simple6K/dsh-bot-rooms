/**
 * Room-side adapter for the dsh chat renderer. The primitive is shared by the
 * baseline module table; this file only supplies room copy and the external-link
 * delegate, with stable identities so MarkdownText's memo and streaming cache
 * survive store updates.
 */
import { MarkdownDelegateProvider, MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import type { BotRoomsTranslate } from '../locale.ts'

const openExternalLink = (url: string): void => {
  window.open(url, '_blank', 'noopener,noreferrer')
}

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

export function RoomMarkdownProvider({ children }: { readonly children: ReactNode }): ReactNode {
  return <MarkdownDelegateProvider openExternalLink={openExternalLink}>{children}</MarkdownDelegateProvider>
}

export function RoomMarkdown({ text, labels }: { readonly text: string; readonly labels: MarkdownLabels }): ReactNode {
  return (
    <div className="br-msg__md">
      <MarkdownText text={text} labels={labels} />
    </div>
  )
}
