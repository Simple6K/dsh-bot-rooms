/**
 * better-sidebar tab registration and reveal (design 3.3, F24, F25; C16, C17).
 * Both tabs are `single:true`, never carry `badge` (the badge is drawn inside the components), and
 * are only registered when the service reports ≥ 0.33.0. The disposers are bound to our fiber
 * through `ctx.effect` so HMR unloads them (bsb/src/client/service.ts:1147-1159).
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from 'dsh-better-sidebar'
import type { ReactNode } from 'react'
import type { TabComponentProps } from 'dsh-better-sidebar'
import {
  BETTER_SIDEBAR_MIN_VERSION, PACKAGE_NAME, TAB_ITEMS_ID, TAB_ITEMS_ORDER, TAB_MEMBERS_ID, TAB_MEMBERS_ORDER,
} from '../../shared/protocol/constants.ts'

/** A tab body: the same component renders inside the main panel's third column (ADR-2). */
export type TabBody = (props: Pick<TabComponentProps, 'ctx'>) => ReactNode

export interface TabBodies {
  readonly items: TabBody
  readonly members: TabBody
}

export interface TabTitles {
  readonly items: string | (() => string)
  readonly members: string | (() => string)
}

/** `major.minor.patch` compare on numeric parts; a non-numeric part parses as 0. */
export function versionAtLeast(actual: string, minimum: string): boolean {
  const a = parseVersion(actual)
  const m = parseVersion(minimum)
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (m[i] ?? 0)) return (a[i] ?? 0) > (m[i] ?? 0)
  }
  return true
}

function parseVersion(version: string): number[] {
  return version.split('.').map((part) => {
    const n = Number.parseInt(part, 10)
    return Number.isFinite(n) ? n : 0
  })
}

/** Registers both tabs; a too-old service logs once and registers nothing (F24). Duplicate ids throw uncaught. */
export function registerTabs(ctx: Context, bodies: TabBodies, titles: TabTitles): boolean {
  const sidebar = ctx.betterSidebar
  if (!versionAtLeast(sidebar.version, BETTER_SIDEBAR_MIN_VERSION)) {
    console.error(`${PACKAGE_NAME}: dsh-better-sidebar ${sidebar.version} is older than ${BETTER_SIDEBAR_MIN_VERSION}; right-column tabs are not registered`)
    return false
  }
  ctx.effect(() => sidebar.registerTab({
    id: TAB_ITEMS_ID, title: titles.items, order: TAB_ITEMS_ORDER, single: true,
    component: (props) => bodies.items({ ctx: props.ctx }),
  }), 'bot-rooms: items tab')
  ctx.effect(() => sidebar.registerTab({
    id: TAB_MEMBERS_ID, title: titles.members, order: TAB_MEMBERS_ORDER, single: true,
    component: (props) => bodies.members({ ctx: props.ctx }),
  }), 'bot-rooms: members tab')
  return true
}

interface RevealResult {
  readonly ok?: boolean | undefined
}

interface RemoteSession {
  openWorkspacePath(request: { path: string; action: 'reveal' }): Promise<RevealResult>
}

/**
 * Opens the system file manager on `path` (decision 9, F25). `ctx.get('remote')` is an optional
 * read that may *throw* without `inject` (C17), so both the read and the call are guarded; any
 * failure is logged and reported as `false`.
 */
export async function revealPath(ctx: Pick<Context, 'get'>, path: string): Promise<boolean> {
  let session: unknown
  try {
    session = ctx.get('remote')?.session
  } catch {
    session = undefined
  }
  if (session === undefined || session === null || typeof session !== 'object'
    || !('openWorkspacePath' in session) || typeof (session as RemoteSession).openWorkspacePath !== 'function') {
    console.error(`${PACKAGE_NAME}: reveal failed for ${path}: remote.session is unavailable`)
    return false
  }
  try {
    const result = await (session as RemoteSession).openWorkspacePath({ path, action: 'reveal' })
    if (result?.ok !== true) {
      console.error(`${PACKAGE_NAME}: reveal failed for ${path}: host answered ok=false`)
      return false
    }
    return true
  } catch (error) {
    console.error(`${PACKAGE_NAME}: reveal failed for ${path}: ${String(error)}`)
    return false
  }
}
