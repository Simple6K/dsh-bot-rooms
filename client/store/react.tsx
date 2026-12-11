/**
 * React binding for the client store. One store instance is shared by the main panel and the two
 * better-sidebar tabs (ADR-2 "两处入口共享一个 client store"), handed over through context.
 */
import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'
import type { ClientState } from './state.ts'
import type { ClientStore } from './controller.ts'

export const StoreContext = createContext<ClientStore | undefined>(undefined)

export function StoreProvider(props: { readonly store: ClientStore; readonly children: ReactNode }): ReactNode {
  return <StoreContext.Provider value={props.store}>{props.children}</StoreContext.Provider>
}

export function useClientStore(): ClientStore {
  const store = useContext(StoreContext)
  if (store === undefined) throw new Error('bot-rooms: useClientStore called outside <StoreProvider>')
  return store
}

/**
 * Selects a stable piece of state. The selector runs inside `useSyncExternalStore`, so it must return
 * the same reference for an unchanged value: never build an array / object in it (`?? []` included —
 * use `NO_POSTS`); derive in render from what it returns instead.
 */
export function useClientState<T>(selector: (state: ClientState) => T): T {
  const store = useClientStore()
  return useSyncExternalStore(store.subscribe, () => selector(store.getSnapshot()), () => selector(store.getSnapshot()))
}
