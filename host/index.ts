/**
 * Host entry: cordis plugin `dsh-bot-rooms` (design 5.3 启动恢复流程). Loads the storage domain,
 * builds the Facade through `host/app`, registers `/ping`, `/events`, `/cmd`, `/state`,
 * `/resource` on the dsh webserver, feeds the SSE ring from `domain/changed` + the Facade and runs
 * the startup recovery — all inside one async `ctx.effect` so unloading tears it down in reverse.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { LOG_PREFIX, PACKAGE_NAME } from '../shared/protocol/constants.ts'
import { createApp, openAppStorage, type BotRoomsApp, type Log } from './app/index.ts'
import { EventBus } from './api/eventBus.ts'
import { registerFacadeRoutes } from './api/routes.ts'
import { createApiService } from './api/service.ts'
import { registerApiRoutes } from './api/sse.ts'
import { subscribeDomain, subscribeFacade, STORAGE_DOMAIN_NAME } from './api/subscribe.ts'
import { createBackends } from './backends/index.ts'
import { storageUnavailableReason, type StorageHost } from './storage/index.ts'

export const name = PACKAGE_NAME

export const inject = ['storageDomain', 'webServer'] as const

export function apply(ctx: Context): void {
  const logger = ctx.logger(PACKAGE_NAME)
  const log: Log = (event, data) => { logger.info(`${LOG_PREFIX}${event}`, data) }
  ctx.effect(() => {
    logger.info(`${LOG_PREFIX}plugin.loaded`, { domain: STORAGE_DOMAIN_NAME })
    return () => {
      logger.info(`${LOG_PREFIX}plugin.unloaded`)
    }
  }, 'bot-rooms: load marker')

  ctx.effect(async () => {
    const bus = new EventBus({ onFault: (error) => { logger.error(`${LOG_PREFIX}eventBus.fault`, { error: String(error) }) } })
    const storage = await openAppStorage({ storageDomain: (ctx as unknown as StorageHost).storageDomain })
    if (storage === undefined) {
      logger.error(`${LOG_PREFIX}storage.unavailable`, { reason: storageUnavailableReason() })
    }
    let app: BotRoomsApp | undefined
    const backends = createBackends({
      ctx,
      log,
      readSoul: async (botId) => app?.facade.bots.readSoul(botId) ?? '',
      readMemory: async (botId) => app?.facade.bots.readMemory(botId) ?? '',
      knownSession: (botId) => app?.storage.backends.get(botId)?.sessionId,
      onSession: (botId, sessionId) => {
        void app?.storage.backends.replace(botId, { botId, kind: 'dsh-agent', sessionId, workers: [] })
          .catch((error: unknown) => { logger.error(`${LOG_PREFIX}backend.sessionRecordFailed`, { error: String(error) }) })
      },
      isAllowed: (botId, toolName) => app?.facade.approval.isAllowed(botId, toolName) ?? false,
    })
    app = storage === undefined ? undefined : createApp(storage, backends, { log })
    const service = createApiService({ app, atSeq: () => bus.latest, epoch: () => bus.epoch, log })
    const warn = (message: string): void => { logger.error(`${LOG_PREFIX}api.failed`, { message }) }
    const disposePing = registerApiRoutes(ctx.webServer, { bus })
    const disposeFacade = app === undefined ? () => undefined : registerFacadeRoutes(ctx.webServer, { service, log: warn })
    const disposeDomain = subscribeDomain(ctx as unknown as Parameters<typeof subscribeDomain>[0], bus)
    const disposeFacadeEvents = app === undefined ? () => undefined : subscribeFacade(app.facade, bus)
    if (app !== undefined) {
      try {
        await app.recover()
      } catch (error) {
        logger.error(`${LOG_PREFIX}recover.failed`, { error: String(error) })
      }
    }
    logger.info(`${LOG_PREFIX}routes.registered`, {
      storage: app !== undefined, routes: app === undefined ? ['ping', 'events'] : ['ping', 'events', 'cmd', 'state', 'resource'],
    })
    return async () => {
      disposeFacadeEvents()
      disposeDomain()
      disposeFacade()
      disposePing()
      await app?.dispose()
    }
  }, 'bot-rooms: app')
}
