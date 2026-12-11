/**
 * Toast bus for command results and refusals (design S3 `bot-rooms.ui.reject`, F25 / F29): the shell
 * renders the stack, any component under `ToastProvider` calls `useToast().notify`.
 */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

export type ToastKind = 'info' | 'error' | 'success'

export interface Toast {
  readonly id: number
  readonly kind: ToastKind
  readonly text: string
}

export interface ToastApi {
  notify: (text: string, kind?: ToastKind) => void
}

const ToastContext = createContext<ToastApi>({ notify: () => undefined })

const TOAST_TTL_MS = 6_000
const TOAST_MAX = 4

export function ToastProvider({ children }: { readonly children: ReactNode }): ReactNode {
  const [toasts, setToasts] = useState<readonly Toast[]>([])
  const notify = useCallback((text: string, kind: ToastKind = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((current) => [...current, { id, kind, text }].slice(-TOAST_MAX))
    setTimeout(() => { setToasts((current) => current.filter((toast) => toast.id !== id)) }, TOAST_TTL_MS)
  }, [])
  const api = useMemo(() => ({ notify }), [notify])
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="br-toasts" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`br-toast br-toast--${toast.kind}`} data-bot-rooms-toast={toast.kind}>{toast.text}</div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast(): ToastApi {
  return useContext(ToastContext)
}
