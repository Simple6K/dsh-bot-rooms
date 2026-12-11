/**
 * The bounded NDJSON reader shared by the CLI backends (`host/backends/ndjson.ts`): one frame per
 * line across chunk boundaries, the line and frame caps, and the one property a hostile or buggy
 * child attacks — a line that never ends must cost the host no more than `maxLineBytes` of memory.
 */
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { readNdjson, type NdjsonLine } from '../../host/backends/ndjson.ts'

/** The chunks as a piped stdout delivers them (Buffers). */
const buffers = (chunks: readonly string[]): Buffer[] => chunks.map((chunk) => Buffer.from(chunk, 'utf8'))

const read = async (chunks: readonly string[], options: { readonly maxLineBytes?: number; readonly maxLines?: number; readonly onBuffered?: (codeUnits: number) => void } = {}) => {
  const lines: NdjsonLine[] = []
  const result = await readNdjson(Readable.from(buffers(chunks)), {
    maxLineBytes: options.maxLineBytes ?? 64,
    maxLines: options.maxLines ?? 1_000,
    onLine: (line) => { lines.push(line) },
    ...(options.onBuffered === undefined ? {} : { onBuffered: options.onBuffered }),
  })
  return { ...result, lines }
}

describe('ndjson · bounded line reader', () => {
  it('joins chunks into lines, hands out the unterminated tail as the last line, and leaves an empty line to the caller', async () => {
    const { lines, truncated } = await read(['{"a":1}\n{"b"', ':2}\n\n', '{"c":3}'])
    assert.deepEqual(lines.map((line) => [line.text, line.oversize]), [['{"a":1}', false], ['{"b":2}', false], ['', false], ['{"c":3}', false]])
    assert.equal(truncated, false)
  })

  it('a line past maxLineBytes is reported once as oversize, its bytes are dropped, and the next line is a fresh frame', async () => {
    const { lines } = await read(['x'.repeat(100), 'y'.repeat(10), '\n{"ok":true}\n'], { maxLineBytes: 64 })
    assert.deepEqual(lines.map((line) => [line.text, line.oversize]), [['', true], ['{"ok":true}', false]])
  })

  it('a child that writes megabytes without a newline keeps the buffer bounded: the oversize line is counted once and its bytes are not held', async () => {
    const mib = 'a'.repeat(1024 * 1024)
    const maxLineBytes = 4 * 1024 * 1024
    const samples: number[] = []
    let oversizeAt = -1
    let oversizeLines = 0
    const { lines, truncated } = await readNdjson(Readable.from(Array.from({ length: 20 }, () => Buffer.from(mib, 'utf8'))), {
      maxLineBytes, maxLines: 1_000,
      onLine: (line) => { if (line.oversize) { oversizeAt = samples.length; oversizeLines += 1 } },
      onBuffered: (codeUnits) => { samples.push(codeUnits) },
    })
    assert.equal(lines, 1)
    assert.equal(truncated, false)
    // The 5th chunk crosses the cap: 4 samples (1–4 MiB) were taken before the line is reported, during that chunk's consume.
    assert.equal(oversizeAt, 4, 'the oversize line is counted exactly once, when the cap is crossed')
    assert.equal(oversizeLines, 1)
    // Before the cap: the line is still a candidate, so at most the cap is held; from the crossing chunk on: nothing.
    assert.ok(samples.slice(0, oversizeAt).every((sample) => sample <= maxLineBytes), 'never more than the cap is held')
    assert.ok(samples.slice(oversizeAt).length === 16 && samples.slice(oversizeAt).every((sample) => sample === 0), `the dropped line's bytes are not held: ${samples.join(',')}`)
  })

  it('the frame cap stops reading and reports truncated', async () => {
    const { lines, truncated } = await read(['1\n2\n3\n'], { maxLines: 2 })
    assert.deepEqual(lines.map((line) => line.text), ['1', '2'])
    assert.equal(truncated, true)
  })
})
