/**
 * Wires the two tab bodies to the shared store. The better-sidebar tab renders outside the main
 * panel's React tree, so each body carries its own `StoreProvider` (ADR-2: one store, two entries)
 * and its own `ToastProvider`: without it `useToast()` there falls to the context's no-op default
 * and a refusal, a saved path or a failed reveal in the right-column tab is silent. No `onClearHistory`
 * is handed to the members body: without the Shell's layer it asks through its own (design 004 K8).
 */
import type { ReactNode } from 'react'
import type { BotRoomsTranslate } from '../locale.ts'
import { ToastProvider } from '../panel/toast.tsx'
import type { ClientStore } from '../store/controller.ts'
import { StoreProvider } from '../store/react.tsx'
import { ItemsTab } from './ItemsTab.tsx'
import { MembersTab } from './MembersTab.tsx'
import type { TabBodies, TabBody, TabTitles } from './registration.ts'

type BodyProps = Parameters<TabBody>[0] & { readonly t: BotRoomsTranslate }

function wrap(store: ClientStore, t: BotRoomsTranslate, body: (props: BodyProps) => ReactNode): TabBody {
  return (props) => <ToastProvider><StoreProvider store={store}>{body({ ...props, t })}</StoreProvider></ToastProvider>
}

export function createTabBodies(store: ClientStore, t: BotRoomsTranslate): TabBodies {
  return {
    items: wrap(store, t, (props) => <ItemsTab ctx={props.ctx} t={t} />),
    members: wrap(store, t, (props) => <MembersTab ctx={props.ctx} t={t} />),
  }
}

export function createTabTitles(t: BotRoomsTranslate): TabTitles {
  return { items: () => t('tab.items'), members: () => t('tab.members') }
}

export { ItemsTab, MembersTab }
