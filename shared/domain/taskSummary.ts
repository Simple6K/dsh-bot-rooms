/** The same UTF-16 limit the item writer enforces, without leaving a high surrogate. */
function prefix(text: string, max: number): string {
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/u, '')
}

export function firstNonEmptyLine(text: string, max: number): string {
  return prefix(text.trimStart().split(/[\r\n]/u, 1)[0]!.trimEnd(), max)
}

export function soulFirstParagraph(soul: string, max: number): string {
  return prefix(soul.trim().split(/\r?\n[^\S\r\n]*\r?\n/u, 1)[0]!.trimEnd(), max)
}

export function clipBytes(text: string, maxBytes: number): string {
  const bytes = new Uint8Array(maxBytes)
  const { read } = new TextEncoder().encodeInto(text, bytes)
  return text.slice(0, read)
}

export type TaskSplit = { botId: string; isTask: true; title: string; description: string }
type Decision = TaskSplit | { botId: string; isTask: false }
type Result = { ok: true; perBot: Decision[] } | {
  ok: false
  reason: 'notJson' | 'notArray' | 'badEntry' | 'unknownBot' | 'missingBot' | 'duplicateBot' | 'badTitle' | 'badDescription'
}

/** Validate the whole response before any non-task decision can remove an item. */
export function parseTaskSummary(raw: string, audience: readonly string[],
  limits: { itemTitleMax: number; itemDescriptionMax: number }): Result {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(raw.trim())
  let entries: unknown
  try { entries = JSON.parse(fenced?.[1] ?? raw) } catch { return { ok: false, reason: 'notJson' } }
  if (!Array.isArray(entries)) return { ok: false, reason: 'notArray' }
  const found = new Map<string, Decision>()
  for (const entry of entries) {
    if (typeof entry?.botId !== 'string' || typeof entry.isTask !== 'boolean') return { ok: false, reason: 'badEntry' }
    const { botId, isTask, title, description } = entry
    if (!audience.includes(botId)) return { ok: false, reason: 'unknownBot' }
    if (found.has(botId)) return { ok: false, reason: 'duplicateBot' }
    if (!isTask) {
      found.set(botId, { botId, isTask: false })
      continue
    }
    if (typeof title !== 'string' || !title.trim() || title.length > limits.itemTitleMax) return { ok: false, reason: 'badTitle' }
    if (typeof description !== 'string' || description.length > limits.itemDescriptionMax) return { ok: false, reason: 'badDescription' }
    found.set(botId, { botId, isTask: true, title: title.trim(), description: description.trim() })
  }
  if (found.size !== audience.length) return { ok: false, reason: 'missingBot' }
  return { ok: true, perBot: audience.map(id => found.get(id)!) }
}
