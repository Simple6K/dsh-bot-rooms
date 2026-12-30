/**
 * L1 surface: every function the host / client agents call exists, and the layer stays pure (no dsh
 * import, no IO). Algorithm behaviour is covered by the per-module files next to this one.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as domain from '../../shared/domain/index.ts'

const FUNCTIONS = [
  'boundItemOf', 'distinctBindingOf', 'firstNonEmptyLine', 'soulFirstParagraph', 'clipBytes', 'parseTaskSummary',
  'parseMentions', 'audience', 'draftAudience', 'formatAudience', 'replyMentions', 'handoffTargets', 'mailId', 'operationIdFor',
  'catchUpLines', 'fitCatchUp', 'withNamingReply', 'cutTailAtCodeUnits', 'buildTurnBody',
  'itemTransition', 'isOpenItem', 'closeGuard', 'validateWorkerDone', 'validateAsk', 'askText', 'quickReplyText', 'owedMail', 'nextMailAttempt',
  'cardTransition', 'exhaustive', 'normalizePermissionSettings', 'effectivePermission',
  'receiptOutcomeOf', 'workerReceiptPost', 'receiptDetailOf',
  'lineageOf', 'tipOf', 'followUpBrief', 'revisionBrief', 'roundTitleOf', 'isFollowUpCancel',
] as const

test('every domain function is exported as a function', () => {
  for (const name of FUNCTIONS) assert.equal(typeof (domain as Record<string, unknown>)[name], 'function', name)
  assert.equal(domain.FOLLOW_UP_CANCEL_REASON, 'superseded by round', 'the D4 cancel reason is one constant read by the host and the lineage module')
})

test('catch-up budget constants mirror the design', () => {
  assert.equal(domain.CATCH_UP_MAX, 24_000)
  assert.equal(domain.CATCH_UP_WINDOW, 40)
  assert.equal(domain.REPLY_TEXT_MAX, 16_000)
})

test('exhaustive throws at runtime for a case a switch did not list', () => {
  assert.throws(() => (domain.exhaustive as (value: unknown) => never)('missed'), /unhandled case/u)
})

test('the domain layer imports no dsh package and does no IO', () => {
  const files = ['itemBinding', 'taskSummary', 'mentions', 'catchUp', 'turnBody', 'items', 'handoff', 'hash16', 'ids', 'cards', 'permissions', 'protocol-mapping', 'types', 'dispatch-receipt', 'dispatch-lineage', 'index']
  for (const name of files) {
    const source = readFileSync(new URL(`../../shared/domain/${name}.ts`, import.meta.url), 'utf8')
    const imports = [...source.matchAll(/^import .*?from '([^']+)'/gmu)].map((match) => match[1] ?? '')
    for (const specifier of imports) {
      assert.ok(specifier.startsWith('../protocol/') || specifier.startsWith('./'), `${name} imports ${specifier}`)
      assert.ok(!/node:|fs|path|process/u.test(specifier), `${name} imports ${specifier}`)
    }
    assert.ok(!/\bprocess\.\b|\bfetch\(|readFileSync|writeFileSync/u.test(source), `${name}: no IO`)
  }
})
