/**
 * S1 host/bots: table `bots` + home directory (decision 13, I9, I13, F28).
 */
import assert from 'node:assert/strict'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { createBots } from '../../host/bots/index.ts'
import { cleanupHomes, createHarness, type Harness } from '../storage/helpers/harness.ts'
import { createAppHarness } from '../helpers/app-harness.ts'

describe('host/bots (S1)', () => {
  it('create puts the home under $DSH_HOME/data/dsh-bot-rooms/bots/<id>/ with SOUL.md, MEMORY.md and skills/; names are unique case-insensitively (I9)', async () => {
    const h: Harness = await createHarness()
    try {
      const storage = await h.open()
      const bots = createBots({ storage })
      const bot = await bots.create({ name: 'Alice', workingDirs: ['/tmp/a'] })
      assert.equal(bot.homeDir, join(h.home, 'data', 'dsh-bot-rooms', 'bots', bot.id))
      assert.equal(bot.homeDir.endsWith('/'), false)
      assert.ok((await stat(join(bot.homeDir, 'SOUL.md'))).isFile())
      assert.ok((await stat(join(bot.homeDir, 'MEMORY.md'))).isFile())
      assert.ok((await stat(join(bot.homeDir, 'skills'))).isDirectory())
      assert.deepEqual(bot.workingDirs, ['/tmp/a'])
      assert.deepEqual(bot.agent, { kind: 'dsh-agent' })
      await assert.rejects(bots.create({ name: 'alice' }), (error: unknown) => error instanceof BotRoomsError && error.code === 'NameTaken')
      const renamed = await bots.update(bot.id, { name: 'Alicia', paused: true })
      assert.equal(renamed.name, 'Alicia')
      assert.equal(renamed.paused, true)
      assert.equal(storage.bots.get(bot.id)?.homeDir, bot.homeDir)
    } finally {
      await h.cleanup()
      await cleanupHomes()
    }
  })

  it('appendMemory is serial per bot, idempotent per opKey, caps the queue at 16 and trims deltas (I13, F28)', async () => {
    const h: Harness = await createHarness()
    try {
      const storage = await h.open()
      const bots = createBots({ storage })
      const bot = await bots.create({ name: 'Mem' })
      const first = bots.appendMemory(bot.id, 'one', 'op-1')
      const again = bots.appendMemory(bot.id, 'one', 'op-1')
      assert.equal(first, again)
      await first
      await bots.appendMemory(bot.id, 'two', 'op-2')
      await bots.appendMemory(bot.id, 'x'.repeat(LIMITS.memoryDeltaMax + 500), 'op-3')
      const memory = await bots.readMemory(bot.id)
      assert.ok(memory.startsWith('one\n\ntwo'))
      assert.ok(memory.endsWith('[已截断]'))
      assert.equal(memory.length < LIMITS.memoryDeltaMax * 2 + 20, true)
      // A full queue refuses instead of dropping silently.
      const blocked = Array.from({ length: LIMITS.memoryQueueMax }, (_, i) => bots.appendMemory(bot.id, `m${String(i)}`, `op-${String(10 + i)}`))
      await assert.rejects(bots.appendMemory(bot.id, 'overflow', 'op-overflow'), (error: unknown) => error instanceof BotRoomsError && error.code === 'MemoryWriteFailed')
      await Promise.all(blocked)
      assert.ok((await bots.readMemory(bot.id)).includes('overflow') === false)
    } finally {
      await h.cleanup()
      await cleanupHomes()
    }
  })

  it('writeSoul rejects above 8 000 code units; importPack writes SOUL / MEMORY / a skill (reserved import surface)', async () => {
    const h: Harness = await createHarness()
    try {
      const storage = await h.open()
      const bots = createBots({ storage })
      const bot = await bots.create({ name: 'Soul' })
      await assert.rejects(bots.writeSoul(bot.id, 'x'.repeat(LIMITS.soulMax + 1)), (error: unknown) => error instanceof BotRoomsError && error.code === 'SoulTooLong')
      await bots.writeSoul(bot.id, 'You are Soul.')
      assert.equal(await bots.readSoul(bot.id), 'You are Soul.')
      await bots.importPack(bot.id, { soul: 'Imported', memory: 'remembered', skills: [{ name: 'review', content: '# review' }] })
      assert.equal(await bots.readSoul(bot.id), 'Imported')
      assert.equal(await bots.readMemory(bot.id), 'remembered')
      assert.equal(await readFile(join(bot.homeDir, 'skills', 'review', 'SKILL.md'), 'utf8'), '# review')
      await assert.rejects(bots.importPack(bot.id, { skills: [{ name: '../evil', content: 'x' }] }), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
    } finally {
      await h.cleanup()
      await cleanupHomes()
    }
  })

  it('importPack\'s whole-file MEMORY write runs in the per-bot serial queue (I13): an append in flight is not overwritten by it, nor the import by the append', async () => {
    const h: Harness = await createHarness()
    try {
      const storage = await h.open()
      const bots = createBots({ storage })
      const bot = (await bots.create({ name: 'Serial' })).id
      // The first MEMORY write (the append's read-modify-write) is held after its read; a direct import would land in between.
      const original = storage.home.writeMemory.bind(storage.home)
      let writes = 0
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => { release = resolve })
      storage.home.writeMemory = async (botId: string, text: string) => {
        writes += 1
        if (writes === 1) await gate
        return original(botId, text)
      }
      const append = bots.appendMemory(bot, 'appended line', 'op-a')
      await new Promise((resolve) => { setTimeout(resolve, 10) })
      const imported = bots.importPack(bot, { memory: 'PACK' })
      await new Promise((resolve) => { setTimeout(resolve, 10) })
      assert.equal(writes, 1, 'the import waited for the append instead of writing around it')
      release()
      await Promise.all([append, imported])
      assert.equal(await bots.readMemory(bot), 'PACK', 'last write wins, and nothing was lost in between')
      assert.equal(writes, 2)
      // The import shares the queue bound: a full queue refuses it like an append.
      const blocked = Array.from({ length: LIMITS.memoryQueueMax }, (_, i) => bots.appendMemory(bot, `m${String(i)}`, `opq-${String(i)}`))
      await assert.rejects(bots.importPack(bot, { memory: 'PACK 2' }), (error: unknown) => error instanceof BotRoomsError && error.code === 'MemoryWriteFailed')
      await Promise.all(blocked)
    } finally {
      await h.cleanup()
      await cleanupHomes()
    }
  })

  it('a bot that sits in a room cannot be removed (BotInRoom)', async () => {
    const h = await createAppHarness()
    try {
      const { facade } = h.app()
      const bot = await facade.bots.create({ name: 'InRoom' })
      await facade.rooms.create({ name: 'r', memberIds: [bot.id], replyMode: 'mentions' })
      // Design 002 B1: the message names the room(s) so the client can list them.
      await assert.rejects(facade.bots.remove(bot.id), (error: unknown) => error instanceof BotRoomsError && error.code === 'BotInRoom' && error.message.endsWith(`: ${bot.id}: r`))
      await facade.rooms.removeMember((facade.rooms.list()[0] as { id: string }).id, bot.id)
      await facade.bots.remove(bot.id)
      assert.equal(facade.bots.get(bot.id), undefined)
    } finally {
      await h.cleanup()
    }
  })

  it('#33: removing a bot renames its home aside as <id>.removed-<ms> — SOUL / MEMORY survive, nothing reads it; a bot without a home is a no-op', async () => {
    const h: Harness = await createHarness()
    try {
      const storage = await h.open()
      const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
      const bots = createBots({ storage, log: (event, data) => { logs.push({ event, data }) } })
      const alice = await bots.create({ name: 'Alice' })
      await bots.writeSoul(alice.id, 'Keep me')
      await storage.home.writeMemory(alice.id, 'remembered')
      const bare = await bots.create({ name: 'Bare' })
      await storage.home.remove(bare.id)
      await bots.remove(alice.id)
      await bots.remove(bare.id)
      const homes = join(h.home, 'data', 'dsh-bot-rooms', 'bots')
      await assert.rejects(stat(join(homes, alice.id)), 'the live home is gone under its old name')
      const aside = (await readdir(homes)).filter((name) => name.startsWith(`${alice.id}.removed-`))
      assert.equal(aside.length, 1, 'exactly one archived home')
      assert.equal(await readFile(join(homes, aside[0]!, 'SOUL.md'), 'utf8'), 'Keep me')
      assert.match(await readFile(join(homes, aside[0]!, 'MEMORY.md'), 'utf8'), /remembered/u)
      assert.deepEqual(logs.filter((entry) => entry.event === 'bot.homeArchived').map((entry) => entry.data.botId), [alice.id], 'a bot without a home logs nothing')
      // The archived home is not a bot: a fresh bot with a new id never lands inside it.
      const cara = await bots.create({ name: 'Cara' })
      assert.ok((await stat(join(homes, cara.id, 'SOUL.md'))).isFile())
      assert.equal((await readdir(homes)).some((name) => name.startsWith(`${cara.id}.removed-`)), false)
    } finally {
      await h.cleanup()
    }
  })

  it('#33: a home that cannot be renamed is left under its old name and logged; the removal is already final', async () => {
    const h: Harness = await createHarness()
    try {
      const storage = await h.open()
      const logs: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
      const bots = createBots({ storage, log: (event, data) => { logs.push({ event, data }) } })
      const dan = await bots.create({ name: 'Dan' })
      // Replace the home by a plain file: `archive` sees no directory and leaves it, nothing throws.
      await storage.home.remove(dan.id)
      await writeFile(join(h.home, 'data', 'dsh-bot-rooms', 'bots', dan.id), 'not a directory')
      await bots.remove(dan.id)
      assert.equal(bots.get(dan.id), undefined, 'the row is gone whatever the home did')
      assert.equal(logs.some((entry) => entry.event === 'bot.homeArchived' || entry.event === 'bot.homeArchiveFailed'), false)
    } finally {
      await h.cleanup()
    }
  })
})
