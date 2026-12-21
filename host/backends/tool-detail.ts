/**
 * The recognisable detail of a tool input and the one-line text rules shared by the stream-json worker card
 * (design 3.5) and the turn activity ring (design 008 K8). Order is fixed: redact → strip invisible → cut.
 * Redacting after the cut would leave a token's head in the line: the redactor replaces whole tokens only.
 */
import { isRecord, stripInvisible } from './process.ts'

/** The fields of a tool input a human recognises on a progress card (the command, the file…), in reading order. */
const DETAIL_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'description'] as const

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * `text` cut to at most `maxCodeUnits` UTF-16 code units on a grapheme boundary, so a line never ends in a lone
 * surrogate or half a combined glyph. The text must be a single line already: a grapheme never spans a break.
 */
export function cutByGrapheme(text: string, maxCodeUnits: number): string {
  if (text.length <= maxCodeUnits) return text
  let out = ''
  for (const { segment } of graphemes.segment(text)) {
    if (out.length + segment.length > maxCodeUnits) break
    out += segment
  }
  return out
}

/** Invisible characters removed, line breaks folded, ends trimmed — the flat form every card line is cut from. */
function flatLine(text: string): string {
  return stripInvisible(text).replace(/\s+/gu, ' ').trim()
}

/** One line of progress text: invisible characters removed, line breaks folded, cut with an ellipsis (a card step is read as one line). */
export function progressLine(text: unknown, maxCodeUnits: number): string {
  const flat = typeof text === 'string' ? flatLine(text) : ''
  return flat.length <= maxCodeUnits ? flat : `${flat.slice(0, Math.max(1, maxCodeUnits - 1))}…`
}

/**
 * The field of a tool input a human recognises, redacted first (the caller's whole-token replace), then flattened,
 * then cut by grapheme into `maxCodeUnits`. The worker card's redaction stays where it was (after the cut, an
 * existing issue, design 008 F5): it passes an identity `redact` and keeps its behaviour.
 */
export function toolDetailOf(input: unknown, maxCodeUnits: number, redact: (text: string) => string): string {
  if (!isRecord(input)) return ''
  for (const key of DETAIL_KEYS) {
    const value = input[key]
    if (typeof value === 'string' && value.trim().length > 0) return cutByGrapheme(flatLine(redact(value)), maxCodeUnits)
  }
  return ''
}

/**
 * `tool: <name> · <detail>`, or `tool: <name>` when the detail is empty or the prefix leaves it no room, cut as one
 * line by grapheme into `maxCodeUnits`: the detail gets exactly what the prefix and the separator leave, so only
 * a name longer than the whole budget is cut. The name is flattened here too (N4 / F5): it is agent-authored
 * text on every adapter (an ACP `title`), so a line break or a bidi override in it must not reach the room.
 */
export function toolLineOf(name: string, detail: string, maxCodeUnits: number): string {
  const flat = flatLine(name)
  const prefix = `tool: ${flat.length > 0 ? flat : 'other'}`
  const kept = cutByGrapheme(detail, maxCodeUnits - prefix.length - 3)
  return kept.length === 0 ? cutByGrapheme(prefix, maxCodeUnits) : `${prefix} · ${kept}`
}
