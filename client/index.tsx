/**
 * Browser entry (S0 skeleton): one empty keyed `main` panel plus the `sidebar.panellist` row that
 * selects it (design 3.3, ADR-2). Built to the lazy-CJS factory format by tsdown.config.ts.
 * Panel body, tabs, store and transport are added by the client agents.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ReactNode } from 'react'
import { MAIN_PANEL_ID, MAIN_PANEL_ORDER } from '../shared/protocol/constants.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Main panel label. */
    'botRooms': 'panel'
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'botRooms'

/** The id shared by the sidebar entry and the main panel it opens. */
export const PANEL_ID = MAIN_PANEL_ID as MainPanelId

/** Cordis services the registrations read; activation waits for them (F23 applies to betterSidebar only). */
export const inject = ['slots', 'layout', 'locale']

/** Empty main panel body; three columns arrive with client/panel. */
function BotRoomsPanel(_props: PropsRuntime<'main'>): ReactNode {
  return <div data-bot-rooms-panel="" style={{ display: 'flex', height: '100%' }} />
}

/** Sidebar glyph drawn without ui-primitives so S0 needs no icon dependency. */
function PanelIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return (
    <span aria-hidden="true" style={{ display: 'inline-block', width: size, height: size, borderRadius: '50%', background: 'currentColor', opacity: 0.6 }} />
  )
}

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh: { panel: '机器人房间' }, en: { panel: 'Bot Rooms' } }), 'bot-rooms: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, BotRoomsPanel)), 'bot-rooms: main panel')
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: MAIN_PANEL_ORDER, locale: NS, label: () => t('panel'),
  }, PanelIcon)), 'bot-rooms: sidebar entry')
}
