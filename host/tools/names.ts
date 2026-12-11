/**
 * Tool names (design ADR-11 `bot-rooms_<verb>`). Every tool is registered per agent scope with
 * the identity bound in a closure (3.4 `ToolContext.botId`): no tool takes a bot id as an argument.
 * Bot-scope tools reach the Facade as the bot; worker-scope tools additionally bind the dispatch
 * the worker was opened for (identity from the backend's binding, never from arguments).
 */
import { TOOL_NAME_PREFIX } from '../../shared/protocol/constants.ts'

export const TOOL_NAMES = {
  memoryWrite: `${TOOL_NAME_PREFIX}memory_write`,
  progressUpdate: `${TOOL_NAME_PREFIX}progress_update`,
  itemAdd: `${TOOL_NAME_PREFIX}item_add`,
  itemSet: `${TOOL_NAME_PREFIX}item_set`,
  itemShow: `${TOOL_NAME_PREFIX}item_show`,
  itemList: `${TOOL_NAME_PREFIX}item_list`,
  itemLink: `${TOOL_NAME_PREFIX}item_link`,
  itemComment: `${TOOL_NAME_PREFIX}item_comment`,
  itemDone: `${TOOL_NAME_PREFIX}item_done`,
  itemAsk: `${TOOL_NAME_PREFIX}item_ask`,
  handoffReply: `${TOOL_NAME_PREFIX}handoff_reply`,
  dispatch: `${TOOL_NAME_PREFIX}dispatch`,
  workerDone: `${TOOL_NAME_PREFIX}worker_done`,
  workerShell: `${TOOL_NAME_PREFIX}worker_shell`,
} as const

export type ToolName = (typeof TOOL_NAMES)[keyof typeof TOOL_NAMES]

/** Registered into a bot's agent scope (turn sessions). */
export const BOT_TOOL_NAMES: readonly ToolName[] = [
  TOOL_NAMES.memoryWrite, TOOL_NAMES.progressUpdate,
  TOOL_NAMES.itemAdd, TOOL_NAMES.itemSet, TOOL_NAMES.itemShow, TOOL_NAMES.itemList, TOOL_NAMES.itemLink, TOOL_NAMES.itemComment, TOOL_NAMES.itemDone, TOOL_NAMES.itemAsk,
  TOOL_NAMES.handoffReply, TOOL_NAMES.dispatch,
]

/** Registered into a worker session's scope only (identity = backend binding). */
export const WORKER_TOOL_NAMES: readonly ToolName[] = [TOOL_NAMES.progressUpdate, TOOL_NAMES.workerDone, TOOL_NAMES.workerShell]

export function isBotRoomsToolName(name: string): name is ToolName {
  return (Object.values(TOOL_NAMES) as readonly string[]).includes(name)
}
