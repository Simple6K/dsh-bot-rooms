/**
 * L1 domain layer: pure functions, zero IO, no dsh imports (R1). Orca references (ADR-10) live at
 * the top of each file and point at docs/ref/evidence/orca-algorithms.json. Nothing here throws a
 * BotRoomsError: results carry the reason, the host picks the code (3.4).
 */
export * from './types.ts'
export { CATCH_UP_MAX, CATCH_UP_WINDOW, REPLY_TEXT_MAX, catchUpLines, cutTailAtCodeUnits, fitCatchUp, withNamingReply } from './catchUp.ts'
export {
  parseMentions, replyMentions, audience, draftAudience, formatAudience, type AudienceMode
} from './mentions.ts'
export {
  handoffTargets, mailId, receiptOutcomeOf, receiptSinceThenOf, turnEndNoticeOf, RECEIPT_CANCEL_REASONS, RECEIPT_CANCEL_PREFIXES,
  type HandoffFailedTrigger, type ReceiptEnd, type ReceiptOutcome,
} from './handoff.ts'
export { operationIdFor } from './ids.ts'
export { hash16 } from './hash16.ts'
export { buildTurnBody, HANDOFF_REPLY_TOOL, FORK_PREAMBLE } from './turnBody.ts'
export { workerReceiptPost, receiptDetailOf, type WorkerFailedNotice, type WorkerReceiptOutcome } from './dispatch-receipt.ts'
export {
  lineageOf, roundOf, tipOf, followUpBrief, revisionBrief, roundTitleOf, isFollowUpCancel, FOLLOW_UP_CANCEL_REASON, FOLLOW_UP_MODES,
  type FollowUpMode, type Lineage, type LineageLookup, type LineageMember,
} from './dispatch-lineage.ts'
export { repoAllowed, withinDirectory } from './repos.ts'
export { isOwnMessage, isQuotable, isQuotableNotice, quoteExcerpt, replyRefOf, quotedReplyText } from './quote.ts'
export {
  isOpenItem, itemTransition, closeGuard, validateWorkerDone, validateAsk, askText, quickReplyText, answerEntries, owedMail, nextMailAttempt
} from './items.ts'
export { cardTransition } from './cards.ts'
export { normalizePermissionSettings, effectivePermission, type EffectivePermission, type MemberPermissionInput } from './permissions.ts'
export * from './protocol-mapping.ts'
export * from './itemBinding.ts'
export * from './taskSummary.ts'
