/**
 * client/shell/widths: the three columns' drag rules. A pane collapses only past a pull, reopens past
 * a smaller one, never takes the chat's minimum width away, survives a reload, and a narrow frame
 * shrinks the panes without collapsing them or forgetting the preferred widths.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CENTER_MIN, COLLAPSE_PULL, DEFAULT_WIDTHS, EDGE, EXPAND_PULL, PANE_MAX, RAIL_DEFAULT, RAIL_MIN, RIGHT_DEFAULT, RIGHT_MIN, WIDTHS_STORAGE_KEY,
  clampWidths, columnWidth, dragPane, loadWidths, maxOf, saveWidths, solveWidths,
  type PaneWidths, type WidthStorage,
} from '../../client/shell/widths.ts'

const WIDE = 1600
const custom: PaneWidths = { rail: 320, right: 420 }

function memoryStorage(initial: string | null = null): WidthStorage & { readonly data: Map<string, string> } {
  const data = new Map<string, string>()
  if (initial !== null) data.set(WIDTHS_STORAGE_KEY, initial)
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value) } }
}

test('clampWidths: garbage, missing and non-finite panes fall back to the defaults; 0 stays collapsed and other widths are rounded and floored', () => {
  assert.equal(clampWidths(null), DEFAULT_WIDTHS)
  assert.equal(clampWidths('wide'), DEFAULT_WIDTHS)
  assert.equal(clampWidths({}), DEFAULT_WIDTHS)
  assert.equal(clampWidths({ rail: RAIL_DEFAULT, right: RIGHT_DEFAULT }), DEFAULT_WIDTHS)
  assert.deepEqual(clampWidths({ rail: 0, right: 'x' }), { rail: 0, right: RIGHT_DEFAULT })
  assert.deepEqual(clampWidths({ rail: 100.6, right: Number.NaN }), { rail: RAIL_MIN, right: RIGHT_DEFAULT })
  assert.deepEqual(clampWidths({ rail: 9_999, right: -40 }), { rail: PANE_MAX, right: RIGHT_DEFAULT })
})

test('columnWidth: a collapsed pane keeps the edge strip', () => {
  assert.equal(columnWidth(0), EDGE)
  assert.equal(columnWidth(250), 250)
})

test('dragPane: a drag resizes within [min, max], and overshooting the minimum leaves the pane at the minimum', () => {
  const max = maxOf(custom, WIDE, 'rail')
  assert.equal(dragPane(custom.rail, +40, 'rail', max), 360)
  assert.equal(dragPane(custom.rail, -140, 'rail', max), RAIL_MIN)
  assert.equal(dragPane(custom.rail, +9_999, 'rail', max), max)
  assert.equal(dragPane(RIGHT_MIN, -1, 'right', 900), RIGHT_MIN, 'one px past the minimum does not collapse')
})

test('dragPane: a pane collapses only once the drag passes min - COLLAPSE_PULL', () => {
  assert.equal(dragPane(320, RAIL_MIN - 320 - COLLAPSE_PULL + 1, 'rail', 900), RAIL_MIN)
  assert.equal(dragPane(320, RAIL_MIN - 320 - COLLAPSE_PULL, 'rail', 900), 0)
  assert.equal(dragPane(RAIL_MIN, -COLLAPSE_PULL, 'rail', 900), 0)
  assert.equal(dragPane(320, 0, 'rail', 900), 320, 'a drag that only widens never collapses')
})

test('dragPane: a collapsed pane ignores the first EXPAND_PULL px, then opens at min plus the rest', () => {
  assert.equal(dragPane(0, EXPAND_PULL, 'right', 900), 0)
  assert.equal(dragPane(0, -80, 'right', 900), 0, 'pushing further in keeps it collapsed')
  assert.equal(dragPane(0, EXPAND_PULL + 1, 'right', 900), RIGHT_MIN + 1)
  assert.equal(dragPane(0, EXPAND_PULL + 50, 'right', 900), RIGHT_MIN + 50)
})

test('maxOf: the other pane keeps its track and the chat keeps CENTER_MIN; a collapsed other pane only keeps the strip', () => {
  assert.equal(maxOf(custom, WIDE, 'rail'), WIDE - 420 - CENTER_MIN)
  assert.equal(maxOf(custom, WIDE, 'right'), WIDE - 320 - CENTER_MIN)
  assert.equal(maxOf({ rail: 0, right: 420 }, WIDE, 'right'), WIDE - EDGE - CENTER_MIN)
  assert.equal(maxOf(custom, WIDE * 10, 'rail'), PANE_MAX)
})

test('maxOf: on a frame too narrow for both minimums the pane minimum wins over the chat minimum', () => {
  assert.equal(maxOf({ rail: RAIL_MIN, right: RIGHT_MIN }, 500, 'rail'), RAIL_MIN)
  assert.equal(dragPane(320, -50, 'rail', maxOf(custom, 500, 'rail')), RAIL_MIN, 'so a drag stops at the minimum; only the collapse pull goes past it')
})

test('solveWidths: widths that fit are returned as the same object; a narrow frame shrinks the right pane first, then the rail, each down to its minimum', () => {
  assert.equal(solveWidths(custom, WIDE), custom)
  const rightShrunk = solveWidths(custom, 320 + 420 + CENTER_MIN - 100)
  assert.deepEqual(rightShrunk, { rail: 320, right: 320 })
  const bothShrunk = solveWidths(custom, RAIL_MIN + RIGHT_MIN + CENTER_MIN - 50)
  assert.deepEqual(bothShrunk, { rail: RAIL_MIN, right: RIGHT_MIN }, 'never below the minimums, never collapsed')
  assert.deepEqual(custom, { rail: 320, right: 420 }, 'the preferred widths are not rewritten')
})

test('solveWidths: a collapsed pane stays collapsed and its strip is what counts', () => {
  const collapsed: PaneWidths = { rail: 0, right: 500 }
  assert.equal(solveWidths(collapsed, EDGE + 500 + CENTER_MIN + 1), collapsed)
  assert.deepEqual(solveWidths(collapsed, EDGE + 500 + CENTER_MIN - 1), { rail: 0, right: 499 })
})

test('load / save: the widths survive a round trip, a collapsed pane included; unreadable or missing data gives the defaults', () => {
  const storage = memoryStorage()
  assert.equal(loadWidths(storage), DEFAULT_WIDTHS, 'nothing saved yet')
  saveWidths({ rail: 0, right: 480 }, storage)
  assert.deepEqual(loadWidths(storage), { rail: 0, right: 480 })
  assert.equal(loadWidths(memoryStorage('{oops')), DEFAULT_WIDTHS)
  assert.deepEqual(loadWidths(memoryStorage('{"rail":12}')), { rail: RAIL_MIN, right: RIGHT_DEFAULT }, 'a saved width is floored, a missing one defaulted')
  assert.equal(loadWidths(undefined), DEFAULT_WIDTHS, 'no storage at all')
})

test('save: a storage that throws (full or blocked) is not an error', () => {
  const throwing: WidthStorage = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') } }
  assert.doesNotThrow(() => { saveWidths(custom, throwing) })
})
