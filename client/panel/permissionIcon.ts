/**
 * Pure mapping from the room's Claude Code–family permission modes to the dsh permission-icon shape.
 * It is an explicit approximation, not a re-labelling of the dsh sandbox presets (e.g. `default` still
 * asks per action; `dontAsk` never asks but denies what is not allowlisted).
 */
import type { AgentPermissionSettings } from '../../shared/protocol/permission.ts'

export type PermissionIconKind = 'readOnly' | 'workspaceWrite' | 'autoReview' | 'fullAccess'

export function permissionIconKindOf(mode: AgentPermissionSettings['mode']): PermissionIconKind | undefined {
  switch (mode) {
    case 'plan':
    case 'dontAsk':
      return 'readOnly'
    case 'default':
    case 'acceptEdits':
      return 'workspaceWrite'
    case 'auto':
      return 'autoReview'
    case 'bypassPermissions':
      return 'fullAccess'
    default:
      return undefined
  }
}
