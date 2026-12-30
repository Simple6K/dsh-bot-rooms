/**
 * Domain / persistence → protocol DTOs (design 2.3 "每处边界有显式 toDto"). The zod-inferred DTO
 * types hold mutable arrays; the domain is readonly, so every list is copied rather than cast.
 */
import type { BotLight } from '../../shared/protocol/enums.ts'
import type {
  BotDto, DispatchDto, ItemDto, PostDto, RoomDto, RoomSummaryDto, SystemNoticeDto, TurnActivityDto, TurnDto, TurnBoardEntryDto,
} from '../../shared/protocol/dto.ts'
import { exhaustive } from '../../shared/domain/protocol-mapping.ts'
import type { AgentPermissionSettings, AgentRef, Bot, Dispatch, MemberPermission, Room } from '../../shared/domain/types.ts'
import type { RoomSummary } from '../facade.ts'
import type { DispatchRecord, ItemRecord, PostRecord, TurnRecord } from '../storage/records.ts'
import type { TurnLine } from '../turns/lines.ts'

export function botToDto(bot: Bot, extra: { readonly backendUnavailable?: boolean } = {}): BotDto {
  return {
    id: bot.id, name: bot.name, avatarColor: bot.avatarColor, homeDir: bot.homeDir, workingDirs: [...bot.workingDirs],
    agent: agentRefToDto(bot.agent),
    paused: bot.paused,
    ...(extra.backendUnavailable === true ? { backendUnavailable: true } : {}),
    ...(bot.permission === undefined ? {} : { permission: permissionSettingsToDto(bot.permission) }),
  }
}

/** A permission setting crosses with its rule list copied; an absent member is left out, never sent as `undefined`. */
export function permissionSettingsToDto(settings: AgentPermissionSettings): NonNullable<BotDto['permission']> {
  return {
    ...(settings.mode === undefined ? {} : { mode: settings.mode }),
    ...(settings.allow === undefined ? {} : { allow: [...settings.allow] }),
  }
}

/** A member's tri-state crosses as stored (inherit / send nothing / send these). */
export function memberPermissionToDto(permission: MemberPermission): NonNullable<RoomDto['memberPermissions']>[string] {
  if (permission.inherit) return { inherit: true }
  if (!('settings' in permission)) return { inherit: false }
  return { inherit: false, settings: permissionSettingsToDto(permission.settings) }
}

/** The binding crosses unchanged: an external kind keeps its own kind (never reported as another kind). */
export function agentRefToDto(agent: AgentRef): BotDto['agent'] {
  if (agent.kind === 'dsh-agent') return { kind: 'dsh-agent' }
  if (agent.kind !== 'codex' && agent.kind !== 'antigravity' && agent.kind !== 'cli-acp' && agent.kind !== 'claude-code' && agent.kind !== 'ccb-dev') return exhaustive(agent.kind)
  return { kind: agent.kind, command: agent.command, args: [...agent.args] }
}

export function roomToDto(room: Room): RoomDto {
  return {
    id: room.id, name: room.name, memberIds: [...room.memberIds], replyMode: room.replyMode,
    ...(room.designatedBotId === undefined ? {} : { designatedBotId: room.designatedBotId }),
    ...(room.defaultWorkingDir === undefined ? {} : { defaultWorkingDir: room.defaultWorkingDir }),
    ...(room.memberPermissions === undefined ? {} : {
      memberPermissions: Object.fromEntries(Object.entries(room.memberPermissions).map(([botId, permission]) => [botId, memberPermissionToDto(permission)])),
    }),
    // Design 004 K6: the clear point is a plain { seq, at } value, copied so the DTO never aliases the domain object.
    ...(room.clearPoint === undefined ? {} : { clearPoint: { seq: room.clearPoint.seq, at: room.clearPoint.at } }),
  }
}

export function summaryToDto(summary: RoomSummary): RoomSummaryDto {
  return {
    id: summary.id, name: summary.name, memberCount: summary.memberCount, replyMode: summary.replyMode,
    ...(summary.designatedBotId === undefined ? {} : { designatedBotId: summary.designatedBotId }),
    ...(summary.defaultWorkingDir === undefined ? {} : { defaultWorkingDir: summary.defaultWorkingDir }),
    unread: summary.unread, postCount: summary.postCount, lastSeq: summary.lastSeq,
    ...(summary.lastAt === undefined ? {} : { lastAt: summary.lastAt }),
  }
}

