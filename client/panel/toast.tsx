/**
 * Toast bus for command results and refusals (design S3 `bot-rooms.ui.reject`, F25 / F29): the shell
 * and the better-sidebar tabs each mount a provider, but they share one module-level queue and only
 * one mounted provider presents the primitive Toast at a time (the others still supply notify).
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast as ToastBanner } from '@deepseek-ai/dsh-client-ui-primitives'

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

/** Full-opacity hold; the primitive adds its own 1 s fade, keeping the old ~6 s lifetime. */
const TOAST_HOLD_MS = 5_000
const TOAST_MAX = 4

interface ToastBus {
  readonly toasts: readonly Toast[]
  readonly hosts: readonly symbol[]
  readonly owner: symbol | undefined
}

let bus: ToastBus = { toasts: [], hosts: [], owner: undefined }
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function publish(next: ToastBus): void {
  bus = next
  emit()
}

function notify(text: string, kind: ToastKind = 'info'): void {
  const id = Date.now() + Math.random()
  publish({ ...bus, toasts: [...bus.toasts, { id, kind, text }].slice(-TOAST_MAX) })
}

function dismiss(id: number): void {
  publish({ ...bus, toasts: bus.toasts.filter((toast) => toast.id !== id) })
}

function registerHost(id: symbol): void {
  if (bus.hosts.includes(id)) return
  const hosts = [...bus.hosts, id]
  publish({ ...bus, hosts, owner: bus.owner ?? id })
}

function unregisterHost(id: symbol): void {
  if (!bus.hosts.includes(id)) return
  const hosts = bus.hosts.filter((host) => host !== id)
  publish({
    ...bus,
    hosts,
    owner: bus.owner === id ? hosts[0] : bus.owner,
    toasts: hosts.length === 0 ? [] : bus.toasts,
  })
}

const notifyApi: ToastApi = { notify }

export function ToastProvider({ children }: { readonly children: ReactNode }): ReactNode {
  const [hostId] = useState(() => Symbol('bot-rooms-toast'))
  const [state, setState] = useState(bus)
  useEffect(() => {
    const listener = (): void => { setState(bus) }
    listeners.add(listener)
    registerHost(hostId)
    return () => {
      listeners.delete(listener)
      unregisterHost(hostId)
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
          onDone={() => { dismiss(active.id) }}
        />
      ) : null}
    </ToastContext.Provider>
  )
}

export function useToast(): ToastApi {
  return useContext(ToastContext)
}
