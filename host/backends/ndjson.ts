/**
 * Bounded NDJSON line reader for a child's piped stdout (`backends/claude-stream-json`): one
 * frame per line, decoded as UTF-8 across chunk boundaries, every line ≤ `maxLineBytes` and at
 * most `maxLines` lines per stream. An oversize line is reported once (`oversize`) and skipped up
 * to its newline; a line past the cap is never handed out. The caller classifies a bad line —
 * this reader only bounds the input.
 */
import type { Readable } from 'node:stream'

export interface NdjsonLine {
  /** Empty for an oversize line (its bytes were dropped). */
  readonly text: string
  readonly oversize: boolean
}

export interface NdjsonReaderOptions {
  readonly maxLineBytes: number
  readonly maxLines: number
  /** Return `false` to stop reading; the rest of the stream is left to the caller. */
  readonly onLine: (line: NdjsonLine) => boolean | void | Promise<boolean | void>
  /**
   * Observability of the bound itself: called after every chunk with the code units held for the
   * unfinished line. A hostile child that never writes a newline must not move this past
   * `maxLineBytes` (plus one chunk) — a test reads it to prove the dropped line is really dropped.
   */
  readonly onBuffered?: ((codeUnits: number) => void) | undefined
}

export interface NdjsonReadResult {
  /** Lines handed to `onLine`. */
  readonly lines: number
  /** The line cap was reached: a further line was not handed out. */
  readonly truncated: boolean
}

export async function readNdjson(stream: Readable, options: NdjsonReaderOptions): Promise<NdjsonReadResult> {
  const decoder = new TextDecoder()
  const max = options.maxLineBytes
  let buffer = ''
  let skipping = false
  let lines = 0
  let truncated = false
  const emit = async (text: string, oversize: boolean): Promise<boolean> => {
    if (lines >= options.maxLines) {
      truncated = true
      return false
    }
    lines += 1
    return (await options.onLine({ text, oversize })) !== false
  }
  const consume = async (final: boolean): Promise<boolean> => {
    for (;;) {
      const newline = buffer.indexOf('\n')
      if (newline === -1) break
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (skipping) {
        // The dropped oversize line ends here; the next line is a fresh frame.
        skipping = false
      } else if (line.length > max) {
        if (!await emit('', true)) return false
      } else if (!await emit(line, false)) {
        return false
      }
    }
    if (skipping) {
      // Still inside the dropped line: its bytes are worth nothing to us, so they go now. Keeping
      // them until the newline is exactly what a child that never writes one would exploit.
      buffer = ''
      return true
    }
    if (buffer.length > max) {
      // The unfinished line already exceeds the cap: count it once and drop its bytes.
      skipping = true
      buffer = ''
      return emit('', true)
    }
    if (final && buffer.length > 0) {
      const tail = buffer
      buffer = ''
      return emit(tail, false)
    }
    return true
  }
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk as Buffer, { stream: true })
    const keepGoing = await consume(false)
    options.onBuffered?.(buffer.length)
    if (!keepGoing) return { lines, truncated }
  }
  buffer += decoder.decode()
  await consume(true)
  return { lines, truncated }
}
