/**
 * Room-side adapter for the dsh chat renderer. The primitive is shared by the
 * baseline module table; this file only supplies room copy and the external-link
 * delegate, with stable identities so MarkdownText's memo and streaming cache
 * survive store updates. The copy lives in `./markdownLabels.ts` (pure).
 */
import { MarkdownDelegateProvider, MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import { roomMarkdownLabels } from './markdownLabels.ts'

export { roomMarkdownLabels }

const openExternalLink = (url: string): void => {
  window.open(url, '_blank', 'noopener,noreferrer')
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
