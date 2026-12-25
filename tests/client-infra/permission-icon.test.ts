/**
 * client/panel/permissionIcon: the room's explicit Claude Code–family mode → dsh permission-icon
 * kind mapping. The component switch consumes this mapping; unset has no icon.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { AGENT_PERMISSION_MODES } from '../../shared/protocol/enums.ts'
import { permissionIconKindOf, type PermissionIconKind } from '../../client/panel/permissionIcon.ts'

const EXPECTED: Readonly<Record<(typeof AGENT_PERMISSION_MODES)[number], PermissionIconKind>> = {
  plan: 'readOnly',
  dontAsk: 'readOnly',
  default: 'workspaceWrite',
  acceptEdits: 'workspaceWrite',
  auto: 'autoReview',
  bypassPermissions: 'fullAccess',
}

test('every permission mode maps to its explicit icon kind; unset has no icon', () => {
  assert.deepEqual([...AGENT_PERMISSION_MODES].sort(), Object.keys(EXPECTED).sort(), 'the table covers every mode')
  for (const mode of AGENT_PERMISSION_MODES) {
    assert.equal(permissionIconKindOf(mode), EXPECTED[mode], `${mode} maps to its documented icon kind`)
  }
  assert.equal(permissionIconKindOf(undefined), undefined)
})
