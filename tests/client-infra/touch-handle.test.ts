/**
 * #6: the column divider's drag is written with Pointer Events (one code path for mouse, pen and touch): the handle
 * captures the pointer on down, `touch-action: none` keeps the browser from claiming the gesture for scrolling, and
 * every way a capture can end — up, cancel, lost — ends the drag. On coarse pointers the hit area is widened. Source
 * pins: the drag itself needs a real pointer; the touch round is on a real device (`VERIFICATION.md`「#6」).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const shell = readFileSync(new URL('../../client/shell/Shell.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../client/styles.css', import.meta.url), 'utf8')
const handle = shell.slice(shell.indexOf('const onPointerDown = '), shell.indexOf('const onKeyDown = '))
const jsx = shell.slice(shell.indexOf('data-bot-rooms-handle={props.side}'), shell.indexOf('onDoubleClick={props.onReset}'))

test('#6: the handle captures the pointer and ends the drag on up, cancel and lost capture; no mouse-only event handlers', () => {
  assert.match(handle, /event\.currentTarget\.setPointerCapture\(event\.pointerId\)/u)
  assert.match(handle, /if \(event\.currentTarget\.hasPointerCapture\(event\.pointerId\)\) event\.currentTarget\.releasePointerCapture\(event\.pointerId\)/u)
  for (const prop of ['onPointerDown={onPointerDown}', 'onPointerMove={onPointerMove}', 'onPointerUp={onPointerEnd}', 'onPointerCancel={onPointerEnd}', 'onLostPointerCapture={onPointerEnd}']) {
    assert.ok(jsx.includes(prop), prop)
  }
  assert.equal(/onMouseDown|onMouseUp|onMouseMove|onTouchStart|onTouchMove|onTouchEnd/u.test(shell), false, 'one Pointer Events path, no duplicated mouse / touch handlers')
  assert.match(handle, /if \(event\.button !== 0\) return/u, 'touch and pen primary contact report button 0, so they pass')
})

test('#6: the browser is kept off the gesture and the hit area widens on coarse pointers', () => {
  assert.match(css, /\.br-handle \{[^}]*touch-action: none;/u, 'the handle owns the gesture (no scroll / zoom while dragging)')
  assert.match(css, /@media \(pointer: coarse\) \{ \.br-handle \{ width: 28px; margin: 0 -14px; \} \.br-handle::after \{ left: 13px; \} \}/u, 'a 28 px hit area for a finger, the drawn line still centred')
  assert.match(css, /\.br-root\.br--dragging, \.br-root\.br--dragging \* \{ cursor: col-resize; user-select: none; \}/u)
})
