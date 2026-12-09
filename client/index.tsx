/**
 * Browser entry: one keyed `main` panel (three-column shell), the `sidebar.panellist` row that
 * selects it, the two better-sidebar tabs and the shared client store (design 3.3, ADR-2).
 * `inject` includes `betterSidebar`: without it cordis keeps this fiber inactive and the whole
 * client half stays silent (F23).
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from 'dsh-better-sidebar'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ReactNode } from 'react'
import { MAIN_PANEL_ID, MAIN_PANEL_ORDER } from '../shared/protocol/constants.ts'
import { DICTIONARY, NS } from './locale.ts'
import { ClientStore } from './store/controller.ts'
import { StoreProvider } from './store/react.tsx'
import { BotRoomsShell } from './shell/Shell.tsx'
import { createTabBodies, createTabTitles } from './tabs/tabComponents.tsx'
import { registerTabs } from './tabs/registration.ts'
import { createTransport } from './transport/index.ts'

export { DICTIONARY, NS }
export type { BotRoomsLocaleKey, BotRoomsTranslate } from './locale.ts'

/** The id shared by the sidebar entry and the main panel it opens. */
export const PANEL_ID = MAIN_PANEL_ID as MainPanelId

/** Cordis services the registrations read; activation waits for them (F23 applies to betterSidebar). */
export const inject = ['slots', 'layout', 'locale', 'betterSidebar']

/** Sidebar glyph drawn without ui-primitives. */
function PanelIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return (
    <span aria-hidden="true" style={{ display: 'inline-block', width: size, height: size, borderRadius: '50%', background: 'currentColor', opacity: 0.6 }} />
  )
}

/** The shared store: commands and `/events` resolve through `ctx.betterSidebar.hostRouteUrl` (design 3.3). */
export function createStore(ctx: Context, baseUri: string | undefined, logger?: Pick<Console, 'error' | 'warn'>): ClientStore {
  return new ClientStore({
    transport: createTransport({ routeSource: ctx.betterSidebar, baseUri }),
    logger,
  })
}

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, DICTIONARY), 'bot-rooms: dictionaries')
  const t = ctx.locale.bind(NS)
  const store = createStore(ctx, document.baseURI)
  ctx.effect(() => {
    store.start()
    return () => store.stop()
  }, 'bot-rooms: event stream')
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, () => (
    <StoreProvider store={store}><BotRoomsShell ctx={ctx} t={t} /></StoreProvider>
  ))), 'bot-rooms: main panel')
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: MAIN_PANEL_ORDER, locale: NS, label: () => t('panel'),
  }, PanelIcon)), 'bot-rooms: sidebar entry')
  registerTabs(ctx, createTabBodies(store, t), createTabTitles(t))
}
