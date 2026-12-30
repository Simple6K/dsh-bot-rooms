/**
 * I15: the status enum sets of the protocol and domain layers are equal. Each layer keeps its own
 * literal union on purpose; this test is what makes a drift fail.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ITEM_LINK_TYPES as DOMAIN_LINKS, ITEM_TITLE_SOURCES as DOMAIN_SOURCES,
  AGENT_PERMISSION_MODES as DOMAIN_PERMISSION_MODES,
  APPROVAL_CARD_STATES as DOMAIN_APPROVAL, ITEM_OPEN_STATUSES as DOMAIN_ITEM_OPEN, ITEM_STATUSES as DOMAIN_ITEMS,
  QUESTION_CARD_STATES as DOMAIN_QUESTION, REPLY_MODES as DOMAIN_REPLY_MODES, TURN_STATES as DOMAIN_TURNS,
  WORKER_CARD_STATES as DOMAIN_WORKER,
} from '../../shared/domain/types.ts'
import {
  AGENT_PERMISSION_MODES, APPROVAL_CARD_STATES, ITEM_OPEN_STATUSES, ITEM_STATUSES, QUESTION_CARD_STATES, REPLY_MODES, RESOURCE_KINDS,
  ITEM_LINK_TYPES, ITEM_TITLE_SOURCES, TURN_STATES, WORKER_CARD_STATES,
} from '../../shared/protocol/enums.ts'

const sameSet = (left: readonly string[], right: readonly string[], what: string): void => {
  assert.deepEqual([...left].sort(), [...right].sort(), what)
  assert.equal(new Set(left).size, left.length, `${what}: duplicates`)
}

test('item link types and title sources match across layers', () => {
  sameSet(DOMAIN_LINKS, ITEM_LINK_TYPES, 'link types')
  sameSet(DOMAIN_SOURCES, ITEM_TITLE_SOURCES, 'title sources')
})

test('item statuses are equal and split into open + closed without overlap', () => {
  sameSet(DOMAIN_ITEMS, ITEM_STATUSES, 'item statuses')
  sameSet(DOMAIN_ITEM_OPEN, ITEM_OPEN_STATUSES, 'open item statuses')
  const closed = ITEM_STATUSES.filter(status => !(ITEM_OPEN_STATUSES as readonly string[]).includes(status))
  assert.deepEqual(closed, ['done', 'canceled'])
})

test('turn, card and reply-mode statuses are equal across layers', () => {
  sameSet(DOMAIN_TURNS, TURN_STATES, 'turn states')
  sameSet(DOMAIN_APPROVAL, APPROVAL_CARD_STATES, 'approval card states')
  sameSet(DOMAIN_QUESTION, QUESTION_CARD_STATES, 'question card states')
  sameSet(DOMAIN_WORKER, WORKER_CARD_STATES, 'worker card states')
  sameSet(DOMAIN_REPLY_MODES, REPLY_MODES, 'reply modes')
  sameSet(DOMAIN_PERMISSION_MODES, AGENT_PERMISSION_MODES, 'agent permission modes')
})

test('card states are unique within a card type and resource kinds are unique', () => {
  // `cancelled` is deliberately shared by approval and question cards (design 4.5).
  for (const states of [APPROVAL_CARD_STATES, QUESTION_CARD_STATES, WORKER_CARD_STATES]) {
    assert.equal(new Set(states).size, states.length, states.join(','))
  }
  assert.equal(new Set(RESOURCE_KINDS).size, RESOURCE_KINDS.length)
})
