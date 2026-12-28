import { askText } from '../../shared/domain/items.ts'
import type { Question } from '../../shared/domain/types.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { isRecord, stripInvisible } from './process.ts'

export const ASK_CARD_MAX_BYTES = 48 * 1024

/** One string field of the request, invisible characters removed, cut to `max` code units with an ellipsis (a card is read by a human, not parsed). */
function cut(text: unknown, max: number): string {
  const value = typeof text === 'string' ? stripInvisible(text).trim() : ''
  return value.length <= max ? value : `${value.slice(0, Math.max(1, max - 1))}…`
}

/**
 * `AskUserQuestion` input → the card's questions (`question` → prompt, `header`, `options[].label` / `.description`,
 * `multiSelect`; `AskUserQuestionTool.tsx:41-67`), or undefined when the shape is not one we can show. Labels are cut to
 * `itemTitleMax`, the prompt to `itemTextMax`; the `answers` keys use the *cut* prompt, which is what the card shows.
 * The whole card is then held to `askCardMaxBytes` (UTF-8, counted the way the room's post guard counts it — the card's
 * questions as JSON plus the post text built from them): a card that reached the room must also fit a post (`postBytesMax`),
 * so past the budget the option descriptions go first, then every remaining text is cut until it fits.
 */
export function askQuestionsOf(input: unknown, askCardMaxBytes: number = ASK_CARD_MAX_BYTES): { readonly title: string; readonly questions: readonly Question[] } | undefined {
  if (!isRecord(input) || !Array.isArray(input.questions) || input.questions.length === 0 || input.questions.length > LIMITS.askQuestionsMax) return undefined
  const questions: Question[] = []
  for (const raw of input.questions) {
    if (!isRecord(raw) || !Array.isArray(raw.options) || raw.options.length === 0 || raw.options.length > LIMITS.askOptionsMax) return undefined
    const prompt = cut(raw.question, LIMITS.itemTextMax)
    if (prompt.length === 0) return undefined
    const labels: string[] = []
    const descriptions: string[] = []
    let described = false
    for (const option of raw.options) {
      if (!isRecord(option)) return undefined
      const label = cut(option.label, LIMITS.itemTitleMax)
      if (label.length === 0) return undefined
      labels.push(label)
      const description = cut(option.description, LIMITS.itemTextMax)
      descriptions.push(description)
      described ||= description.length > 0
    }
    const header = cut(raw.header, LIMITS.itemTitleMax)
    questions.push({
      prompt, options: labels, ...(raw.multiSelect === true ? { multi: true } : {}),
      ...(described ? { descriptions } : {}), ...(header.length === 0 ? {} : { header }),
    })
  }
  const headers = questions.flatMap((question) => (question.header === undefined ? [] : [question.header]))
  const title = cut(headers.join(' / '), LIMITS.itemTitleMax) || 'AskUserQuestion'
  // The title is on the post twice too (its text and the card).
  return { title, questions: fitCard(questions, askCardMaxBytes - 2 * Buffer.byteLength(title, 'utf8'), (list) => cardBytes(title, list)) }
}

/** The bytes the card costs a post: the questions as the card's JSON plus the post text `askText` builds from them. */
function cardBytes(title: string, questions: readonly Question[]): number {
  // The room writes `multi: q.multi, recommended: q.recommended` (an undefined one drops out of the JSON) — same normalisation here.
  const stored = questions.map((question) => ({ prompt: question.prompt, options: [...question.options], multi: question.multi, recommended: question.recommended, ...(question.descriptions === undefined ? {} : { descriptions: [...question.descriptions] }), ...(question.header === undefined ? {} : { header: question.header }) }))
  return Buffer.byteLength(JSON.stringify(stored), 'utf8') + Buffer.byteLength(askText(title, stored), 'utf8')
}

/** Descriptions go first; if the card is still too large, every prompt / header / label is cut, halving the share until it fits (bounded passes). */
function fitCard(questions: readonly Question[], budget: number, bytes: (list: readonly Question[]) => number): Question[] {
  if (bytes(questions) <= budget) return [...questions]
  const bare = questions.map(({ descriptions: _descriptions, ...question }) => question)
  if (bytes(bare) <= budget) return bare
  let part = (text: string): string => text
  // Five halvings of the longest text bring any card under the budget; the ellipsis keeps one code unit of every text.
  for (let pass = 0; pass < 5 && bytes(shrunk(bare, part)) > budget; pass += 1) {
    const share = Math.floor(budget / Math.max(1, bare.reduce((count, question) => count + 2 + question.options.length, 0)) / 2 ** (pass + 1))
    part = (text: string): string => (text.length <= share ? text : `${text.slice(0, Math.max(1, share - 1))}…`)
  }
  return shrunk(bare, part)
}

function shrunk(questions: readonly Question[], part: (text: string) => string): Question[] {
  return questions.map((question) => ({
    prompt: part(question.prompt), options: question.options.map(part),
    ...(question.multi === true ? { multi: true } : {}), ...(question.header === undefined ? {} : { header: part(question.header) }),
  }))
}

