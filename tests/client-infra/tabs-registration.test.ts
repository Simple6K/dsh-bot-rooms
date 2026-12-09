/**
 * client/tabs/registration: version gate (F24), two single tabs without `badge` (C16), disposers
 * bound through ctx.effect, and reveal's throw-safe optional read of `remote.session` (F25, C17).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type {} from 'dsh-better-sidebar'
import type { TabDescriptor } from 'dsh-better-sidebar'
import { registerTabs, revealPath, versionAtLeast } from '../../client/tabs/registration.ts'
import { BETTER_SIDEBAR_MIN_VERSION, TAB_ITEMS_ID, TAB_ITEMS_ORDER, TAB_MEMBERS_ID, TAB_MEMBERS_ORDER } from '../../shared/protocol/constants.ts'

interface Fake {
  ctx: Context
  readonly tabs: TabDescriptor[]
  readonly labels: string[]
  readonly errors: string[]
}

function fakeCtx(t: test.TestContext, version: string, remote: unknown = undefined): Fake {
  const fake: Fake = { ctx: undefined as unknown as Context, tabs: [], labels: [], errors: [] }
  t.mock.method(console, 'error', (message: string) => { fake.errors.push(message) })
  fake.ctx = {
    betterSidebar: {
      version,
      registerTab: (descriptor: TabDescriptor) => {
        if (fake.tabs.some((tab) => tab.id === descriptor.id)) throw new Error(`[dsh-better-sidebar] tab type "${descriptor.id}" already registered`)
        fake.tabs.push(descriptor)
        return () => { fake.tabs.splice(fake.tabs.indexOf(descriptor), 1) }
      },
    },
    effect: (callback: () => () => void, label?: string) => {
      const disposer = callback()
      if (label !== undefined) fake.labels.push(label)
      return disposer
    },
    get: (name: string) => {
      if (name !== 'remote') return undefined
      // cordis throws on a nested read of a service that is not in `inject` (C17)
      if (remote instanceof Error) throw remote
      return remote === undefined ? undefined : { session: remote }
    },
  } as unknown as Context
  return fake
}

const bodies = { items: () => 'items-body', members: () => 'members-body' }
const titles = { items: 'Bot 工单', members: '成员' }

test('versionAtLeast compares numeric major.minor.patch', () => {
  assert.equal(versionAtLeast('0.33.0', BETTER_SIDEBAR_MIN_VERSION), true)
  assert.equal(versionAtLeast('0.33.9', BETTER_SIDEBAR_MIN_VERSION), true)
  assert.equal(versionAtLeast('1.0.0', BETTER_SIDEBAR_MIN_VERSION), true)
  assert.equal(versionAtLeast('0.32.9', BETTER_SIDEBAR_MIN_VERSION), false)
  assert.equal(versionAtLeast('0.33', BETTER_SIDEBAR_MIN_VERSION), true)
  assert.equal(versionAtLeast('garbage', BETTER_SIDEBAR_MIN_VERSION), false)
})

test('registerTabs registers exactly two single tabs (items 40, members 41) without badge, inside ctx.effect', (t) => {
  const fake = fakeCtx(t, '0.33.0')
  assert.equal(registerTabs(fake.ctx, bodies, titles), true)
  assert.deepEqual(fake.tabs.map((tab) => [tab.id, tab.order, tab.single, tab.badge, tab.bottomOnly, tab.hidden]), [
    [TAB_ITEMS_ID, TAB_ITEMS_ORDER, true, undefined, undefined, undefined],
    [TAB_MEMBERS_ID, TAB_MEMBERS_ORDER, true, undefined, undefined, undefined],
  ])
  assert.equal(TAB_ITEMS_ID, 'dsh-bot-rooms:items')
  assert.equal(TAB_MEMBERS_ID, 'dsh-bot-rooms:members')
  assert.equal(fake.tabs[0]?.title, 'Bot 工单')
  assert.deepEqual(fake.labels, ['bot-rooms: items tab', 'bot-rooms: members tab'])
  const ctx = { marker: true } as unknown as Context
  assert.equal(fake.tabs[0]?.component({ ctx } as never), 'items-body')
  assert.equal(fake.tabs[1]?.component({ ctx } as never), 'members-body')
  // the disposers came back through ctx.effect: disposing removes the tab (HMR)
  assert.equal(fake.tabs.length, 2)
  // duplicate ids throw uncaught (F24)
  assert.throws(() => registerTabs(fake.ctx, bodies, titles), /already registered/u)
  assert.equal(fake.tabs.length, 2, 'the second registration attempt did not replace anything')
})

test('an older service logs once and registers nothing (F24)', (t) => {
  const fake = fakeCtx(t, '0.32.0')
  assert.equal(registerTabs(fake.ctx, bodies, titles), false)
  assert.deepEqual(fake.tabs, [])
  assert.deepEqual(fake.labels, [])
  assert.equal(fake.errors.length, 1)
  assert.match(fake.errors[0] ?? '', /0\.32\.0 is older than 0\.33\.0/u)
})

test('revealPath: a throwing or absent remote.session → false; ok=true → true (F25, C17)', async (t) => {
  const throwing = fakeCtx(t, '0.33.0', new Error('cannot get property "remote.session" without inject'))
  assert.equal(await revealPath(throwing.ctx, '/tmp'), false)
  assert.match(throwing.errors[0] ?? '', /remote\.session is unavailable/u)
  const absent = fakeCtx(t, '0.33.0')
  assert.equal(await revealPath(absent.ctx, '/tmp'), false)
  const noFunction = fakeCtx(t, '0.33.0', { somethingElse: true })
  assert.equal(await revealPath(noFunction.ctx, '/tmp'), false)
  assert.equal(noFunction.errors.length, 1)
})

test('revealPath: calls openWorkspacePath({path, action:"reveal"}) and reports the host verdict', async (t) => {
  const calls: unknown[] = []
  const ok = fakeCtx(t, '0.33.0', { openWorkspacePath: async (request: unknown) => { calls.push(request); return { ok: true } } })
  assert.equal(await revealPath(ok.ctx, '/Users/x/repo'), true)
  assert.deepEqual(calls, [{ path: '/Users/x/repo', action: 'reveal' }])
  assert.deepEqual(ok.errors, [])
  const refused = fakeCtx(t, '0.33.0', { openWorkspacePath: async () => ({ ok: false }) })
  assert.equal(await revealPath(refused.ctx, '/nope'), false)
  assert.match(refused.errors[0] ?? '', /ok=false/u)
  const failing = fakeCtx(t, '0.33.0', { openWorkspacePath: async () => { throw new Error('desktop bridge down') } })
  assert.equal(await revealPath(failing.ctx, '/x'), false)
  assert.match(failing.errors[0] ?? '', /desktop bridge down/u)
})
