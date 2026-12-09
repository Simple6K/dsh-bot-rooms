/**
 * Host entry (S0 skeleton). Only registers the load marker; wiring (storage, executors, backends,
 * routes, tools, CLI) is added here by the integration agent.
 */
import type { Context } from '@deepseek-ai/cordis'
import { LOG_PREFIX, PACKAGE_NAME, STORAGE_DOMAIN, STORAGE_DOMAIN_VERSION } from '../shared/protocol/constants.ts'

export const name = PACKAGE_NAME

// No dsh service is required yet; the integration agent adds the real list (webServer, storageDomain, …).
export const inject = [] as const

export function apply(ctx: Context): void {
  const log = ctx.logger(PACKAGE_NAME)
  ctx.effect(() => {
    log.info(`${LOG_PREFIX}plugin.loaded`, { domain: STORAGE_DOMAIN, domainVersion: STORAGE_DOMAIN_VERSION })
    return () => {
      log.info(`${LOG_PREFIX}plugin.unloaded`)
    }
  }, 'bot-rooms: load marker')
}
