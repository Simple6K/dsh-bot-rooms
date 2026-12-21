/**
 * Final host review (2026-12-11) through the real composition root: the global pending count is
 * released exactly once on every path that never delivers (F3 / F4 open failure, I20 member left,
 * F17 exhaustion; I17), F3 / F4 count their attempt so `retry` stays bounded (F1), F2 settles a
 * timeout as `failed`, F17 settles exhausted replays, a partial hand-off resumes on retry (F31 /
 * F34), a stale approval card is cancelled at startup (design 4.3), the wake handler's F32
 * verdicts reach the pump, a human answer reaches the owner's wake body (design 1.5 ask row) and a
 * member removed between reserve and delivery is not delivered to (I20).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import type { Post } from '../../shared/domain/types.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { turnKey } from '../../host/storage/records.ts'
import { BackendOpenError } from '../../host/ports.ts'
import { commandId, createAppHarness, disposeAll, tick, waitFor, type AppHarness } from '../helpers/app-harness.ts'

const human = { kind: 'human' as const }

async function roomWithBots(h: AppHarness, names: readonly string[], replyMode: 'mentions' | 'bot' | 'all' = 'mentions') {
  const { facade } = h.app()
  const bots = []
  for (const name of names) bots.push(await facade.bots.create({ name }))
  const room = await facade.rooms.create({
    name: `room-${names.join('-')}`, memberIds: bots.map((bot) => bot.id), replyMode,
    ...(replyMode === 'bot' ? { designatedBotId: bots[0]?.id } : {}),
  })
  return { bots, room }
}

const systemPosts = async (h: AppHarness, roomId: string) => (await h.app().facade.posts.page(roomId)).filter((post) => post.kind === 'system')

describe('final review · scheduler (I17 / F1 / F2 / F3 / F4 / F17 / I20)', () => {
  it('block: a backend that fails to open releases the global reservation every time — N failures leave pendingCount() at 0, and the notice lands', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const [{ bots, room }] = [await roomWithBots(h, ['Alice'])]
      h.backend.openError = new BackendOpenError('config', false, 'agent misconfigured')
      const failures = 5
      for (let i = 0; i < failures; i += 1) {
        await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice nope', commandId: commandId() })
      }
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === failures && turns.every((turn) => turn.state === 'failed'), 'every turn failed')
      await waitFor(() => h.app().turns.pendingCount(), (count) => count === 0, 'pending count back to zero')
      const posts = await waitFor(() => systemPosts(h, room.id), (list) => list.length >= failures, 'one notice per failure')
      assert.equal(posts.filter((post) => post.text.includes('回合失败') && post.text.includes('agent misconfigured')).length, failures)
      assert.equal(h.backend.deliveries.length, 0, 'nothing was delivered')
      // The cap is whole again: a later post is accepted the moment the backend recovers.
      h.backend.openError = undefined
      h.backend.script = () => 'back'
      const later = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice again', commandId: commandId() })
      await waitFor(() => facade.turns.get(later.turns[0]!.operationId)!.state, (state) => state === 'done', 'recovered turn')
      assert.equal(h.app().turns.pendingCount(), 0)
      void bots
    } finally {
      await h.cleanup()
    }
  })

  it('F3 / F4: an open failure counts as an attempt, so three of them exhaust the human retry (F1 `attempts < 3`)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      h.backend.openError = new BackendOpenError('config', false, 'agent misconfigured')
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice nope', commandId: commandId() })
      const opId = posted.turns[0]!.operationId
      await waitFor(() => facade.turns.get(opId)!.state, (state) => state === 'failed', 'first failure')
      assert.equal(facade.turns.get(opId)!.attempts, 1)
      for (let attempt = 2; attempt <= LIMITS.turnAttemptsMax; attempt += 1) {
        await facade.turns.retry(opId)
        await waitFor(() => facade.turns.get(opId)!.attempts, (count) => count === attempt, `attempt ${String(attempt)} counted`)
        assert.equal(facade.turns.get(opId)!.state, 'failed')
      }
      await assert.rejects(facade.turns.retry(opId), (error: unknown) => error instanceof BotRoomsError && error.code === 'InternalError' && /attempts 3 >= 3/u.test(error.message))
      assert.equal(h.app().turns.pendingCount(), 0, 'every failed attempt gave its reservation back')
      assert.equal(h.backend.deliveries.length, 0)
    } finally {
      await h.cleanup()
    }
  })

  it('F2: a turn that runs out of its budget is settled `failed` with a timeout notice (retryable), not `cancelled`', async () => {
    const h = await createAppHarness({ turnRunMaxMs: 60 })
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      h.backend.script = () => new Promise<string>(() => undefined)
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice take your time', commandId: commandId() })
      const opId = posted.turns[0]!.operationId
      await waitFor(() => facade.turns.get(opId)?.state, (state) => state === 'failed', 'timeout settled as failed')
      assert.equal(h.app().turns.recordOf(opId)?.error, 'timeout')
      const posts = await waitFor(() => systemPosts(h, room.id), (list) => list.some((post) => post.text.includes('已超时取消')), 'timeout notice')
      // Design 008 K12: the idle wording names the silence budget, and the ceiling has a wording of its own.
      assert.ok(posts.some((post) => post.text.includes(`已超时取消（${String(Math.round(LIMITS.turnRunMaxMs / 60_000))} 分钟没有新输出），可点「重试」`)))
      assert.equal(posts.some((post) => post.text.includes('超过运行时长上限')), false)
      assert.equal(posts.some((post) => post.text.includes('已取消（timeout）')), false)
      // Like any failed turn, a human may retry it.
      h.backend.script = () => 'made it'
      await facade.turns.retry(opId)
      await waitFor(() => facade.turns.get(opId)?.state, (state) => state === 'done', 'retried after the timeout')
      assert.equal(h.app().turns.pendingCount(), 0)
    } finally {
      await h.cleanup()
    }
  })

  it('F17: a reserved turn that already used its replays is settled `failed` with a notice at startup instead of spinning `reserved`', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      h.backend.script = () => new Promise<string>(() => undefined)
      const first = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice wait', commandId: commandId() })
      const second = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice and then', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'first delivery')
      // The second turn is `reserved`; three earlier replays of it are recorded by hand (a crash each time).
      const exhausted = second.turns[0]!.operationId
      await h.app().storage.turns.update(turnKey(exhausted), (record) => ({ ...record, attempts: LIMITS.turnAttemptsMax }))
      await h.restart()
      await waitFor(() => h.app().facade.turns.get(exhausted)?.state, (state) => state === 'failed', 'exhausted replay settled')
      assert.match(h.app().turns.recordOf(exhausted)?.error ?? '', /replayed 3 times/u)
      const posts = await waitFor(() => systemPosts(h, room.id), (list) => list.some((post) => post.text.includes('重放 3 次')), 'replay notice')
      assert.ok(posts.some((post) => post.text.includes('重放 3 次仍未完成')))
      await waitFor(() => h.app().turns.pendingCount(), (count) => count === 0, 'reservations released')
      assert.equal(h.backend.deliveries.some((delivery) => delivery.input.operationId === exhausted), false, 'not replayed a fourth time')
      void first
    } finally {
      await h.cleanup()
    }
  })

  it('F17: the startup replay keeps at most `replayConcurrencyMax` turns in flight (design 5.2); the rest wait for a slot', async () => {
    const h = await createAppHarness()
    try {
      const { room } = await roomWithBots(h, Array.from({ length: LIMITS.membersPerRoomMax }, (_, i) => `bot-${String(i)}`), 'all')
      h.backend.script = () => new Promise<string>(() => undefined)
      // 11 rounds → 10 delivered (held) + 100 reserved; a restart replays the reserved ones, 8 at a time.
      const rounds = LIMITS.globalPendingTurnsMax / LIMITS.membersPerRoomMax + 1
      for (let i = 0; i < rounds; i += 1) {
        await h.app().facade.rooms.post({ roomId: room.id, authorId: 'human', text: `round ${String(i)}`, commandId: commandId() })
      }
      await waitFor(() => h.backend.deliveries.length, (n) => n === LIMITS.membersPerRoomMax, 'the ten first deliveries')
      assert.equal(h.app().turns.pendingCount(), LIMITS.globalPendingTurnsMax)
      const before = h.backend.deliveries.length
      await h.restart()
      await waitFor(() => h.backend.deliveries.length, (n) => n === before + LIMITS.replayConcurrencyMax, 'eight replays in flight')
      await new Promise((resolve) => { setTimeout(resolve, 100) })
      assert.equal(h.backend.deliveries.length, before + LIMITS.replayConcurrencyMax, 'the ninth and tenth bots wait for a replay slot')
      assert.equal(h.app().turns.pendingCount(), LIMITS.globalPendingTurnsMax - LIMITS.replayConcurrencyMax, 'each replayed turn released exactly one reservation')
      const replayed = new Set(h.backend.deliveries.slice(before).map((delivery) => delivery.botId))
      assert.equal(replayed.size, LIMITS.replayConcurrencyMax, 'one replay per bot (the per-bot slot holds on top of the cap)')
    } finally {
      await h.cleanup()
    }
  })

  it('I20: a member removed between reserve and delivery keeps no claim on the room — the turn is cancelled, not delivered, and the reservation is released', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, room } = await roomWithBots(h, ['Alice', 'Bob'])
      let release: (() => void) | undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      h.backend.script = () => gate.then(() => 'done')
      const first = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice one', commandId: commandId() })
      const second = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice two', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'first delivery')
      assert.equal(facade.turns.get(second.turns[0]!.operationId)!.state, 'reserved')
      await facade.rooms.removeMember(room.id, bots[0]!.id)
      release!()
      const leftId = second.turns[0]!.operationId
      await waitFor(() => facade.turns.get(leftId)?.state, (state) => state === 'cancelled', 'second turn cancelled')
      assert.equal(h.app().turns.recordOf(leftId)?.error, 'bot left the room')
      await waitFor(() => h.app().turns.pendingCount(), (count) => count === 0, 'reservation released')
      assert.equal(h.backend.deliveries.length, 1, 'the removed member was never delivered the second turn')
      assert.equal(facade.turns.get(first.turns[0]!.operationId)?.state, 'done')
      await waitFor(() => systemPosts(h, room.id), (list) => list.some((post) => post.text.includes('bot left the room')), 'the room learns why')
    } finally {
      await h.cleanup()
    }
  })

  it('cancelling a reserved turn releases its reservation exactly once (I17)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      let release: (() => void) | undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      h.backend.script = () => gate.then(() => 'done')
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice one', commandId: commandId() })
      const second = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice two', commandId: commandId() })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'first delivery')
      assert.equal(h.app().turns.pendingCount(), 1)
      await facade.turns.cancel(second.turns[0]!.operationId)
      assert.equal(facade.turns.get(second.turns[0]!.operationId)!.state, 'cancelled')
      assert.equal(h.app().turns.pendingCount(), 0)
      release!()
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'no second delivery')
      await waitFor(() => facade.turns.list(room.id).every((turn) => turn.state !== 'delivered'), (all) => all, 'first done')
      assert.equal(h.app().turns.pendingCount(), 0, 'not released twice')
    } finally {
      await h.cleanup()
    }
  })
})

describe('final review · rooms (F31 / F34 / design 4.3 / F32 / I10)', () => {
  it('F31: when the second target cannot be reserved, the retry delivers both targets — the first is not dropped', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { alice, bob, carol, room } = await (async () => {
        const { facade } = h.app()
        const alice = await facade.bots.create({ name: 'Alice' })
        const bob = await facade.bots.create({ name: 'Bob' })
        const carol = await facade.bots.create({ name: 'Carol' })
        const room = await facade.rooms.create({ name: 'handoff-partial', memberIds: [alice.id, bob.id, carol.id], replyMode: 'mentions' })
        return { alice, bob, carol, room }
      })()
      h.backend.script = (botId) => (botId === alice.id ? 'please @Bob @Carol take this' : 'here')
      // Leave exactly one slot in the global count: the first target reserves, the second overflows.
      const inflated = LIMITS.globalPendingTurnsMax - 1
      assert.equal(h.app().turns.addPending(inflated), true)
      const posted = await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice please', commandId: commandId() })
      const incomplete = await waitFor(() => systemPosts(h, room.id), (list) => list.some((post) => post.text.includes('交接未完成')), 'incomplete notice')
      const notice = incomplete.find((post) => post.text.includes('交接未完成'))!.notice
      assert.deepEqual(notice, { kind: 'handoff-incomplete', turnOpId: posted.turns[0]!.operationId })
      const bobTurn = facade.turns.list(room.id).find((turn) => turn.botId === bob.id)!
      assert.equal(bobTurn.state, 'reserved', 'the first target stays reserved for the retry (not dropped, not pushed without its mail)')
      assert.equal(facade.turns.list(room.id).some((turn) => turn.botId === carol.id), false)
      assert.equal(facade.turns.get(posted.turns[0]!.operationId)!.handoffEvaluated, false)
      assert.equal(h.app().storage.mails.list().length, 0, 'nobody is committed (F31)')
      await tick()
      assert.equal(h.backend.deliveries.some((delivery) => delivery.botId === bob.id), false)
      // The human clicks 「重试交接」once the count has room again.
      h.app().turns.releasePending(inflated)
      await facade.rooms.enqueue({ type: 'handoff-eval', roomId: room.id, turnOpId: posted.turns[0]!.operationId }, 'user')
      await waitFor(() => facade.turns.list(room.id), (turns) => [bob.id, carol.id].every((botId) => turns.some((turn) => turn.botId === botId && turn.state === 'done')), 'both targets delivered')
      assert.deepEqual(facade.turns.get(posted.turns[0]!.operationId)!.handedTo, [bob.id, carol.id])
      assert.equal(h.backend.deliveries.filter((delivery) => delivery.botId === bob.id).length, 1, 'exactly once each')
      assert.equal(h.backend.deliveries.filter((delivery) => delivery.botId === carol.id).length, 1)
      const bobInput = h.backend.deliveries.find((delivery) => delivery.botId === bob.id)!.input
      assert.ok(bobInput.body.includes('Alice mentioned you with @Bob'), 'the retried run committed the mail before delivery')
      await waitFor(() => h.app().turns.pendingCount(), (count) => count === 0, 'count back to zero')
      void alice
    } finally {
      await h.cleanup()
    }
  })

  it('design 4.3 审批等待表: a card still `pending` after a restart is cancelled (no resolver can answer it)', async () => {
    const h = await createAppHarness()
    try {
      const { room } = await roomWithBots(h, ['Alice'])
      const stale = await h.app().facade.posts.append(room.id, {
        id: 'p_stale_approval', roomId: room.id, author: { kind: 'bot', botId: 'ghost', name: 'Ghost' }, kind: 'card', text: 'bash',
        createdAt: Date.now(), commandId: undefined, card: { type: 'approval', state: 'pending', callId: 'stale-1', toolName: 'bash' },
        itemId: undefined, dispatchId: undefined, turnOpId: 'turn:old',
      })
      const answered = await h.app().facade.posts.append(room.id, {
        id: 'p_old_approval', roomId: room.id, author: { kind: 'bot', botId: 'ghost', name: 'Ghost' }, kind: 'card', text: 'bash',
        createdAt: Date.now(), commandId: undefined, card: { type: 'approval', state: 'allowed', callId: 'old-1', toolName: 'bash', decision: 'allow' },
        itemId: undefined, dispatchId: undefined, turnOpId: 'turn:older',
      })
      await h.restart()
      assert.equal(h.app().facade.posts.get(stale.id)?.card?.state, 'cancelled')
      assert.equal(h.app().facade.posts.get(answered.id)?.card?.state, 'allowed', 'a decided card is left alone')
      assert.equal(h.app().facade.approval.pending().length, 0)
    } finally {
      await h.cleanup()
    }
  })

  it('F32: with the global count full the wake is neither marked sent nor given up — it stays owed with attempts+1 for the F26 backoff', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      // The first wake is delivered and held (its reservation is released); the count is then filled by hand.
      h.backend.script = () => new Promise<string>(() => undefined)
      const item = await facade.items.create({ roomId: room.id, ownerBotId: (await facade.bots.list())[0]!.id, title: 'Report', actor: human })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'first wake delivered')
      assert.equal(h.app().turns.pendingCount(), 0)
      assert.equal(h.app().turns.addPending(LIMITS.globalPendingTurnsMax), true)
      const second = await facade.items.append(item.id, { kind: 'commented', data: { text: 'and this' }, mail: true }, human)
      void second
      const owed = (await waitFor(() => facade.items.events(item.id)[1]?.mail, (mail) => mail !== null && mail !== undefined && mail.state === 'owed' && mail.attempts === 1, 'mail re-owed once'))!
      assert.equal(owed.state, 'owed')
      assert.equal(owed.attempts, 1)
      assert.ok((owed.nextAt ?? 0) > Date.now() - 1, 'the next try is backed off')
      assert.equal(facade.turns.list(room.id).length, 1, 'only the first wake turn exists')
      await tick()
      assert.equal(facade.items.events(item.id)[1]!.mail?.state, 'owed', 'not overwritten with sent')
    } finally {
      await h.cleanup()
    }
  })

  it('F32: when the owner has left the room the wake is given up at once with a 「重发」 notice, and the pump does not mark it sent', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, room } = await roomWithBots(h, ['Alice'])
      // The first wake is delivered and held; the owner leaves; the next mailed event wakes nobody.
      h.backend.script = () => new Promise<string>(() => undefined)
      const item = await facade.items.create({ roomId: room.id, ownerBotId: bots[0]!.id, title: 'Report', actor: human })
      await waitFor(() => h.backend.deliveries.length, (n) => n === 1, 'first wake delivered')
      await facade.rooms.removeMember(room.id, bots[0]!.id)
      await facade.items.append(item.id, { kind: 'commented', data: { text: 'while you were away' }, mail: true }, human)
      const eventId = facade.items.events(item.id)[1]!.id
      const failed = (await waitFor(() => facade.items.events(item.id)[1]?.mail, (mail) => mail?.state === 'failed', 'mail failed'))!
      assert.equal(failed.attempts, LIMITS.mailRetryMax)
      const posts = await waitFor(() => systemPosts(h, room.id), (list) => list.some((post) => post.text.includes('已不在房间，事件未唤醒')), 'owner-left notice')
      const notice = posts.find((post) => post.text.includes('已不在房间，事件未唤醒'))!.notice
      assert.deepEqual(notice, { kind: 'mail-failed', itemId: item.id, eventId })
      assert.equal(posts.filter((post) => (post.notice?.kind ?? '') === 'mail-failed').length, 1, 'one give-up notice, naming the real reason')
      assert.equal(facade.turns.list(room.id).length, 1, 'no wake turn for the departed owner')
      assert.equal(facade.items.events(item.id)[0]!.mail?.state, 'sent')
      // Resend refuses while the owner is away, and works once the member is back.
      await assert.rejects(h.app().items.resend(item.id, eventId), (error: unknown) => error instanceof BotRoomsError && error.code === 'NotMember')
      await facade.rooms.addMember(room.id, bots[0]!.id)
      await h.app().items.resend(item.id, eventId)
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 2 && turns.some((turn) => turn.state === 'delivered'), 'resent wake queued behind the held turn')
      // The pump marks the mail sent after the wake command returns (same race as V-11's A5 / F12): wait for the projection, never read it at once.
      const resent = (await waitFor(() => facade.items.events(item.id)[1]?.mail, (mail) => mail?.state === 'sent', 'resent mail marked sent'))!
      assert.equal(resent.state, 'sent')
    } finally {
      await h.cleanup()
    }
  })

  it('addMember of a member already in the room is invalidRequest (NotMember keeps meaning "is not a member")', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, room } = await roomWithBots(h, ['Alice'])
      await assert.rejects(facade.rooms.addMember(room.id, bots[0]!.id), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest' && /already a member/u.test(error.message))
    } finally {
      await h.cleanup()
    }
  })

  it('I21: setting and clearing the room default path writes the rooms table only — no bot is saved and no member workingDirs change', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const { bots, room } = await roomWithBots(h, ['Alice', 'Bob'])
      await facade.bots.update(bots[0]!.id, { workingDirs: ['/tmp/alice-own'] })
      const before = h.logs.length
      await facade.rooms.setDefaultWorkingDir(room.id, '/tmp/room-default')
      await facade.rooms.setDefaultWorkingDir(room.id, undefined)
      await facade.rooms.setDefaultWorkingDir(room.id, '/tmp/room-default')
      assert.deepEqual(facade.bots.get(bots[0]!.id)!.workingDirs, ['/tmp/alice-own'], "the member's own directory is untouched")
      assert.deepEqual(facade.bots.get(bots[1]!.id)!.workingDirs, [], 'the other member gets nothing')
      assert.equal(facade.rooms.get(room.id)!.defaultWorkingDir, '/tmp/room-default')
      assert.equal(h.logs.slice(before).filter((entry) => entry.event === 'bot.saved' || entry.event.startsWith('bot.')).length, 0, 'no write event on the bots table')
      assert.equal(h.logs.slice(before).filter((entry) => entry.event === 'room.defaultWorkingDir.set').length, 3)
      await assert.rejects(facade.rooms.setDefaultWorkingDir(room.id, 'relative/path'), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
    } finally {
      await h.cleanup()
    }
  })
})

describe('final review · items (design 1.5 ask row, C10)', () => {
  it('the human\'s answer reaches the owner\'s wake body by name (not the bare event kind)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const alice = await facade.bots.create({ name: 'Alice' })
      const room = await facade.rooms.create({ name: 'answers', memberIds: [alice.id], replyMode: 'mentions' })
      let itemId = ''
      h.backend.script = async (_botId, input) => {
        if (input.trigger.kind === 'post') {
          itemId = (await facade.items.create({ roomId: room.id, ownerBotId: alice.id, title: 'Ask me', actor: { kind: 'bot', botId: alice.id } })).id
          await facade.items.ask(itemId, [{ prompt: 'Which branch?', options: ['main', 'dev'], multi: undefined, recommended: 1 }], { kind: 'bot', botId: alice.id })
          return 'asked'
        }
        return 'thanks'
      }
      await facade.rooms.post({ roomId: room.id, authorId: 'human', text: '@Alice start', commandId: commandId() })
      await waitFor(() => (itemId === '' ? undefined : h.app().items.recordOf(itemId)?.ask?.state), (state) => state === 'open', 'ask open')
      await facade.rooms.enqueue({ type: 'item-answer', roomId: room.id, itemId, answers: ['dev'] }, 'user')
      await waitFor(() => facade.turns.list(room.id), (turns) => turns.length === 2 && turns[1]!.state === 'done', 'owner woken by the answer')
      const body = h.backend.deliveries[1]!.input.body
      assert.ok(body.includes('Update to your work item "Ask me"'), body)
      assert.ok(body.includes('人已回答：dev'), `the answer itself is in the wake body:\n${body}`)
      assert.equal(body.includes('\ncommented'), false)
      const answered = facade.items.events(itemId).find((event) => event.kind === 'commented')!
      assert.deepEqual(answered.data.answers, ['dev'])
      assert.equal(answered.data.note, '人已回答：dev')
    } finally {
      await h.cleanup()
    }
  })
})

/**
 * H-21: behind a full system queue the caller parks on a bounded waiter list instead of a timer
 * poll — at most `roomSystemQueueMax` waiters, admitted in order, the next one refused at once;
 * `dispose()` rejects every parked command (nothing outlives the plugin). The executor is blocked
 * by holding its first `system-post` inside `posts.append`.
 */
