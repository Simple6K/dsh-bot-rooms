/**
 * Toast bus for command results and refusals (design S3 `bot-rooms.ui.reject`, F25 / F29): the shell
 * and the better-sidebar tabs each mount a provider, but they share one module-level queue and only
 * one mounted provider presents the primitive Toast at a time (the others still supply notify).
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast as ToastBanner } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  dismissToast,
  notifyToast,
  registerToastHost,
  subscribeToast,
  toastBusSnapshot,
  unregisterToastHost,
} from './toastBus.ts'
import type { ToastKind } from './toastBus.ts'

export type { Toast, ToastKind } from './toastBus.ts'

export interface ToastApi {
  notify: (text: string, kind?: ToastKind) => void
}

const ToastContext = createContext<ToastApi>({ notify: () => undefined })

/** Full-opacity hold; the primitive adds its own 1 s fade, keeping the old ~6 s lifetime. */
const TOAST_HOLD_MS = 5_000

const notifyApi: ToastApi = { notify: notifyToast }

export function ToastProvider({ children }: { readonly children: ReactNode }): ReactNode {
  const [hostId] = useState(() => Symbol('bot-rooms-toast'))
  const [state, setState] = useState(() => toastBusSnapshot())
  useEffect(() => {
    const listener = (): void => { setState(toastBusSnapshot()) }
    const unsubscribe = subscribeToast(listener)
    registerToastHost(hostId)
    return () => {
      unsubscribe()
      unregisterToastHost(hostId)
    }
  }, [hostId])
  const active = state.owner === hostId ? state.toasts[0] : undefined
  return (
    <ToastContext.Provider value={notifyApi}>
      {children}
      {active !== undefined ? (
        <ToastBanner
          key={active.id}
          text={active.text}
          {...(active.kind === 'success' ? { tone: 'success' as const } : {})}
          {...(active.kind === 'error' ? { icon: <span data-bot-rooms-toast-error=""><IconWarningOutlineRegular size={16} /></span> } : {})}
          holdMs={TOAST_HOLD_MS}
          onDone={() => { dismissToast(active.id) }}
        />
      ) : null}
    </ToastContext.Provider>
  )
}

export function useToast(): ToastApi {
  return useContext(ToastContext)
}
