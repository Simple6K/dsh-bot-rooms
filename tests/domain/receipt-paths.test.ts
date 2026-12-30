/**
 * Design 009 S1 · 原因 / 结算路径全集钉死 (K3, DW3): every place the host cancels a turn and every place a dispatch
 * settles is listed here with its decision — receipt / silent / failed / non-turn path / relay for cancels, send /
 * don't send / definition for dispatch settlements. A new path that nobody decided on fails the multiset comparison;
 * so does a re-worded line (the key is the trimmed source line, not its number). S3 / S4 implement the decisions;
 * this file only pins them.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import test from 'node:test'
import { RECEIPT_CANCEL_PREFIXES, RECEIPT_CANCEL_REASONS, receiptOutcomeOf } from '../../shared/domain/index.ts'
import type { TurnTrigger } from '../../shared/domain/index.ts'

const HOST = fileURLToPath(new URL('../../host/', import.meta.url))

function hostSources(): { readonly file: string; readonly line: string }[] {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? walk(full) : full.endsWith('.ts') ? [full] : []
  })
  return walk(HOST).flatMap((full) => readFileSync(full, 'utf8').split('\n').map((line) => ({ file: path.relative(HOST, full), line })))
}

/** Every site found in the source must be in the table and vice versa, as a multiset (a duplicated line counts). */
function assertClassified(found: string[], table: Readonly<Record<string, readonly string[]>>): void {
  const expected = Object.values(table).flat()
  assert.deepEqual(found.filter((line) => !expected.includes(line)), [], 'a site nobody decided on, or a line re-worded since it was classified')
  assert.deepEqual(expected.filter((line) => !found.includes(line)), [], 'a classified site no longer in the source')
  assert.deepEqual([...found].sort(), [...expected].sort())
}

/* ------------------------------------------------------------------ link 1: cancel reasons */

type CancelClass = 'receipt' | 'silent' | 'failed' | 'non-turn' | 'relay'

