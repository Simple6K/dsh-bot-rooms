/**
 * client/transport: the text/event-stream parser (chunk splits, CRLF, multi-line data, comments),
 * URL resolution through `hostRouteUrl` / `document.baseURI`, the `{code}` error envelope, and the
 * fetch-stream opener (Last-Event-ID header, status → TransportError, abort).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { SseParser, openEventStream } from '../../client/transport/sse.ts'
import { createHttp, TransportError } from '../../client/transport/http.ts'
import { resolveRouteUrl } from '../../client/transport/url.ts'
import { createTransport } from '../../client/transport/index.ts'
import { ROUTES } from '../../shared/protocol/routes.ts'

test('SseParser: frames split across chunks, LF / CRLF / CR line ends, multi-line data, comments', () => {
  const parser = new SseParser()
  assert.deepEqual(parser.push('id: e:1\neve'), [])
  assert.deepEqual(parser.push('nt: change\ndata: {"a":1}\n\n: keep-alive\n\n'), [
    { event: 'change', data: '{"a":1}', id: 'e:1' },
  ])
  assert.deepEqual(parser.push('event: ping\r\ndata: {"b":2}\r\n\r\n'), [{ event: 'ping', data: '{"b":2}', id: 'e:1' }])
  // a CR at the end of a chunk waits for the next byte (CRLF vs lone CR)
  assert.deepEqual(parser.push('data: one\r'), [])
  assert.deepEqual(parser.push('\ndata: two\r\r'), [], 'the trailing CR waits for the byte that decides CRLF vs CR')
  assert.deepEqual(parser.push('event: change\ndata: {"c":3}'), [{ event: 'message', data: 'one\ntwo', id: 'e:1' }])
  // a final unterminated frame is flushed by end()
  assert.deepEqual(parser.end(), [{ event: 'change', data: '{"c":3}', id: 'e:1' }])
  assert.deepEqual(parser.end(), [])
})

test('SseParser: no leading space after the colon, unknown fields, and NUL ids are tolerated', () => {
  const parser = new SseParser()
  // no blank line between the data lines: they join into one event (spec), and the NUL id is ignored
  assert.deepEqual(parser.push('retry: 500\nx-custom:1\nevent:change\ndata:x\nid: bad\u0000id\ndata:y\n\n'), [
    { event: 'change', data: 'x\ny', id: undefined },
  ])
})

test('resolveRouteUrl prefers betterSidebar.hostRouteUrl when the feature is present', () => {
  const source = { features: ['hostRouteUrl', 'openFile'], hostRouteUrl: (path: string) => `http://proxy/prefix/${path.replace(/^\/+/, '')}` }
  assert.equal(resolveRouteUrl(ROUTES.ping, source, 'http://other/'), `http://proxy/prefix${ROUTES.ping}`)
})

test('resolveRouteUrl falls back to a directory-relative resolution against document.baseURI', () => {
  // page served from a reverse-proxy directory: the prefix must survive (bsb host-route-url.ts:40-42)
  assert.equal(resolveRouteUrl('/dsh-bot-rooms/api/events', undefined, 'https://host/dataops/proxy/3080'), 'https://host/dataops/proxy/3080/dsh-bot-rooms/api/events')
  // query and hash are dropped and the base is treated as a directory (bsb directoryBase, host-route-url.ts:64-70)
  assert.equal(resolveRouteUrl('/dsh-bot-rooms/api/events', { features: [], hostRouteUrl: () => 'unused' }, 'https://host/app/?token=x#y'), 'https://host/app/dsh-bot-rooms/api/events')
  assert.equal(resolveRouteUrl('dsh-bot-rooms/api/ping', undefined, 'dsh-app://app/'), 'dsh-app://app/dsh-bot-rooms/api/ping')
  assert.equal(resolveRouteUrl('/x', undefined, undefined), 'http://dsh.internal/x')
})

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

test('createHttp: every request carries the cookie, parses through zod, and maps {code} bodies to TransportError', async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = []
  const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url: input, init })
    if (input.endsWith(ROUTES.ping)) return jsonResponse(200, { ok: true, version: '1', epoch: 'e' })
    if (input.includes('id=missing')) return jsonResponse(404, { code: 'RoomNotFound', message: 'no such room' })
    if (input.includes('state?')) return jsonResponse(503, 'authentication unavailable', { 'content-type': 'text/plain' })
    if (input.endsWith(ROUTES.cmd)) return jsonResponse(200, { ok: true, commandId: 'abcdefgh', result: { type: 'void' } })
    return jsonResponse(200, { kind: 'bot', bot: { id: 'b', name: 'x' } })
  }
  const http = createHttp({ resolve: (path) => `http://h${path}`, fetchImpl })
  assert.deepEqual(await http.ping(), { ok: true, version: '1', epoch: 'e' })
  assert.equal(calls[0]?.init?.credentials, 'include')
  await assert.rejects(http.resource({ kind: 'room', id: 'missing' }), (error: unknown) => error instanceof TransportError && error.status === 404 && error.code === 'RoomNotFound' && error.message === 'no such room')
  await assert.rejects(http.state('r'), (error: unknown) => error instanceof TransportError && error.status === 503 && error.code === undefined)
  await assert.rejects(http.resource({ kind: 'bot', id: 'b' }), (error: unknown) => error instanceof TransportError && error.code === 'invalidRequest')
  assert.deepEqual(await http.command({ type: 'room.markRead', commandId: 'abcdefgh', roomId: 'r' } as never), { ok: true, commandId: 'abcdefgh', result: { type: 'void' } })
  const post = calls.at(-1)!
  assert.equal(post.init?.method, 'POST')
  assert.equal((post.init?.headers as Record<string, string>)['Content-Type'], 'application/json')
})

test('createHttp: a network failure is a TransportError with status 0', async () => {
  const http = createHttp({ resolve: (path) => path, fetchImpl: async () => { throw new TypeError('fetch failed') } })
  await assert.rejects(http.ping(), (error: unknown) => error instanceof TransportError && error.status === 0 && error.message.includes('fetch failed'))
})

test('createTransport.events sends Last-Event-ID from the cursor, streams frames, and surfaces the status code', async () => {
  const seen: Array<{ url: string; headers: Record<string, string> }> = []
  const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
    seen.push({ url: input, headers: init?.headers as Record<string, string> })
    if (init?.headers && (init.headers as Record<string, string>)['Last-Event-ID'] === 'e:401') return new Response('unauthorized', { status: 401 })
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('event: resync\ndata: {"type":"resync","epoch":"e","seq":1}\n\n'))
        controller.enqueue(encoder.encode('id: e:2\nevent: change\ndata: {"type":"change","epoch":"e","seq":2,"kind":"bot","id":"b1"}\n\n'))
        controller.close()
      },
    })
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const transport = createTransport({ routeSource: undefined, baseUri: 'http://h/app/', fetchImpl })
  const events: string[] = []
  let opened = 0
  await transport.events({ cursor: { epoch: 'e', seq: 1 }, signal: new AbortController().signal, onOpen: () => { opened += 1 }, onEvent: (message) => events.push(`${message.event}:${message.id ?? '-'}:${JSON.parse(message.data).seq}`) })
  assert.equal(opened, 1)
  assert.equal(seen[0]?.url, `http://h/app${ROUTES.events}`)
  assert.equal(seen[0]?.headers['Last-Event-ID'], 'e:1')
  assert.equal(seen[0]?.headers.Accept, 'text/event-stream')
  assert.deepEqual(events, ['resync:-:1', 'change:e:2:2'])
  await assert.rejects(
    transport.events({ cursor: { epoch: 'e', seq: 401 }, signal: new AbortController().signal, onOpen: () => {}, onEvent: () => {} }),
    (error: unknown) => error instanceof TransportError && error.status === 401,
  )
})

test('createTransport.events without a cursor sends no Last-Event-ID; aborting the signal resolves normally', async () => {
  let headers: Record<string, string> | undefined
  const fetchImpl = async (_input: string, init?: RequestInit): Promise<Response> => {
    headers = init?.headers as Record<string, string>
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.close() } }), { status: 200 })
  }
  const transport = createTransport({ routeSource: undefined, baseUri: 'http://h/', fetchImpl })
  const controller = new AbortController()
  controller.abort()
  await transport.events({ cursor: undefined, signal: controller.signal, onOpen: () => {}, onEvent: () => {} })
  assert.equal(headers?.['Last-Event-ID'], undefined)
})

test('openEventStream rejects when the connect fails without an abort', async () => {
  await assert.rejects(
    openEventStream({ url: 'http://h/events', lastEventId: undefined, signal: new AbortController().signal, onEvent: () => {}, fetchImpl: async () => { throw new Error('ECONNREFUSED') } }),
    (error: unknown) => error instanceof TransportError && error.message.includes('ECONNREFUSED'),
  )
})
