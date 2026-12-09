/**
 * Single ring buffer feeding one cursor per SSE connection (design 4.4, F20, F30).
 * Event ids are `<epoch>:<seq>`; the epoch is a random per-process string so a restarted host
 * never hands a stale cursor a "continuous" stream. Publishing never throws.
 */
import { randomBytes } from 'node:crypto'
import { EVENT_BUS_RING } from '../../shared/protocol/constants.ts'
import { parseEventId, type SseEventDto } from '../../shared/protocol/events.ts'

/** Any SSE event before the bus stamps `epoch` / `seq`. */
type WithoutId<T> = T extends unknown ? Omit<T, 'epoch' | 'seq'> : never
export type RingInput = WithoutId<SseEventDto>

export type ResyncReason = 'no-id' | 'bad-id' | 'epoch' | 'behind' | 'ahead'

export type CursorVerdict =
  | { readonly kind: 'ok'; readonly after: number }
  | { readonly kind: 'resync'; readonly reason: ResyncReason }

export interface CursorInput {
  readonly lastEventId: string | null | undefined
  readonly epoch: string
  /** Seq of the oldest retained event; 0 when the ring is empty. */
  readonly oldest: number
  /** Seq of the newest event; 0 when none was published yet. */
  readonly latest: number
}

/**
 * Decides whether a connection's `Last-Event-ID` can continue the stream (design 4.2): a
 * different epoch or a cursor older than the ring's oldest event means events were lost.
 * A cursor may point at `oldest - 1` (everything retained is still ahead of it).
 */
export function judgeCursor(input: CursorInput): CursorVerdict {
  const id = parseEventId(input.lastEventId)
  if (id === undefined) return { kind: 'resync', reason: input.lastEventId ? 'bad-id' : 'no-id' }
  if (id.epoch !== input.epoch) return { kind: 'resync', reason: 'epoch' }
  if (id.seq > input.latest) return { kind: 'resync', reason: 'ahead' }
  if (input.oldest > 0 && id.seq < input.oldest - 1) return { kind: 'resync', reason: 'behind' }
  return { kind: 'ok', after: id.seq }
}

export interface EventBusOptions {
  readonly epoch?: string | undefined
  readonly size?: number | undefined
  /** Receives observer faults (F30); the SSE layer answers with a resync on every connection. */
  readonly onFault?: ((error: unknown) => void) | undefined
}

export class EventBus {
  readonly epoch: string
  readonly size: number
  private readonly ring: Array<SseEventDto | undefined>
  private head = 0
  private latestSeq = 0
  private readonly listeners = new Set<(seq: number) => void>()
  private readonly faultListeners = new Set<(error: unknown) => void>()

  constructor(options: EventBusOptions = {}) {
    this.size = options.size ?? EVENT_BUS_RING
    if (!Number.isInteger(this.size) || this.size < 1) throw new Error(`EventBus: bad size ${String(this.size)}`)
    this.ring = new Array<SseEventDto | undefined>(this.size)
    this.epoch = options.epoch ?? randomBytes(8).toString('hex')
    if (options.onFault !== undefined) this.faultListeners.add(options.onFault)
  }

  /** Seq of the oldest retained event; 0 when nothing was published yet. */
  get oldest(): number {
    return this.latestSeq === 0 ? 0 : Math.max(1, this.latestSeq - this.size + 1)
  }

  get latest(): number {
    return this.latestSeq
  }

  get count(): number {
    return Math.min(this.latestSeq, this.size)
  }

  /** Stamps and stores one event, then notifies observers. Never throws; returns the seq or -1 on a fault. */
  publish(input: RingInput): number {
    let seq = -1
    try {
      seq = ++this.latestSeq
      this.ring[this.head] = { ...input, epoch: this.epoch, seq } as SseEventDto
      this.head = (this.head + 1) % this.size
      this.notify(seq)
    } catch (error) {
      this.fault(error)
      return -1
    }
    return seq
  }

  /** Events with `after < seq <= latest`, oldest first; at most `limit`. */
  drain(after: number, limit: number = this.size): SseEventDto[] {
    const from = Math.max(after + 1, this.oldest)
    const to = Math.min(this.latestSeq, from + limit - 1)
    const out: SseEventDto[] = []
    for (let seq = from; seq <= to; seq += 1) {
      const event = this.ring[this.indexOf(seq)]
      if (event !== undefined) out.push(event)
    }
    return out
  }

  /** Called with the seq of every published event; a throwing listener is a fault (F30). */
  subscribe(listener: (seq: number) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  onFault(listener: (error: unknown) => void): () => void {
    this.faultListeners.add(listener)
    return () => { this.faultListeners.delete(listener) }
  }

  /** Reports that an event could not be enqueued or delivered; never throws. */
  fault(error: unknown): void {
    for (const listener of [...this.faultListeners]) {
      try {
        listener(error)
      } catch (nested) {
        console.error(`bot-rooms.eventBus: fault listener failed: ${String(nested)}`)
      }
    }
  }

  private notify(seq: number): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(seq)
      } catch (error) {
        console.error(`bot-rooms.eventBus: listener failed at seq ${String(seq)}: ${String(error)}`)
        this.fault(error)
      }
    }
  }

  private indexOf(seq: number): number {
    return ((this.head - 1 - (this.latestSeq - seq)) % this.size + this.size) % this.size
  }
}
