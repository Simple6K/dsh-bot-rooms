/**
 * Composer (design 3.3 "输入框「将唤醒谁」", decisions 7 / 8 / 10): the hint under the box is the
 * same `domain.formatAudience` the host's refusal comes from, so the preview cannot disagree with
 * the post. `@` completion offers member names; a refusal (`MentionInvalid` …) is a toast.
 * 「引用」: the stream's quote button fills the bar above the box (one per room); the post then
 * carries `replyToPostId`, and the quoted bot counts as addressed in the hint.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { draftAudience, formatAudience } from '../../shared/domain/index.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { BotRoomsTranslate } from '../locale.ts'
import { useClientState, useClientStore } from '../store/react.tsx'
import { runCommand } from './CreateForms.tsx'
import { useToast } from './toast.tsx'

/** The `@word` being typed at the caret, or undefined (Orca draft rule: only an unfinished trailing name completes). */
export function completionAt(draft: string, caret: number): { readonly start: number; readonly word: string } | undefined {
  const before = draft.slice(0, caret)
  const match = /(^|[^\p{L}\p{N}_.@])@([\p{L}\p{N}_-]*)$/u.exec(before)
  if (match === null) return undefined
  return { start: before.length - match[2]!.length, word: match[2]! }
}

export function Composer(props: { readonly roomId: string; readonly t: BotRoomsTranslate }): ReactNode {
  const roomId = props.roomId
  const [draft, setDraft] = useState('')
  const [caret, setCaret] = useState(0)
  const box = useRef<HTMLTextAreaElement>(null)
  const room = useClientState((state) => state.room)
  const bots = useClientState((state) => state.bots)
  const connection = useClientState((state) => state.connection)
  const quote = useClientState((state) => state.quotes.get(roomId))
  const store = useClientStore()
  const { notify } = useToast()
  // Picking 「引用」 starts a reply: the caret belongs in the box.
  useEffect(() => { if (quote !== undefined) box.current?.focus() }, [quote])
  const members = useMemo(() => (room?.id === roomId ? room.memberIds : []).flatMap((botId) => {
    const bot = bots.find((entry) => entry.id === botId)
    return bot === undefined ? [] : [{ id: bot.id, name: bot.name, paused: bot.paused }]
  }), [room, roomId, bots])
  const roster = useMemo(() => ({ memberIds: members.map((member) => member.id), replyMode: room?.replyMode ?? 'mentions', designatedBotId: room?.designatedBotId }), [members, room])
  const quotedBotId = quote?.botId
  const hint = useMemo(() => formatAudience(draft, members, roster, quotedBotId), [draft, members, roster, quotedBotId])
  const completion = useMemo(() => {
    const at = completionAt(draft, caret)
    if (at === undefined) return undefined
    const lower = at.word.toLocaleLowerCase()
    const options = members.filter((member) => member.name.toLocaleLowerCase().startsWith(lower)).map((member) => member.name)
    return options.length === 0 ? undefined : { ...at, options }
  }, [draft, caret, members])
  const audience = useMemo(() => draftAudience(draft, roster, members, quotedBotId), [draft, roster, members, quotedBotId])

  const apply = (name: string): void => {
    if (completion === undefined) return
    const next = `${draft.slice(0, completion.start)}${name} ${draft.slice(caret)}`
    setDraft(next)
    setCaret(completion.start + name.length + 1)
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const text = draft.trim()
    if (text === '') return
    if (text.length > LIMITS.postTextMax) {
      notify(props.t('toast.tooLong'), 'error')
      return
    }
    await runCommand(store, notify, { type: 'room.post', roomId, text, ...(quote === undefined ? {} : { replyToPostId: quote.postId }) }, props.t)
    setDraft('')
    setCaret(0)
    store.clearQuote(roomId)
  }

  return (
    <form className="br-composer" onSubmit={(event) => { void submit(event) }} data-bot-rooms-composer={roomId}>
      {quote !== undefined ? (
        <div className="br-quotebar" data-bot-rooms-quote-draft={quote.postId}>
          <span className="br-quotebar__text" title={quote.name === '' ? props.t('stream.quoteOwn') : props.t('stream.quoteOf', { name: quote.name })}>
            <span aria-hidden="true">❝</span> <b>{quote.name === '' ? props.t('stream.you') : quote.name}</b> {quote.excerpt}
          </span>
          <button type="button" className="br-btn br-btn--ghost br-btn--sm" aria-label={props.t('stream.quoteCancel')} title={props.t('stream.quoteCancel')} onClick={() => store.clearQuote(roomId)}>✕</button>
        </div>
      ) : null}
      <div className="br-box">
        <textarea
          ref={box}
          rows={2}
          value={draft}
          placeholder={props.t('shell.composerPlaceholder')}
          onChange={(event) => { setDraft(event.target.value); setCaret(event.target.selectionStart ?? event.target.value.length) }}
          onSelect={(event) => { setCaret((event.target as HTMLTextAreaElement).selectionStart ?? caret) }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void submit(event)
          }}
        />
        <button type="submit" className="br-btn br-btn--primary" disabled={connection !== 'open' || draft.trim() === ''}>{props.t('shell.send')}</button>
      </div>
      {completion !== undefined ? (
        <div className="br-complete" role="listbox">
          {completion.options.map((name) => (
            <button key={name} type="button" role="option" aria-selected="false" className="br-complete__opt" onMouseDown={(event) => { event.preventDefault(); apply(name) }}>@{name}</button>
          ))}
        </div>
      ) : null}
      <div className="br-hint">
        <span className={audience.kind === 'invalid' ? 'br-hint--warn' : ''} data-bot-rooms-audience={audience.kind === 'ok' ? audience.botIds.join(',') : audience.kind}>{hint}</span>
        <span className="br-dim">{props.t('shell.composerHint')}</span>
      </div>
    </form>
  )
}

