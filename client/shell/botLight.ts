/**
 * BotLight (design 4.3 "BotLight 映射", priority left to right): waiting (an approval or question
 * card of the bot waits for a person) > workerRunning (a dispatch of the bot is `running`, by the
 * selected room) > thinking (a reserved / delivered turn) > error > idle. Pure, so the rail's bot row
 * and the Bots tab's summary dot share one answer.
 */
import type { TurnBoardEntryDto } from '../../shared/protocol/dto.ts'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import { selectWorkerRunning } from '../store/reducer.ts'
import type { ClientState } from '../store/state.ts'

export type Light = 'waiting' | 'workerRunning' | 'thinking' | 'error' | 'idle'

/* StateDot supplies the dot shapes; styles.css restores the room palette per light (violet / amber / blue / red / grey). */
export const LIGHT_STATE: Record<Light, StateDotState> = {
  waiting: 'warning',
  workerRunning: 'done',
  thinking: 'ongoing',
  error: 'error',
  idle: 'idle',
}

const RANK: Record<Light, number> = { waiting: 0, workerRunning: 1, thinking: 2, error: 3, idle: 4 }

function botWaits(state: ClientState, botId: string): boolean {
  for (const posts of state.posts.values()) {
    for (const post of posts) {
      if (post.author.kind !== 'bot' || post.author.botId !== botId || post.card === undefined) continue
      if ((post.card.type === 'approval' && post.card.state === 'pending') || (post.card.type === 'question' && post.card.state === 'open')) return true
    }
  }
  return false
}

export function botLight(state: ClientState, botId: string): Light {
  if (botWaits(state, botId)) return 'waiting'
  if (selectWorkerRunning(state, botId)) return 'workerRunning'
  let thinking = false
  // `error` is the bot's newest turn, not any earlier one: a bot that failed once and then answered is
  // not in error (seen in acceptance: the light stayed red after a recovery). `since` cannot order them
  // (every entry of a snapshot carries the same clock); `updatedAt` can.
  let latest: TurnBoardEntryDto | undefined
  for (const entry of state.turns.values()) {
    if (entry.botId !== botId) continue
    if (entry.state === 'reserved' || entry.state === 'delivered') thinking = true
    if (latest === undefined || entry.updatedAt > latest.updatedAt) latest = entry
  }
  if (thinking) return 'thinking'
  return latest !== undefined && (latest.state === 'failed' || latest.state === 'unknown') ? 'error' : 'idle'
}

/** The most urgent light over every bot: what the Bots tab shows while the list is hidden. */
export function botsLight(state: ClientState): Light {
  let best: Light = 'idle'
  for (const bot of state.bots) {
    const light = botLight(state, bot.id)
    if (RANK[light] < RANK[best]) best = light
  }
  return best
}
