/**
 * Shared toast queue behind `toast.tsx`. Kept React-free so the queue and presenter-ownership rules
 * can be unit tested directly; `toast.tsx` owns the primitive Toast rendering.
 */
export type ToastKind = 'info' | 'error' | 'success'

export interface Toast {
  readonly id: number
  readonly kind: ToastKind
  readonly text: string
}

export interface ToastBusSnapshot {
  readonly toasts: readonly Toast[]
  readonly hosts: readonly symbol[]
  readonly owner: symbol | undefined
}

const TOAST_MAX = 4

let bus: ToastBusSnapshot = { toasts: [], hosts: [], owner: undefined }
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function publish(next: ToastBusSnapshot): void {
  bus = next
  emit()
}

export function subscribeToast(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function toastBusSnapshot(): ToastBusSnapshot {
  return bus
}

export function notifyToast(text: string, kind: ToastKind = 'info'): void {
  const id = Date.now() + Math.random()
  publish({ ...bus, toasts: [...bus.toasts, { id, kind, text }].slice(-TOAST_MAX) })
}

export function dismissToast(id: number): void {
  publish({ ...bus, toasts: bus.toasts.filter((toast) => toast.id !== id) })
}

export function registerToastHost(id: symbol): void {
  if (bus.hosts.includes(id)) return
  const hosts = [...bus.hosts, id]
  publish({ ...bus, hosts, owner: bus.owner ?? id })
}

export function unregisterToastHost(id: symbol): void {
  if (!bus.hosts.includes(id)) return
  const hosts = bus.hosts.filter((host) => host !== id)
  publish({
    ...bus,
    hosts,
    owner: bus.owner === id ? hosts[0] : bus.owner,
    toasts: hosts.length === 0 ? [] : bus.toasts,
  })
}

/** Test-only isolation: clears both the queue and every provider registration. */
export function resetToastBus(): void {
  bus = { toasts: [], hosts: [], owner: undefined }
  listeners.clear()
}
