/**
 * host/approval (design 3.4 `ApprovalFacade`, I19, C12, ADR-12): the in-memory pending table
 * (metadata only — the resolvers live in `host/turns`) and the `allowlist` table (per bot + tool
 * name). `decide` enqueues `approval-resolved`; the executor takes the metadata, resolves the
 * promise in turns and patches the card.
 */
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { ApprovalDecision, ApprovalOutcome } from '../../shared/protocol/enums.ts'
import type { ApprovalCardDto } from '../../shared/protocol/dto.ts'
import type { RoomCommand } from '../../shared/protocol/commands.ts'
import type { ApprovalFacade, ApprovalMeta } from '../facade.ts'
import type { Storage } from '../storage/index.ts'
import { withStorageRetry, type RetryOptions } from '../storage/retry.ts'

export interface ApprovalDeps {
  readonly storage: Pick<Storage, 'allowlist'>
  readonly enqueueSystem: (roomId: string, cmd: RoomCommand) => Promise<unknown>
  readonly retry?: RetryOptions | undefined
}

export interface ApprovalModule extends ApprovalFacade {
  /** The executor adds what the frozen `ApprovalMeta` lacks: where to enqueue and which tool a "always allow" names. */
  annotate(callId: string, detail: { readonly roomId: string; readonly toolName: string }): void
  /** Design 002 R4': the bot is gone — its allowlist row goes with it (nothing else of a bot lives here). */
  forgetBot(botId: string): Promise<void>
}

/** Outcome the card shows for a human decision (design 4.5 approval row). */
export function outcomeOf(decision: ApprovalDecision): ApprovalOutcome {
  return decision === 'allow' ? 'allowed-once' : 'rejected'
}

export function approvalCard(callId: string, toolName: string, reason: string | undefined): ApprovalCardDto {
  return { type: 'approval', state: 'pending', callId, toolName, ...(reason === undefined ? {} : { reason }) }
}

export function createApproval(deps: ApprovalDeps): ApprovalModule {
  const table = deps.storage.allowlist
  const retry: RetryOptions = { sleep: deps.retry?.sleep }
  const pending = new Map<string, ApprovalMeta>()
  const details = new Map<string, { readonly roomId: string; readonly toolName: string }>()

  return {
    annotate(callId, detail) {
      if (!pending.has(callId)) throw new BotRoomsError('UnknownApproval', callId)
      details.set(callId, detail)
    },
    record(callId, meta) {
      if (pending.has(callId)) throw new BotRoomsError('DuplicateApproval', callId)
      pending.set(callId, meta)
    },
    take(callId) {
      const meta = pending.get(callId)
      if (meta === undefined) throw new BotRoomsError('UnknownApproval', callId)
      pending.delete(callId)
      return meta
    },
    pending: () => [...pending.values()],
    async decide(callId, decision, alwaysAllow) {
      const meta = pending.get(callId)
      if (meta === undefined) throw new BotRoomsError('UnknownApproval', callId)
      const detail = details.get(callId)
      if (detail === undefined) throw new BotRoomsError('UnknownApproval', `${callId} (not annotated)`)
      if (decision === 'allow' && alwaysAllow === true && !table.get(meta.botId)?.tools.includes(detail.toolName)) {
        await withStorageRetry(async () => {
          const current = table.get(meta.botId)
          if (current === undefined) await table.create(meta.botId, { botId: meta.botId, tools: [detail.toolName] })
          else await table.update(meta.botId, (record) => ({ ...record, tools: [...new Set([...record.tools, detail.toolName])] }))
        }, retry)
      }
      // A worker's card names its dispatch in the command too, so the executor resolves it in `host/dispatch`, not in turns.
      await deps.enqueueSystem(detail.roomId, { type: 'approval-resolved', roomId: detail.roomId, callId, outcome: outcomeOf(decision), ...(meta.dispatchId === undefined ? {} : { dispatchId: meta.dispatchId }) })
    },
    isAllowed: (botId, toolName) => table.get(botId)?.tools.includes(toolName) ?? false,
    // A missing row is fine: a bot that was never allowed anything has nothing to forget.
    async forgetBot(botId) {
      await withStorageRetry(() => table.delete(botId), retry)
    },
  }
}