describe('final review · rooms executor (H-21: bounded wait list behind a full system queue)', () => {
  const cap = LIMITS.roomSystemQueueMax
  type Verdict = { readonly n: number; readonly outcome: string }
  const send = (h: AppHarness, roomId: string, n: number): Promise<Verdict> =>
    h.app().facade.rooms.enqueue({ type: 'system-post', roomId, text: `sys ${n}` }, 'system').then(
      () => ({ n, outcome: 'ok' }),
      (error: unknown) => ({ n, outcome: error instanceof BotRoomsError ? `${error.code}: ${error.message}` : String(error) }),
    )

  /** Blocks the room executor on `posts.append`; `release()` lets the held command go. */
  async function blockExecutor(h: AppHarness, roomId: string) {
    const posts = h.app().facade.posts
    const append = posts.append
    let gated = true
    let release = (): void => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    posts.append = (id, post) => {
      const run = (): Promise<Post> => append(id, post)
      return gated && id === roomId ? gate.then(run) : run()
    }
    const held = send(h, roomId, 0)
    await tick()
    await tick()
    return {
      held,
      parked: Array.from({ length: cap * 2 }, (_, i) => send(h, roomId, i + 1)),
      release: () => { gated = false; release() },
    }
  }

  it(`a full system queue parks at most ${cap} waiters and admits them in order; the next one is RoomQueueFull at once`, async () => {
    const h = await createAppHarness()
    let release = (): void => undefined
    try {
      const { facade } = h.app()
      const { room } = await roomWithBots(h, ['Alice'])
      const blocked = await blockExecutor(h, room.id)
      release = blocked.release
      await tick()
      await tick()
      assert.equal((await facade.posts.page(room.id)).length, 0, 'nothing lands while the executor is held')
      const oneTooMany = await send(h, room.id, cap * 2 + 1)
      assert.match(oneTooMany.outcome, /^RoomQueueFull: .*16 system waiters$/u)
      release()
      const verdicts = await Promise.all([blocked.held, ...blocked.parked])
      assert.deepEqual(verdicts.map((verdict) => verdict.outcome), Array.from({ length: cap * 2 + 1 }, () => 'ok'))
      assert.deepEqual((await facade.posts.page(room.id)).map((post) => post.text), Array.from({ length: cap * 2 + 1 }, (_, i) => `sys ${i}`), 'first come, first admitted')
      assert.equal((await send(h, room.id, 99)).outcome, 'ok', 'the queue is whole again')
    } finally {
      release()
      await h.cleanup()
    }
  })

  it('dispose() rejects every parked system command without a hang; the restarted app serves the room again', async () => {
    const h = await createAppHarness()
    let release = (): void => undefined
    try {
      const { room } = await roomWithBots(h, ['Alice'])
      const blocked = await blockExecutor(h, room.id)
      release = blocked.release
      await tick()
      await tick()
      await h.restart()
      const verdicts = await Promise.all(blocked.parked)
      assert.ok(verdicts.every((verdict) => verdict.outcome === 'InternalError: InternalError: plugin disposed'), JSON.stringify(verdicts))
      assert.equal((await send(h, room.id, 50)).outcome, 'ok', 'the new executor drains')
      assert.deepEqual((await h.app().facade.posts.page(room.id)).map((post) => post.text), ['sys 50'])
    } finally {
      release()
      await h.cleanup()
    }
  })
})

process.on('beforeExit', () => { void disposeAll() })
