/**
 * Column widths of the main panel: how far the two side panes may be dragged, when a drag collapses
 * one, and what survives a reload. Pure maths (tested without a DOM); `0` is a collapsed pane, for
 * which the shell draws the `EDGE` strip instead of the pane.
 */
export const WIDTHS_STORAGE_KEY = 'dsh-bot-rooms.layout.v1'
export const RAIL_DEFAULT = 250
export const RIGHT_DEFAULT = 300
export const RAIL_MIN = 180
export const RIGHT_MIN = 220
/** Chat width the two panes leave while the frame is wide enough to keep it. */
export const CENTER_MIN = 360
/** The strip drawn in place of a collapsed pane. */
export const EDGE = 24
/** A pane collapses only once its handle is dragged this far past its minimum. */
export const COLLAPSE_PULL = 48
/** A collapsed pane reopens once its handle is pulled this far out. */
export const EXPAND_PULL = 16
/** Pixels per arrow-key press on a separator. */
export const KEY_STEP = 16
/** Upper bound of a stored or dragged width, whatever the frame. */
export const PANE_MAX = 1600

export interface PaneWidths {
  /** Left rail; 0 = collapsed. */
  readonly rail: number
  /** Right column; 0 = collapsed. */
  readonly right: number
}
export type PaneSide = keyof PaneWidths

export const DEFAULT_WIDTHS: PaneWidths = Object.freeze({ rail: RAIL_DEFAULT, right: RIGHT_DEFAULT })

const MIN_OF: Record<PaneSide, number> = { rail: RAIL_MIN, right: RIGHT_MIN }
const DEFAULT_OF: Record<PaneSide, number> = { rail: RAIL_DEFAULT, right: RIGHT_DEFAULT }

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

/** The grid track a pane takes: a collapsed pane keeps the edge strip. */
export function columnWidth(pane: number): number {
  return pane === 0 ? EDGE : pane
}

/** Validates what `loadWidths` read: a non-number falls back to the default, 0 stays collapsed. */
export function clampWidths(saved: unknown): PaneWidths {
  if (typeof saved !== 'object' || saved === null) return DEFAULT_WIDTHS
  const record = saved as Record<string, unknown>
  const rail = paneWidth(record.rail, 'rail')
  const right = paneWidth(record.right, 'right')
  return rail === RAIL_DEFAULT && right === RIGHT_DEFAULT ? DEFAULT_WIDTHS : { rail, right }
}

function paneWidth(value: unknown, side: PaneSide): number {
  if (value === 0) return 0
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return DEFAULT_OF[side]
  return clamp(Math.round(value), MIN_OF[side], PANE_MAX)
}

/**
 * One pane's new width under a drag. `wider` is how many px the pointer moved toward making the pane
 * wider, counted from the drag start (negative = narrower). A collapsed pane ignores the first
 * `EXPAND_PULL` px; an open pane collapses only past `min - COLLAPSE_PULL`, so a drag that merely
 * overshoots the minimum leaves it at the minimum.
 */
export function dragPane(start: number, wider: number, side: PaneSide, max: number): number {
  const min = MIN_OF[side]
  if (start === 0) return wider <= EXPAND_PULL ? 0 : clamp(min + wider - EXPAND_PULL, min, max)
  if (wider < 0 && start + wider <= min - COLLAPSE_PULL) return 0
  return clamp(start + wider, min, max)
}

/** The pane's floor: an open pane is never narrower, a collapsed one reopens at it. */
export function minOf(side: PaneSide): number {
  return MIN_OF[side]
}

/**
 * How wide a pane may be dragged at this frame: the other pane keeps its track and the chat keeps
 * `CENTER_MIN`. On a frame too narrow for that the pane's minimum wins (the chat track shrinks instead).
 */
export function maxOf(widths: PaneWidths, frame: number, side: PaneSide): number {
  const other = columnWidth(side === 'rail' ? widths.right : widths.rail)
  return clamp(frame - other - CENTER_MIN, MIN_OF[side], PANE_MAX)
}

/**
 * The widths a frame can show: when both panes no longer fit, the right pane gives first, then the
 * rail, each down to its minimum. A narrow frame never collapses a pane (that is the person's act),
 * and the preferred widths are not rewritten, so widening the frame brings them back.
 */
export function solveWidths(widths: PaneWidths, frame: number): PaneWidths {
  const overflow = (): number => columnWidth(widths.rail) + columnWidth(widths.right) + CENTER_MIN - frame
  let right = widths.right
  if (right > 0) right = Math.max(RIGHT_MIN, right - Math.max(0, overflow()))
  let rail = widths.rail
  if (rail > 0) rail = Math.max(RAIL_MIN, rail - Math.max(0, columnWidth(rail) + columnWidth(right) + CENTER_MIN - frame))
  return rail === widths.rail && right === widths.right ? widths : { rail, right }
}

/** The part of `Storage` the widths need, so a test can pass a plain object. */
export interface WidthStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** `window.localStorage`, or undefined where a sandboxed page has none. */
export function browserStorage(): WidthStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

export function loadWidths(storage: WidthStorage | undefined): PaneWidths {
  if (storage === undefined) return DEFAULT_WIDTHS
  try {
    return clampWidths(JSON.parse(storage.getItem(WIDTHS_STORAGE_KEY) ?? 'null'))
  } catch {
    // Unreadable JSON: the defaults, as on a first run.
    return DEFAULT_WIDTHS
  }
}

export function saveWidths(widths: PaneWidths, storage: WidthStorage | undefined): void {
  try {
    storage?.setItem(WIDTHS_STORAGE_KEY, JSON.stringify(widths))
  } catch {
    // A full or blocked storage keeps the widths for this page only.
  }
}
