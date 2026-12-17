/**
 * client/tabs/registration `pickDirectory` / `hasDirectoryPicker` (design 003): dsh's own directory
 * picker read through a guarded `ctx.get('uiWorkspace')` — present → the chosen path or null on cancel;
 * absent or throwing → `undefined` and no button, never a thrown error and never a path.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { hasDirectoryPicker, pickDirectory } from '../../client/tabs/registration.ts'

type Get = (name: string) => unknown

const ctxOf = (get: Get): { readonly get: Get } => ({ get })

describe('directory picker (design 003)', () => {
  it('a client with the picker returns the chosen path, null when the person cancels, and reports itself', async () => {
    const calls: string[] = []
    const ctx = ctxOf((name) => name === 'uiWorkspace' ? { pickDirectory: async () => { calls.push('pick'); return '/Users/x/proj' } } : undefined)
    assert.equal(hasDirectoryPicker(ctx), true)
    assert.equal(await pickDirectory(ctx), '/Users/x/proj')
    assert.deepEqual(calls, ['pick'])
    const cancelled = ctxOf(() => ({ pickDirectory: async () => null }))
    assert.equal(await pickDirectory(cancelled), null)
  })

  it('no uiWorkspace service, a service without the method, or a get() that throws → undefined, and no button', async () => {
    assert.equal(await pickDirectory(ctxOf(() => undefined)), undefined)
    assert.equal(hasDirectoryPicker(ctxOf(() => undefined)), false)
    assert.equal(await pickDirectory(ctxOf(() => ({ listDirectory: () => undefined }))), undefined)
    assert.equal(hasDirectoryPicker(ctxOf(() => ({ listDirectory: () => undefined }))), false)
    assert.equal(await pickDirectory(ctxOf(() => null)), undefined)
    const throwing = ctxOf(() => { throw new Error('cannot get property without inject') })
    assert.equal(await pickDirectory(throwing), undefined)
    assert.equal(hasDirectoryPicker(throwing), false)
  })

  it('a picker that fails reports undefined (a toast), never a path and never a throw', async () => {
    const failing = ctxOf(() => ({ pickDirectory: async () => { throw new Error('directory picker failed: no chooser') } }))
    assert.equal(hasDirectoryPicker(failing), true, 'the method is there; only the pick fails')
    assert.equal(await pickDirectory(failing), undefined)
  })
})