const CANCEL_SITES: Readonly<Record<CancelClass, readonly string[]>> = {
  // The human stopped B (also while it is still queued, attempts unchanged), B left before delivery, or its own agent gave up → a `cancelled` receipt (F2 / F3).
  receipt: [
    // #27: the human's abort itself goes through `abortOrDefer` (relay below) with this reason; the reserved-path settlement
    // #27: the reserved-path settlement writes only if the record is still `reserved` (`markDelivered` may have landed since the read).
    "turns/index.ts: if (await settle(operationId, { kind: 'cancelled', reason: 'cancelled by user' }, { onlyReserved: true })) return",
    // `room removed` on the same line is the silent half: with the room gone no asker is left to tell.
    "turns/index.ts: await endUndelivered(turn, { kind: 'cancelled', reason: members === undefined ? 'room removed' : 'bot left the room' }, false)",
    "backends/antigravity/client.ts: if (stopReason === 'cancelled') throw new TurnCancelled('cancelled by the agent')",
    "backends/cli-acp/index.ts: if (stopReason === 'cancelled') throw new TurnCancelled('cancelled by the agent')",
    // The stream-json CLI's own abort: `agent aborted the turn (<terminal_reason>)`, matched by RECEIPT_CANCEL_PREFIXES.
    "backends/claude-stream-json/index.ts: if (verdict.kind === 'cancelled') throw new TurnCancelled(redact(verdict.cause))",
  ],
  // Structural cancels: the room / bot / plugin / session is gone — nothing dangles, no receipt (F5 `cancelBot`, F6).
  silent: [
    "backends/claude-stream-json/index.ts: target.inflight?.abort('bot removed')",
    "backends/claude-stream-json/index.ts: target.inflight?.abort('plugin disposed')",
    "backends/claude-stream-json/index.ts: target.inflight?.abort('session closed')",
    "backends/antigravity/client.ts: inflight?.abort('session closed')",
    "backends/cli-acp/index.ts: target.inflight?.abort('bot removed')",
    "backends/cli-acp/index.ts: target.inflight?.abort('plugin disposed')",
    "backends/cli-acp/index.ts: target.inflight?.abort('session closed')",
    "turns/index.ts: state.controller.abort('plugin disposed')",
    // #27: a reserved turn settles here unless `markDelivered` landed since the listing (then it is live: aborted, relay below, and settled).
    "turns/index.ts: if (record.state === 'reserved' && await settle(record.operationId, { kind: 'cancelled', reason }, { onlyReserved: true })) continue",
    "turns/index.ts: await settle(record.operationId, { kind: 'cancelled', reason })",
    "turns/index.ts: if (turn.botId === botId && turn.state === 'reserved') await settle(turn.operationId, { kind: 'cancelled', reason: 'bot removed' })",
    // Design 011 S3: a cli-acp fork's teardown (reached only through its trunk's disposal) aborts its in-flight prompt with the trunk's reason.
    "backends/cli-acp/index.ts: if (target.inflight !== undefined) target.inflight.abort('session closed')",
    // Design 009 K11: the delivery-time clear-point guard (S2) ends a system turn reserved after a clear's C2 — the human just cleared, no receipt.
    "turns/index.ts: await endUndelivered(turn, { kind: 'cancelled', reason: 'history cleared' }, false)",
  ],
  // The turn settles `failed` → a `failed` receipt, whatever the reason (F1; F5's other half: a `failed` 'bot removed' is receipted).
  failed: [
    "turns/index.ts: state.controller.abort(cause === 'idle' ? 'timeout' : 'ceiling')",
    "backends/antigravity/client.ts: inflight?.abort(new TurnFailed(`Antigravity ACP connection closed: ${error === undefined ? 'stream ended' : error.message}`))",
    'backends/cli-acp/index.ts: target.inflight.abort(reason)',
    'backends/claude-stream-json/index.ts: inflight.abort(cause)',
  ],
  // Worker controllers (the F12 budget, `cancel(cause)`, the dispose / disposeBot of a dispatch): host/dispatch settles them (link 2), never turn-finished.
  'non-turn': [
    'items/summary.ts: stopSummary() { shutdown.abort() },',
    'backends/cli-acp/index.ts: const timer = setTimeout(() => { controller.abort(new TurnFailed(`worker run exceeded ${String(limits.workerRunMaxMs)} ms`)) }, limits.workerRunMaxMs)',
    'backends/cli-acp/index.ts: controller.abort(cause)',
    'backends/antigravity/index.ts: const timer = setTimeout(() => { controller.abort(new TurnFailed(`worker run exceeded ${String(workerRunMaxMs)} ms`)) }, workerRunMaxMs)',
    'backends/antigravity/index.ts: controller.abort(cause)',
    'backends/claude-stream-json/index.ts: const timer = setTimeout(() => { controller.abort(new TurnFailed(`worker run exceeded ${String(limits.workerRunMaxMs)} ms`)) }, limits.workerRunMaxMs)',
    'backends/claude-stream-json/index.ts: controller.abort(new TurnCancelled(cause))',
    "backends/claude-stream-json/index.ts: for (const [, live] of liveWorkers) live.controller.abort(new TurnCancelled('plugin disposed'))",
    "backends/claude-stream-json/index.ts: for (const [, live] of own) live.controller.abort(new TurnCancelled('bot removed'))",
    // Design 010 S2: the worker session moved to `backends/dsh-agent/worker.ts` (same two sites, the budget read from the deps).
    'backends/dsh-agent/worker.ts: const timer = setTimeout(() => { controller.abort(new TurnFailed(`worker run exceeded ${String(deps.workerRunMaxMs)} ms`)) }, deps.workerRunMaxMs)',
    'backends/dsh-agent/worker.ts: controller.abort(new TurnCancelled(cause))',
  ],
  // Forwards a reason decided elsewhere (the host's own abort, `failLive`'s TurnFailed, a worker prompt's cancel): the origin line is classified above.
  relay: [
    "backends/codex/index.ts: if (line.cancelled !== undefined || line.disposed || disposed) throw new TurnCancelled(line.cancelled ?? 'session disposed')",
    "backends/antigravity/index.ts: if (line.cancelled !== undefined || line.disposed || disposed) throw new TurnCancelled(line.cancelled ?? 'session closed')",
    'backends/antigravity/client.ts: const onAbort = (): void => { controller.abort(signal.reason) }',
    'backends/antigravity/client.ts: reject(new TurnCancelled(causeOf(reason)))',
    'backends/antigravity/client.ts: inflight?.abort(cause)',
    'backends/cli-acp/index.ts: const onAbort = (): void => { controller.abort(signal.reason) }',
    'backends/cli-acp/index.ts: if (signal.aborted) throw new TurnCancelled(causeOf(signal.reason))',
    'backends/cli-acp/index.ts: target.inflight?.abort(cause)',
    'backends/cli-acp/index.ts: throw new TurnCancelled(causeOf(reason))',
    'backends/claude-stream-json/index.ts: const onLinked = (): void => { controller.abort(signal.reason) }',
    'backends/claude-stream-json/index.ts: if (signal.aborted) throw new TurnCancelled(causeOf(signal.reason))',
    'backends/claude-stream-json/index.ts: throw new TurnCancelled(causeOf(controller.signal.reason))',
    'backends/dsh-agent/index.ts: if (signal.aborted) throw new TurnCancelled(String(signal.reason))',
    'backends/dsh-agent/index.ts: if (signal.aborted) throw new TurnCancelled(String(signal.reason))',
    // Design 011 S3: the forks' session objects forward the host's abort / cancel cause (the L9 `session.cancel`, the dispose paths' reasons);
    // the dsh-agent fork's guard after a close relays the reason it was closed with.
    'backends/claude-stream-json/fork.ts: const onLinked = (): void => { controller.abort(signal.reason) }',
    'backends/claude-stream-json/fork.ts: if (controller.signal.aborted) throw new TurnCancelled(causeOf(controller.signal.reason))',
    'backends/claude-stream-json/fork.ts: controller.abort(cause)',
    'backends/claude-stream-json/fork.ts: for (const entry of own) entry.controller.abort(cause)',
    'backends/cli-acp/index.ts: if (fork.conn === target.conn) fork.inflight?.abort(cause)',
    'backends/dsh-agent/fork.ts: if (closed) throw new TurnCancelled(closedWith)',
    'turns/index.ts: state.controller.abort(reason)',
    // #27: `abortOrDefer` aborts a live delivery now or at its registration with the caller's reason (the human's, or a structural cancel's).
    'turns/index.ts: if (state !== undefined) { state.controller.abort(reason); return }',
    'turns/index.ts: if (deferred !== undefined) { pendingCancels.delete(turn.operationId); controller.abort(deferred) }',
    'turns/index.ts: settlement = timedOut === undefined ? { kind: \'cancelled\', reason } : { kind: \'failed\', reason: timedOut }',
    // rooms settles what turn-finished brought; S3 reads the outcome from `receiptOutcomeOf` right before this line.
    'rooms/index.ts: await settle_(cancelled ? { kind: \'cancelled\', reason } : { kind: \'failed\', reason })',
  ],
}

