/**
 * The JSON-RPC 2.0 ndjson connection under `backends/cli-acp`: request / response, notifications,
 * peer requests (the permission channel), the in-flight bound, close semantics (every pending
 * request rejects once) and the F6a bad-frame counter (tolerated, reset by a good frame, closing
 * the connection after the cap).
 */
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { describe, it } from 'node:test'
import { ConnectionClosed, JsonRpcConnection, JsonRpcError, type JsonRpcConnectionOptions } from '../../host/backends/cli-acp/jsonrpc.ts'

interface Pair {
  readonly client: JsonRpcConnection
  /** What the client wrote (the peer's stdin). */
  readonly toPeer: PassThrough
  /** What the peer writes (the client's stdin). */
  readonly fromPeer: PassThrough
}

function pair(options: Partial<JsonRpcConnectionOptions> = {}): Pair {
  const toPeer = new PassThrough()
  const fromPeer = new PassThrough()
  const client = new JsonRpcConnection({ streams: { input: fromPeer, output: toPeer }, ...options })
  return { client, toPeer, fromPeer }
}

function lines(stream: PassThrough): string[] {
  const out: string[] = []
  let buffer = ''
  stream.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      out.push(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
    }
  })
  return out
}

const nextLine = async (out: string[], count = 1): Promise<string> => {
  const deadline = Date.now() + 2_000
  while (out.length < count) {
    if (Date.now() > deadline) throw new Error('peer did not receive a line')
    await new Promise((resolve) => { setTimeout(resolve, 5) })
  }
  return out[count - 1] as string
}

