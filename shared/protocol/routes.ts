/**
 * HTTP route paths (design 3.4 `host/api` rows). All paths are absolute from the host root; the
 * browser passes them through `ctx.betterSidebar.hostRouteUrl` (design 3.3).
 */
import { API_PREFIX, CLI_PREFIX } from './constants.ts'

export const ROUTES = {
  /** S0 liveness probe. */
  ping: `${API_PREFIX}/ping`,
  /** POST JSON command envelope. */
  cmd: `${API_PREFIX}/cmd`,
  /** GET snapshot; `atSeq` sampled before any table read (C6). */
  state: `${API_PREFIX}/state`,
  /** GET one resource page: posts by roomId/beforeSeq, others by id. */
  resource: `${API_PREFIX}/resource`,
  /** GET SSE stream; id `<epoch>:<seq>`. */
  events: `${API_PREFIX}/events`,
} as const
export type RouteName = keyof typeof ROUTES

export function routePath(name: RouteName): string {
  return ROUTES[name]
}

export interface StateQuery {
  roomId: string
}

export function stateUrl(query: StateQuery): string {
  return `${ROUTES.state}?roomId=${encodeURIComponent(query.roomId)}`
}

export type ResourceQuery =
  | { kind: 'post'; roomId: string; beforeSeq?: number | undefined; limit?: number | undefined }
  | { kind: 'item' | 'turn' | 'bot' | 'room' | 'dispatch'; id: string }

export function resourceUrl(query: ResourceQuery): string {
  const params = new URLSearchParams({ kind: query.kind })
  if (query.kind === 'post') {
    params.set('roomId', query.roomId)
    if (query.beforeSeq !== undefined) params.set('beforeSeq', String(query.beforeSeq))
    if (query.limit !== undefined) params.set('limit', String(query.limit))
  } else {
    params.set('id', query.id)
  }
  return `${ROUTES.resource}?${params.toString()}`
}

/**
 * CLI verbs the ACP worker subprocess calls (design 3.5 tool reach, ADR-13); `prompt` is the per-child prompt MCP server's callback (S2);
 * `dispatch` lets an external-CLI bot start a worker of its own (the `bot-rooms` tool's reach for the kinds without model tools);
 * `dispatch-follow-up` is the same reach for design 010's bot tool (open the next round of a lineage), `prev-round` the same
 * reach for its worker tool (the previous round's facts, bound to the worker token's own dispatch);
 * `item-add` the same reach for `bot-rooms_item_add` (#32: a CLI-kind bot could only change items, never create one).
 */
export const CLI_VERBS = ['worker-done', 'item-update', 'item-ask', 'progress', 'memory-write', 'handoff-reply', 'prompt', 'dispatch', 'dispatch-follow-up', 'prev-round', 'item-add'] as const
export type CliVerb = (typeof CLI_VERBS)[number]

export function cliRoutePath(verb: CliVerb): string {
  return `${CLI_PREFIX}/${verb}`
}

/** Session-scoped Streamable HTTP MCP endpoint for local external-agent sessions (design 016). */
export const CLI_MCP_ROUTE = `${CLI_PREFIX}/mcp`