export interface PostDtoOptions {
  /**
   * #2: `turns.triggerSeqOf` — the seq of the post a turn was triggered through. The notice's `triggerSeq` is
   * derived on the wire from the live turn records, so the stored post, the record schema and the domain stay
   * untouched, and a later clear point is always judged against the current anchor.
   */
  readonly triggerSeqOf?: ((operationId: string) => number | undefined) | undefined
}

/** #2: only the notices whose button runs a clear-guarded turn retry carry `triggerSeq`; 「重发」 is not a turn retry. */
function noticeToDto(notice: NonNullable<PostRecord['notice']>, triggerSeqOf: PostDtoOptions['triggerSeqOf']): SystemNoticeDto {
  if (triggerSeqOf === undefined || (notice.kind !== 'handoff-incomplete' && notice.kind !== 'turn-failed')) return notice
  const triggerSeq = triggerSeqOf(notice.turnOpId)
  return triggerSeq === undefined ? notice : { ...notice, triggerSeq }
}

export function postToDto(post: PostRecord, options: PostDtoOptions = {}): PostDto {
  const { card, notice, ...rest } = post
  return {
    ...rest,
    author: post.author,
    ...(post.commandId === undefined ? {} : { commandId: post.commandId }),
    ...(card === undefined ? {} : { card: JSON.parse(JSON.stringify(card)) as PostDto['card'] }),
    ...(post.itemId === undefined ? {} : { itemId: post.itemId }),
    ...(post.dispatchId === undefined ? {} : { dispatchId: post.dispatchId }),
    ...(post.turnOpId === undefined ? {} : { turnOpId: post.turnOpId }),
    ...(notice === undefined ? {} : { notice: noticeToDto(notice, options.triggerSeqOf) }),
  }
}

export function turnToDto(record: TurnRecord): TurnDto {
  return {
    operationId: record.operationId, roomId: record.roomId, botId: record.botId, trigger: record.trigger, state: record.state,
    attempts: record.attempts, contextVersion: record.contextVersion, runningMs: record.runningMs,
    handoffEvaluated: record.handoffEvaluated, handedTo: [...record.handedTo], depth: record.depth,
    createdAt: record.createdAt, updatedAt: record.updatedAt,
    ...(record.error === undefined ? {} : { error: record.error }),
    ...(record.context ? { catchUp: record.context } : {}),
    ...(record.body === undefined ? {} : { body: record.body }),
  }
}

/**
 * `activity` is the turn's ring as the host holds it (design 008 K6, the `/state` twin of `subscribe.ts`'s entry); absent when the turn has none.
 * `line` (design 011 N3 / F7) spreads the memory-only `fork` / `queuedReason` keys, absent when the turn has neither.
 */
export function boardEntryOf(record: TurnRecord, since: number = record.updatedAt, activity: TurnActivityDto | undefined = undefined, line: TurnLine | undefined = undefined): TurnBoardEntryDto {
  return {
    operationId: record.operationId, roomId: record.roomId, botId: record.botId, state: record.state,
    ...(record.trigger.kind === 'post' ? { postId: record.trigger.postId } : {}),
    since,
    updatedAt: record.updatedAt,
    ...(record.context ? { catchUpBytes: record.context.length } : {}),
    ...(activity === undefined ? {} : { activity }),
    ...(line === undefined ? {} : line),
  }
}

export function itemToDto(record: ItemRecord): ItemDto {
  return JSON.parse(JSON.stringify(record)) as ItemDto
}

export function dispatchToDto(record: DispatchRecord | Dispatch): DispatchDto {
  return JSON.parse(JSON.stringify(record)) as DispatchDto
}

/** BotLight (design 4.3): waiting > workerRunning > thinking > error > idle. */
export function botLightOf(input: {
  readonly botId: string
  readonly waiting: boolean
  readonly workerRunning: boolean
  readonly thinking: boolean
  readonly lastFailed: boolean
}): BotLight {
  if (input.waiting) return 'waiting'
  if (input.workerRunning) return 'workerRunning'
  if (input.thinking) return 'thinking'
  if (input.lastFailed) return 'error'
  return 'idle'
}