const CANCEL_LINE = /new TurnCancelled\(|\.abort\(|kind: 'cancelled', reason\b/

test('every turn-cancel site in host/ is one of: receipt / silent / failed / non-turn path / relay — a new one is undecided until it is listed', () => {
  const found = hostSources()
    .filter(({ line }) => CANCEL_LINE.test(line))
    .map(({ file, line }) => `${file}: ${line.trim()}`)
  assertClassified(found, CANCEL_SITES)
})

/** The reason a cancel site writes: `abort('…')`, `new TurnCancelled('…')`, `reason: '…'`, a `reason = '…'` default, or a ternary of two. */
const REASON_LITERALS = [/new TurnCancelled\('([^']+)'\)/g, /\.abort\('([^']+)'\)/g, /reason: '([^']+)'/g, /reason = '([^']+)'/g, /\? '([^']+)' : '([^']+)'/g]

/** Every reason literal written on a cancel site, and what it means; `by-end-state` = F5's `bot removed`: silent when cancelled, receipted when the turn settles failed. */
const LITERAL_CLASS: Readonly<Record<string, 'receipt' | 'silent' | 'failed' | 'by-end-state'>> = {
  'cancelled by user': 'receipt',
  'bot left the room': 'receipt',
  'cancelled by the agent': 'receipt',
  'room removed': 'silent',
  // `history cleared` also reaches `cancelWhere` as an argument (clearHistory C2 in host/rooms); the literal is the delivery-time guard's.
  'history cleared': 'silent',
  'plugin disposed': 'silent',
  'session closed': 'silent',
  'bot removed': 'by-end-state',
  'timeout': 'failed',
  'ceiling': 'failed',
}

test('every reason literal on a cancel site is classified, and the receipt ones are exactly RECEIPT_CANCEL_REASONS', () => {
  const literals = hostSources()
    .filter(({ line }) => CANCEL_LINE.test(line))
    .flatMap(({ line }) => REASON_LITERALS.flatMap((pattern) => [...line.matchAll(pattern)].flatMap((match) => match.slice(1))))
  assert.deepEqual([...new Set(literals)].sort(), Object.keys(LITERAL_CLASS).sort(), 'a new literal must be classified here')
  assert.deepEqual([...RECEIPT_CANCEL_REASONS].sort(), Object.entries(LITERAL_CLASS).filter(([, cls]) => cls === 'receipt').map(([literal]) => literal).sort())
})

test('the stream-json abort prefix matches the literal the backend produces', () => {
  const source = readFileSync(new URL('../../host/backends/claude-stream-json/index.ts', import.meta.url), 'utf8')
  assert.ok(source.includes("cause: `agent aborted the turn (${terminal})`"))
  assert.deepEqual([...RECEIPT_CANCEL_PREFIXES], ['agent aborted the turn'])
  for (const tail of ['aborted', 'cancelled', '']) {
    assert.equal(RECEIPT_CANCEL_PREFIXES.some((prefix) => `agent aborted the turn (${tail})`.startsWith(prefix)), true, tail)
  }
})

test('receiptOutcomeOf agrees with the classes: receipted cancels are due, silent ones and `history cleared` are not, a failure always is', () => {
  const handoff: TurnTrigger = { kind: 'handoff', roomId: 'r1', mailId: 'm1', fromPostId: 'p1' }
  const due = (state: 'failed' | 'cancelled', error: string) =>
    receiptOutcomeOf({ trigger: handoff, end: { state, error }, declined: false, clear: { clearSeq: undefined, fromPostSeq: undefined } })
  for (const [literal, cls] of Object.entries(LITERAL_CLASS)) {
    const expected = cls === 'receipt' ? 'cancelled' : undefined
    assert.equal(due('cancelled', literal), expected, `${literal} cancelled (${cls})`)
    if (cls === 'by-end-state' || cls === 'failed') assert.equal(due('failed', literal), 'failed', `${literal} failed (${cls})`)
  }
  for (const literal of ['timeout', 'ceiling', 'bot removed', 'TurnFailed: exit 1']) assert.equal(due('failed', literal), 'failed', literal)
  // `history cleared` reaches `cancelWhere` as an argument (clearHistory C2 in host/rooms) and, as a literal, the delivery-time guard only.
  assert.ok(readFileSync(new URL('../../host/rooms/index.ts', import.meta.url), 'utf8').includes("svc.turns.cancelRoom(roomId, 'history cleared')"))
  assert.equal(due('cancelled', 'history cleared'), undefined)
})

/* ------------------------------------------------------------------ link 2: dispatch settlements */

type SettleClass = 'send' | 'silent' | 'definition'

const SETTLE_SITES: Readonly<Record<SettleClass, readonly string[]>> = {
  // The winning settlement notifies the dispatch's bot (DW3): the F12 budget and sink idle / error pass their outcome to
  // `settleWithoutReport` (S4a), a worker_done:failed goes through `report`'s `state`, the human's cancel through
  // `cancelDispatch`'s third argument and a restart through `recover` (S4b).
  send: [
    "index.ts: void settleWithoutReport(id, 'unknown', reason, 'unknown', 'unknown').catch((error: unknown) => { log('dispatch.settleFailed', { dispatchId: id, reason: String(error) }) })",
    "index.ts: await settleWithoutReport(id, 'failed', `worker run exceeded ${String(workerRunMaxMs)} ms`, 'terminated', 'failed')",
    "index.ts: const state = validation.outcome === 'succeeded' ? 'succeeded' : 'failed'",
    "index.ts: await cancelDispatch(dispatchId, reason ?? '', 'cancelled')",
    "index.ts: await withStorageRetry(() => table.update(record.id, (current) => ({ ...current, state: 'unknown', settledAt: now(), reason: 'host restarted' })), retry)",
  ],
  // failOpen (the error already reached the bot's tool / CLI call synchronously — a receipt would spin, WF7), the structural cancelRoom / cancelBot (WF8),
  // and the design 010 D4 cancel of a running tip before a follow-up round (user decision: silent, the bot learns from the new round's card and receipt).
  silent: [
    "index.ts: await withStorageRetry(() => table.update(id, (current) => ({ ...current, state: 'failed', settledAt: now(), reason })), retry)",
    "index.ts: await settleCard(table.get(id) as DispatchRecord, 'failed')",
    "index.ts: await failOpen('no worker backend')",
    "index.ts: await failOpen(`worker open failed: ${error instanceof Error ? error.message : String(error)}`)",
    "index.ts: if (table.get(id)?.state === 'running') await failOpen(`dispatch start failed: ${error instanceof Error ? error.message : String(error)}`)",
    "index.ts: await cancelDispatch(record.id, reason, undefined).catch((error: unknown) => { log('dispatch.cancelFailed', { dispatchId: record.id, reason: String(error) }) })",
    "follow-up.ts: internals.cancelDispatch(dispatchId, reason, undefined),",
  ],
  // Definitions and the writes / card patches inside them: the decision is at the call sites above.
  definition: [
    "index.ts: async function settleCard(record: DispatchRecord, state: 'done' | 'failed' | 'terminated' | 'unknown'): Promise<void> {",
    "index.ts: const settleWithoutReport = async (dispatchId: string, state: 'failed' | 'unknown', reason: string, card: 'terminated' | 'unknown', receipt: WorkerReceiptOutcome | undefined = undefined): Promise<void> => {",
    "index.ts: const cancelDispatch = async (dispatchId: string, reason: string, receipt: WorkerReceiptOutcome | undefined): Promise<void> => {",
    'index.ts: return { ...record, state, settledAt: now(), reason }',
    'index.ts: await settleCard(settled, card)',
    "index.ts: await settleWithoutReport(dispatchId, 'failed', `cancelled by the human${reason === undefined || reason.trim().length === 0 ? '' : `: ${reason.trim()}`}`, 'terminated', receipt)",
    'index.ts: return { ...current, state, settledAt: now(), reason: workerDone.body || undefined }',
    "index.ts: await settleCard(record, validation.outcome === 'succeeded' ? 'done' : 'failed')",
    "index.ts: await settleCard(record, 'unknown')",
  ],
}

const SETTLE_LINE = /failOpen\(|settleWithoutReport\(|settleCard\(|cancelDispatch\(|const cancelDispatch = async|state: 'failed'|state: 'unknown'|state, settledAt|'succeeded' \? 'succeeded' : 'failed'/

const DISPATCH_DIR = fileURLToPath(new URL('../../host/dispatch/', import.meta.url))

/** Design 010 split the module into `index.ts` + `follow-up.ts`: every `.ts` file is read, each line prefixed with its file name. */
const dispatchFiles = (): readonly string[] => readdirSync(DISPATCH_DIR).filter((name) => name.endsWith('.ts')).sort()

test('every dispatch settlement in host/dispatch is one of: send a receipt / do not send / definition — a new path is undecided until it is listed', () => {
  const found = dispatchFiles().flatMap((file) => readFileSync(path.join(DISPATCH_DIR, file), 'utf8').split('\n').filter((line) => SETTLE_LINE.test(line)).map((line) => `${file}: ${line.trim()}`))
  assertClassified(found, SETTLE_SITES)
  const source = dispatchFiles().map((file) => readFileSync(path.join(DISPATCH_DIR, file), 'utf8')).join('\n')
  // The cancel settlement is split by caller (DW3 / WF8 / design 010 D4): the structural cancelRoom / cancelBot and a follow-up's cancel of the running tip pass no outcome, the human's own cancel passes 'cancelled'.
  assert.ok(SETTLE_SITES.silent.some((line) => line.includes('await cancelDispatch(record.id, reason, undefined)')))
  assert.ok(SETTLE_SITES.silent.some((line) => line.startsWith('follow-up.ts:') && line.includes(', undefined)')), 'the D4 cancel of a follow-up is silent')
  assert.ok(SETTLE_SITES.send.some((line) => line.includes("cancelDispatch(dispatchId, reason ?? '', 'cancelled')")))
  // DW4: a failed worker_done wakes its bot through the receipt and owes the item no mail; success keeps the pump unchanged.
  assert.ok(source.includes("await notifyReceipt(record, state === 'failed' ? 'failed' : undefined)"))
  assert.ok(source.includes("mail: state === 'succeeded'"))
  // WF6: a dispatch interrupted by a restart tells its bot from `recover` (the human cancel goes through `settleWithoutReport`'s
  // `receipt` argument); `dispose` and `purgeOrphans` never notify — a fifth call site is a new path to decide on.
  assert.equal((source.match(/notifyReceipt\(/gu) ?? []).length, 3, 'notifyReceipt call sites: settle, report, recover')
})
