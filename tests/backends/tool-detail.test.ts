/**
 * Design 008 S2 · `host/backends/tool-detail.ts`: the stream-json worker card's line rules move out unchanged
 * (workerProgressLines still gets the same text), and the turn activity ring's line is cut by grapheme.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { cutByGrapheme, progressLine, toolDetailOf, toolLineOf } from '../../host/backends/tool-detail.ts'
import { workerProgressLines } from '../../host/backends/claude-stream-json/index.ts'

const identity = (text: string): string => text

describe('tool-detail (design 008 K8)', () => {
  it('progressLine keeps the worker card text: invisible characters removed, breaks folded, an ellipsis cut', () => {
    assert.equal(progressLine('a\u200bb\u202e\u0000c', 20), 'abc')
    assert.equal(progressLine('  one\n\ttwo  ', 20), 'one two')
    assert.equal(progressLine('abcdefg', 5), 'abcd…')
    assert.equal(progressLine('abcdefg', 1), 'a…', 'the pre-existing cut keeps one unit before the ellipsis')
    assert.equal(progressLine(42, 20), '')
    assert.equal(progressLine('   ', 20), '')
    assert.deepEqual(
      workerProgressLines({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/wt/a\u200bb' } }, { type: 'tool_use', name: 'Bash', input: { command: 'pnpm\ntypecheck' } }, { type: 'tool_use', name: 'Grep', input: { query: 'x' } }, { type: 'tool_use', name: 'Mcp', input: 'not an object' }] } }),
      ['tool: Read · /wt/ab', 'tool: Bash · pnpm typecheck', 'tool: Grep', 'tool: Mcp'],
    )
  })

  it('toolDetailOf reads the first recognisable field, redacts whole, then flattens, then cuts by grapheme', () => {
    assert.equal(toolDetailOf({ path: '/p', pattern: 'x' }, 20, identity), '/p')
    assert.equal(toolDetailOf({ command: '   ' }, 20, identity), '', 'blank is absent')
    assert.equal(toolDetailOf({ command: 'sk-secret-sk-secret-again' }, 13, (text) => text.split('sk-secret').join('[t]')), '[t]-[t]-again', 'exactly the budget')
    assert.equal(toolDetailOf({ command: '🔧'.repeat(50) }, 7, identity), '🔧🔧🔧', '3 glyphs = 6 units, a 4th would not fit')
    assert.equal(toolDetailOf({ command: 'ab🔧' }, 2, identity), 'ab')
  })

  it('cutByGrapheme never leaves a lone surrogate and leaves short text alone', () => {
    assert.equal(cutByGrapheme('a🔧b', 2), 'a')
    assert.equal(cutByGrapheme('a🔧b', 3), 'a🔧')
    assert.equal(cutByGrapheme('a🔧b', 99), 'a🔧b')
    assert.equal(cutByGrapheme('🔧', 1), '')
    assert.equal(cutByGrapheme('e\u0301z', 1), '')
    assert.equal(cutByGrapheme('e\u0301z', 2), 'e\u0301')
  })

  it('toolLineOf: the detail gets what the prefix leaves; empty detail → no separator; a long name is cut itself', () => {
    assert.equal(toolLineOf('Read', 'src/app.ts', 120), 'tool: Read · src/app.ts')
    assert.equal(toolLineOf('Read', '', 120), 'tool: Read')
    assert.equal(toolLineOf('Bash', '🔧'.repeat(100), 120), `tool: Bash · ${'🔧'.repeat(53)}`, 'budget 120 − 13 = 107 units → 53 emoji (106)')
    assert.equal(toolLineOf('n'.repeat(200), 'tail', 20), 'tool: '.concat('n'.repeat(14)))
    assert.equal(toolLineOf('Read', 'x'.repeat(100), 10), 'tool: Read', 'no room for a separator: the name alone')
    assert.equal(toolLineOf('Read', 'x'.repeat(100), 12), 'tool: Read', 'room for the separator only: still the name alone')
    assert.equal(toolLineOf('n'.repeat(110), 'tail', 120), `tool: ${'n'.repeat(110)} · t`, '1 unit left for the detail')
    assert.equal(toolLineOf('n'.repeat(118), 'tail', 120), 'tool: '.concat('n'.repeat(114)), 'a name over the whole budget is cut itself')
  })

  it('toolLineOf flattens the name like the detail (N4 / F5): a bidi override or a zero-width character goes, breaks fold, an invisible-only name reads `other`', () => {
    assert.equal(toolLineOf('Re\u202ead', 'x', 120), 'tool: Read · x')
    assert.equal(toolLineOf('Bash\n  rm\t-rf', 'x', 120), 'tool: Bash rm -rf · x', 'a line break in an ACP title never makes a second line')
    assert.equal(toolLineOf('Re\u200bad\u0000', 'x', 120), 'tool: Read · x')
    assert.equal(toolLineOf(' \u202e ', 'x', 120), 'tool: other · x', 'a name that is invisible only still names something')
    assert.equal(toolLineOf('', '', 120), 'tool: other')
    assert.equal(toolLineOf('Re\u202ead', 'x', 10), 'tool: Read', 'the flattened name is what the detail budget is counted from')
  })
})