describe('JsonRpcConnection', () => {
  it('round-trips a request and a notification as one JSON line each', async () => {
    const { client, toPeer, fromPeer } = pair()
    const written = lines(toPeer)
    const response = client.request<{ ok: boolean }>('initialize', { protocolVersion: 1 })
    const line = JSON.parse(await nextLine(written)) as { jsonrpc: string; id: number; method: string; params: unknown }
    assert.equal(line.jsonrpc, '2.0')
    assert.equal(line.method, 'initialize')
    assert.deepEqual(line.params, { protocolVersion: 1 })
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', id: line.id, result: { ok: true } })}\n`)
    assert.deepEqual(await response, { ok: true })
    await client.notify('session/cancel', { sessionId: 's' })
    const note = JSON.parse(await nextLine(written, 2)) as { id?: number; method: string }
    assert.equal(note.method, 'session/cancel')
    assert.equal('id' in note, false)
    client.close()
  })

  it('rejects a request with JsonRpcError on an error response and ConnectionClosed when the peer closes', async () => {
    const { client, toPeer, fromPeer } = pair()
    const written = lines(toPeer)
    const failed = client.request('session/load', { sessionId: 'x' })
    const line = JSON.parse(await nextLine(written)) as { id: number }
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', id: line.id, error: { code: -32002, message: 'session not found' } })}\n`)
    await assert.rejects(failed, (error: unknown) => error instanceof JsonRpcError && error.code === -32002 && error.message.includes('session not found'))
    const pending = client.request('session/prompt', {})
    const second = client.request('session/prompt', {})
    fromPeer.end()
    for (const promise of [pending, second]) {
      await assert.rejects(promise, (error: unknown) => error instanceof ConnectionClosed && /peer closed/u.test(error.message))
    }
    assert.equal(client.pendingCount, 0)
    assert.equal(client.isClosed, true)
  })

  it('answers a peer request with the handler result, or a -32603 error when it throws', async () => {
    const { client, toPeer, fromPeer } = pair({ onRequest: (method) => { if (method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } }; throw new Error('nope') } })
    const written = lines(toPeer)
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'req-1', method: 'session/request_permission', params: {} })}\n`)
    const answer = JSON.parse(await nextLine(written)) as { id: string; result: unknown }
    assert.equal(answer.id, 'req-1')
    assert.deepEqual(answer.result, { outcome: { outcome: 'cancelled' } })
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'fs/read_text-file', params: {} })}\n`)
    const error = JSON.parse(await nextLine(written, 2)) as { id: number; error: { code: number; message: string } }
    assert.equal(error.id, 7)
    assert.equal(error.error.code, -32603)
    client.close()
  })

  it('delivers notifications to onNotification and reports handler errors without closing', async () => {
    const seen: string[] = []
    const errors: unknown[] = []
    const { client, fromPeer } = pair({ onNotification: (method) => { seen.push(method); if (method === 'bad') throw new Error('boom') }, onHandlerError: (error) => { errors.push(error) } })
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {} })}\n`)
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'bad' })}\n`)
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    assert.deepEqual(seen, ['session/update', 'bad'])
    assert.equal(errors.length, 1)
    assert.equal(client.isClosed, false)
    assert.equal(client.badFrameCount, 0, 'a handler error is not a bad frame')
    client.close()
  })

  it('F6a: counts bad frames, resets on a good one, and closes after the consecutive cap', async () => {
    const bad: string[] = []
    let closed: Error | undefined
    const { client, toPeer, fromPeer } = pair({ maxConsecutiveBadFrames: 3, onBadFrame: (error) => { bad.push(error.message) }, onClose: (error) => { closed = error } })
    const written = lines(toPeer)
    const pending = client.request('session/prompt', {})
    await nextLine(written)
    fromPeer.write('not json\n{"jsonrpc":"1.0"}\n')
    await new Promise((resolve) => { setTimeout(resolve, 10) })
    assert.equal(bad.length, 2)
    // A good frame (a notification) resets the streak.
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {} })}\n`)
    await new Promise((resolve) => { setTimeout(resolve, 10) })
    // A response to an unknown id and an envelope without method / id are bad frames too (F6a streak continues).
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', id: 999, result: {} })}\n`)
    fromPeer.write('garbage\n')
    await new Promise((resolve) => { setTimeout(resolve, 10) })
    assert.equal(client.isClosed, false)
    assert.equal(bad.length, 4)
    fromPeer.write('{"jsonrpc":"2.0"}\n')
    await client.whenClosed()
    assert.equal(bad.length, 5)
    assert.match(closed?.message ?? '', /3 consecutive bad frames/u)
    await assert.rejects(pending, (error: unknown) => error instanceof ConnectionClosed && /consecutive bad frames/u.test(error.message))
  })

  it('bounds in-flight requests', async () => {
    const { client, toPeer } = pair({ maxPending: 2 })
    const written = lines(toPeer)
    void client.request('a', {}).catch(() => undefined)
    void client.request('b', {}).catch(() => undefined)
    await assert.rejects(client.request('c', {}), (error: unknown) => error instanceof ConnectionClosed && /in-flight/u.test(error.message))
    client.close()
    assert.ok(written.length <= 2)
  })

  it('an aborted request is removed from the pending table', async () => {
    const { client } = pair()
    const controller = new AbortController()
    const pending = client.request('a', {}, controller.signal)
    await new Promise((resolve) => { setTimeout(resolve, 10) })
    assert.equal(client.pendingCount, 1)
    controller.abort()
    await assert.rejects(pending, (error: unknown) => error instanceof ConnectionClosed && /aborted/u.test(error.message))
    assert.equal(client.pendingCount, 0)
    client.close()
  })

  it('a peer request waiting for its answer never holds the read loop: later frames are dispatched meanwhile', async () => {
    const notes: string[] = []
    const decide = Promise.withResolvers<{ outcome: { outcome: 'selected'; optionId: string } }>()
    const asked: string[] = []
    const { client, toPeer, fromPeer } = pair({
      onNotification: (method) => { notes.push(method) },
      onRequest: (method, params) => {
        asked.push((params as { toolCall: { toolCallId: string } }).toolCall.toolCallId)
        return method === 'session/request_permission' ? decide.promise : { ok: true }
      },
    })
    const written = lines(toPeer)
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'perm-1', method: 'session/request_permission', params: { toolCall: { toolCallId: 'call-1' } } })}\n`)
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk' } } })}\n`)
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'perm-2', method: 'session/request_permission', params: { toolCall: { toolCallId: 'call-2' } } })}\n`)
    fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'session/set_mode', params: {} })}\n`)
    // The permission requests are still unanswered (nobody decided), yet everything behind them flowed.
    const mode = JSON.parse(await nextLine(written)) as { id: number; result: unknown }
    assert.equal(mode.id, 3)
    assert.deepEqual(asked, ['call-1', 'call-2'])
    assert.deepEqual(notes, ['session/update'])
    assert.equal(written.length, 1, 'no answer is written before the human decides')
    decide.resolve({ outcome: { outcome: 'selected', optionId: 'opt-allow' } })
    const first = JSON.parse(await nextLine(written, 2)) as { id: string }
    const second = JSON.parse(await nextLine(written, 3)) as { id: string }
    assert.deepEqual([first.id, second.id].sort(), ['perm-1', 'perm-2'])
    client.close()
  })

  it('bounds concurrent peer requests like its own in-flight ones (a surplus is answered -32603 at once)', async () => {
    const { client, toPeer, fromPeer } = pair({ maxPending: 2, onRequest: () => new Promise(() => undefined) })
    const written = lines(toPeer)
    for (const id of ['a', 'b', 'c']) fromPeer.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'session/request_permission', params: {} })}\n`)
    const refused = JSON.parse(await nextLine(written)) as { id: string; error: { code: number; message: string } }
    assert.equal(refused.id, 'c')
    assert.equal(refused.error.code, -32603)
    assert.match(refused.error.message, /too many concurrent peer requests/u)
    client.close()
  })
})

it('a malformed RPC error settles its request even after removal from pending', async () => {
  const { client, fromPeer } = pair()
  const result = client.request('initialize', {})
  fromPeer.write(JSON.stringify({ jsonrpc: '2.0', id: 1, error: 'bad' }) + '\n')
  await assert.rejects(result, /malformed error response/)
  assert.equal(client.pendingCount, 0)
  client.close()
})
