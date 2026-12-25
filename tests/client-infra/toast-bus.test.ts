/**
 * client/panel/toastBus: the shared toast queue and single-presenter ownership rules behind
 * `toast.tsx` — idempotent host registration, owner handoff on unmount, queue cleanup, dismiss,
 * and the four-item cap.
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import {
  dismissToast,
  notifyToast,
  registerToastHost,
  resetToastBus,
  toastBusSnapshot,
  unregisterToastHost,
} from '../../client/panel/toastBus.ts'

const texts = (): string[] => toastBusSnapshot().toasts.map((toast) => toast.text)

describe('toast bus', () => {
  beforeEach(() => { resetToastBus() })

  it('register/unregister are idempotent under StrictMode-style double mounts', () => {
    const host = Symbol('main')
    registerToastHost(host)
    registerToastHost(host)
    let snapshot = toastBusSnapshot()
    assert.equal(snapshot.hosts.length, 1)
    assert.equal(snapshot.owner, host)

    unregisterToastHost(host)
    unregisterToastHost(host)
    snapshot = toastBusSnapshot()
    assert.equal(snapshot.hosts.length, 0)
    assert.equal(snapshot.owner, undefined)
    assert.equal(snapshot.toasts.length, 0)
  })

  it('hands ownership to the next provider and keeps the queued toast when the owner unmounts', () => {
    const main = Symbol('main')
    const tab = Symbol('tab')
    registerToastHost(main)
    registerToastHost(tab)
    notifyToast('failed', 'error')
    assert.equal(toastBusSnapshot().owner, main)
    assert.equal(toastBusSnapshot().toasts[0]?.kind, 'error')

    unregisterToastHost(main)
    const handover = toastBusSnapshot()
    assert.equal(handover.owner, tab)
    assert.deepEqual(handover.hosts, [tab])
    assert.deepEqual(texts(), ['failed'])
  })

  it('clears the queue when the last provider unmounts', () => {
    const main = Symbol('main')
    const tab = Symbol('tab')
    registerToastHost(main)
    registerToastHost(tab)
    notifyToast('first')
    notifyToast('second')
    unregisterToastHost(tab)
    assert.deepEqual(texts(), ['first', 'second'], 'a non-owner unmount keeps the queue')

    unregisterToastHost(main)
    const snapshot = toastBusSnapshot()
    assert.equal(snapshot.hosts.length, 0)
    assert.equal(snapshot.owner, undefined)
    assert.deepEqual(snapshot.toasts, [])
  })

  it('dismissing an unknown id is a no-op', () => {
    registerToastHost(Symbol('main'))
    notifyToast('keep')
    const before = toastBusSnapshot()
    dismissToast(-1)
    const after = toastBusSnapshot()
    assert.deepEqual(after.toasts, before.toasts)
    assert.equal(after.owner, before.owner)
    assert.deepEqual(after.hosts, before.hosts)
  })

  it('retains only the newest four toasts', () => {
    registerToastHost(Symbol('main'))
    for (const text of ['one', 'two', 'three', 'four', 'five']) notifyToast(text)
    assert.deepEqual(texts(), ['two', 'three', 'four', 'five'])
  })
})
