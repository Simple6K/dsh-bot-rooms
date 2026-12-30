import assert from 'node:assert/strict'
import test from 'node:test'
import { ItemDtoSchema, ItemLinkDtoSchema } from '../../shared/protocol/dto.ts'

test('item DTO reads old hosts without filling keys and validates new hand-off links', () => {
  const old = { id: 'i', roomId: 'r', number: 1, ownerId: 'b', ownerName: 'B', title: 't', description: null,
    doneMeans: null, status: 'planned', links: [], version: 1, lastEventId: 'e', events: [], createdAt: 1, updatedAt: 1 }
  assert.deepEqual(ItemDtoSchema.parse(old), old)
  const current = { ...old, sourcePostId: 'p', titleSource: 'model', links: [{ type: 'handoff', ref: 'm', toBotId: 'b' }] }
  assert.deepEqual(ItemDtoSchema.parse(current), current)
  assert.throws(() => ItemDtoSchema.parse({ ...old, titleSource: 'llm' }))
  assert.throws(() => ItemLinkDtoSchema.parse({ type: 'automation', ref: 'm' }))
})
