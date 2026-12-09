/**
 * Route URL resolution (design 3.3 transport row): every command and the SSE URL go through
 * `ctx.betterSidebar.hostRouteUrl`, which resolves a relative path against the page base so a
 * reverse-proxy prefix or the desktop `dsh-app://` scheme survives. Without that feature the same
 * resolution is done against `document.baseURI` (bsb/src/client/host-route-url.ts:40-42,64-70).
 */
export interface HostRouteSource {
  readonly features: readonly string[]
  hostRouteUrl(path: string): string
}

export const HOST_ROUTE_FEATURE = 'hostRouteUrl'

/** Placeholder origin for the non-DOM case: resolution needs an absolute base, nothing is requested. */
const PLACEHOLDER_ORIGIN = 'http://dsh.internal/'

function directoryBase(baseUrl: string): string {
  const url = new URL(baseUrl === '' ? PLACEHOLDER_ORIGIN : baseUrl, PLACEHOLDER_ORIGIN)
  url.search = ''
  url.hash = ''
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.href
}

/** `path` may carry leading slashes; they are stripped so the page's directory prefix is kept. */
export function resolveRouteUrl(path: string, source: HostRouteSource | undefined, baseUri: string | undefined): string {
  if (source !== undefined && source.features.includes(HOST_ROUTE_FEATURE)) return source.hostRouteUrl(path)
  return new URL(path.replace(/^\/+/, ''), directoryBase(baseUri ?? '')).href
}
