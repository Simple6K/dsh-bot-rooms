/**
 * S2 test seam: the `prompt` CLI verb behind a real loopback socket, the way the child's prompt MCP
 * server reaches it. Registers `registerCliRoutes` over a `node:http` server with an identity
 * registry (so a per-child token resolves to its bot) and a dispatcher whose `prompt` goes to the
 * backend under test. Nothing here touches storage: the verb only needs the identity and the backend.
 */
import { createServer, type Server } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebRoute, WebServer } from '@deepseek-ai/dsh-host-webserver'
import type { CliPromptReply } from '../../../shared/protocol/cli.ts'
import { createCliDispatcher, createCliIdentityRegistry, generateToken, registerCliRoutes } from '../../../host/cli/index.ts'
import type { ApiRequest, ApiResponse } from '../../../host/api/routes.ts'

type Handler = (req: ApiRequest, res: ApiResponse) => unknown

export interface PromptHost {
  /** `http://127.0.0.1:<port>` — what the backend's `env` must hand the child as `DSH_BOT_ROOMS_CLI_URL`. */
  readonly origin: string
  /** Mints a per-child token bound to the bot, or — with `dispatchId` — to a worker's dispatch, or — with `turnOpId` (design 011) — to a fork turn (what the real `host/index.ts` wires into `issueToken`). */
  readonly issueToken: (botId: string, dispatchId?: string | undefined, turnOpId?: string | undefined) => string
  readonly revokeToken: (token: string) => void
  /** The dispatcher the routes call, for direct (tokenless) calls in tests. */
  readonly dispatch: (verb: 'prompt', body: unknown, identity?: { readonly botId: string; readonly dispatchId: string | undefined }) => Promise<unknown>
  /** Every request body the `prompt` route received (with its resolved identity). */
  readonly seen: Array<{ readonly botId: string | undefined; readonly body: unknown }>
  close(): Promise<void>
}

export async function startPromptHost(prompt: (botId: string, request: { readonly toolName: string; readonly input: Readonly<Record<string, unknown>>; readonly toolUseId: string | undefined }) => Promise<CliPromptReply>): Promise<PromptHost> {
  const token = generateToken()
  const identities = createCliIdentityRegistry()
  const routes = new Map<string, Handler>()
  const seen: PromptHost['seen'] = []
  const dispatch = createCliDispatcher({
    app: { facade: {} } as never,
    prompt: async (botId, request) => { seen.push({ botId, body: request }); return await prompt(botId, request) },
  })
  registerCliRoutes({ register: (route: WebRoute) => { routes.set(route.path, route.handler as Handler); return () => { routes.delete(route.path) } } } as unknown as Pick<WebServer, 'register'>, {
    token, resolveIdentity: identities.resolve, dispatch,
  })
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const route = routes.get(new URL(req.url ?? '/', 'http://dsh.invalid').pathname)
    if (route === undefined) {
      res.writeHead(404).end()
      return
    }
    void route(req as unknown as ApiRequest, res as unknown as ApiResponse)
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => { resolve() }) })
  const address = server.address()
  const origin = typeof address === 'object' && address !== null ? `http://127.0.0.1:${String(address.port)}` : ''
  return {
    origin,
    issueToken: (botId, dispatchId, turnOpId) => identities.issue({ botId, dispatchId, ...(turnOpId === undefined ? {} : { turnOpId }) }),
    revokeToken: (minted) => identities.revoke(minted),
    dispatch: dispatch as PromptHost['dispatch'],
    seen,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    },
  }
}
