/**
 * The confirm layer of a hard delete (design 002 §6: "确认层是唯一防线" — there is no undo, no
 * trash). Title, one sentence of consequence, a red 「删除」 and a 「取消」. Focus starts on
 * 「取消」 so a reflexive Enter never deletes; Esc cancels from wherever the focus is. Both buttons
 * are disabled while the command is in flight, so a double click cannot send two commands. While
 * the layer is open Tab stays on its buttons (`aria-modal`), and the focus returns to the control
 * that opened it.
 */
import { useEffect, useRef, type ReactNode } from 'react'

export interface ConfirmDialogProps {
  readonly title: string
  readonly body: string
  readonly confirmLabel: string
  readonly cancelLabel: string
  /** The removal command is in flight: neither button answers. */
  readonly busy: boolean
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

export function ConfirmDialog(props: ConfirmDialogProps): ReactNode {
  const box = useRef<HTMLDivElement>(null)

  // The control that opened the layer gets the focus back when it closes: a keyboard user keeps their place.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    return () => { opener?.focus() }
  }, [])

  useEffect(() => {
    // A listener on the box only saw Esc while the focus was inside it; one click on the backdrop hands
    // the focus to body and the keyboard path would be cut off from there.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (!props.busy) props.onCancel()
        return
      }
      if (event.key !== 'Tab') return
      const buttons = box.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])')
      if (buttons === undefined || buttons.length === 0) return
      const first = buttons[0] as HTMLButtonElement
      const last = buttons[buttons.length - 1] as HTMLButtonElement
      const active = document.activeElement
      const inside = box.current?.contains(active) === true
      if (event.shiftKey && (active === first || !inside)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !inside)) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [props.busy, props.onCancel])

  const cancel = (): void => {
    if (!props.busy) props.onCancel()
  }
  return (
    <div className="br-confirm" role="presentation">
      <div
        ref={box}
        className="br-confirm__box"
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        tabIndex={-1}
        data-bot-rooms-confirm=""
      >
        <div className="br-confirm__title">{props.title}</div>
        <div className="br-confirm__body">{props.body}</div>
        <div className="br-confirm__actions">
          <button type="button" className="br-btn br-btn--sm" autoFocus disabled={props.busy} onClick={cancel}>{props.cancelLabel}</button>
          <button type="button" className="br-btn br-btn--sm br-btn--danger" disabled={props.busy} onClick={props.onConfirm}>{props.confirmLabel}</button>
        </div>
      </div>
    </div>
  )
}
