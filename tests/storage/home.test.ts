/**
 * Decision 13 / A1.3 / A1.5: bot home directory under `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/`,
 * atomic SOUL / MEMORY writes with the size caps, skills/, and recovery from a crashed or
 * corrupted file (stale temp siblings, invalid UTF-8, a directory where a file should be).
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { BotHomes, MEMORY_TRUNCATION_MARK, fitMemoryDelta } from '../../host/storage/home.ts'
import { resolveDshHome } from '../../host/storage/dsh-home.ts'
import { cleanupHomes, createHarness, type Harness } from './helpers/harness.ts'

const names = async (dir: string): Promise<string[]> => (await readdir(dir)).sort()

test.after(async () => { await cleanupHomes() })

test('the home directory is `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/`; a blank $DSH_HOME falls back to ~/.dsh', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  assert.equal(storage.home.dir('b1'), join(resolveDshHome(), 'data', 'dsh-bot-rooms', 'bots', 'b1'))
  assert.equal(resolveDshHome(), h.home)
  assert.equal(resolveDshHome({ DSH_HOME: '   ' }), join(homedir(), '.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: undefined }), join(homedir(), '.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: join(h.home, 'nested') }), join(h.home, 'nested'))
  assert.equal(resolveDshHome({ DSH_HOME: '~/x' }), join(homedir(), 'x'))
  assert.equal(storage.home.path('b1', 'MEMORY.md'), join(h.home, 'data', 'dsh-bot-rooms', 'bots', 'b1', 'MEMORY.md'))
})

test('ensure creates SOUL.md, MEMORY.md and skills/ once, with an injected env instead of process.env', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const homes = new BotHomes(() => ({ DSH_HOME: h.home }))
  const first = await homes.ensure('b1')
  assert.equal(first.created, true)
  assert.equal(first.dir, join(h.home, 'data', 'dsh-bot-rooms', 'bots', 'b1'))
  assert.deepEqual(await names(first.dir), ['MEMORY.md', 'SOUL.md', 'skills'])
  assert.equal(await homes.readSoul('b1'), '')
  assert.equal((await homes.ensure('b1')).created, false)
  assert.deepEqual(await names(first.dir), ['MEMORY.md', 'SOUL.md', 'skills'])
  await assert.rejects(homes.ensure('../escape'), (error: unknown) => error instanceof BotRoomsError && error.code === 'BotNotFound')
  await assert.rejects(homes.ensure('a/b'), (error: unknown) => error instanceof BotRoomsError && error.code === 'BotNotFound')
})

test('SOUL.md is written atomically and capped at 8 000 code units', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const homes = new BotHomes(() => ({ DSH_HOME: h.home }))
  await homes.ensure('b1')
  await homes.writeSoul('b1', 'You are Ada.')
  assert.equal(await readFile(homes.path('b1', 'SOUL.md'), 'utf8'), 'You are Ada.')
  assert.equal(await homes.readSoul('b1'), 'You are Ada.')
  assert.deepEqual(await names(homes.dir('b1')), ['MEMORY.md', 'SOUL.md', 'skills'], 'no temp file survives a completed write')
  await homes.writeSoul('b1', 'x'.repeat(LIMITS.soulMax))
  assert.equal((await homes.readSoul('b1')).length, LIMITS.soulMax)
  await assert.rejects(
    homes.writeSoul('b1', 'x'.repeat(LIMITS.soulMax + 1)),
    (error: unknown) => error instanceof BotRoomsError && error.code === 'SoulTooLong',
  )
  assert.equal((await homes.readSoul('b1')).length, LIMITS.soulMax, 'a rejected write leaves the previous content')
  // Surrogate pairs count per code unit, which is what "码元" means in the design.
  await assert.rejects(homes.writeSoul('b1', '😀'.repeat(LIMITS.soulMax / 2 + 1)), (error: unknown) => error instanceof BotRoomsError && error.code === 'SoulTooLong')
})

test('MEMORY.md is replaced as a whole; deltas over 4 000 code units are trimmed with the marker', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  await storage.home.ensure('b1')
  const fitted = fitMemoryDelta('m'.repeat(LIMITS.memoryDeltaMax + 500))
  assert.equal(fitted.truncated, true)
  assert.equal(fitted.text.length, LIMITS.memoryDeltaMax)
  assert.ok(fitted.text.endsWith(MEMORY_TRUNCATION_MARK))
  assert.deepEqual(fitMemoryDelta('short'), { text: 'short', truncated: false })
  await storage.home.writeMemory('b1', `# Memory\n${fitted.text}`)
  assert.equal((await storage.home.readMemory('b1')).length, `# Memory\n`.length + LIMITS.memoryDeltaMax)
})

test('recovery: a temp file left by a crashed write is removed and never read; invalid UTF-8 is moved aside', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const homes = new BotHomes(() => ({ DSH_HOME: h.home }))
  const dir = homes.dir('b1')
  await mkdir(join(dir, 'skills'), { recursive: true })
  // Crash between the temp write and the rename; the file itself is no longer valid UTF-8.
  await writeFile(join(dir, '.0a1b2c3d-dead-beef-0000-000000000000.tmp'), 'half written')
  await writeFile(join(dir, 'MEMORY.md'), Buffer.from([0x23, 0x20, 0x4d, 0xff, 0xfe, 0x00]))
  await homes.ensure('b1')
  assert.equal(await homes.readMemory('b1'), '', 'an unreadable file reads as empty')
  const entries = await names(dir)
  assert.equal(entries.some(entry => entry.endsWith('.tmp')), false, 'the stale temp sibling is gone')
  assert.ok(entries.includes('SOUL.md') && entries.includes('skills'))
  const aside = entries.find(entry => entry.startsWith('MEMORY.md.corrupt-'))
  assert.ok(aside, 'the unreadable file was kept beside the home, not silently dropped')
  assert.deepEqual([...await readFile(join(dir, aside!))], [0x23, 0x20, 0x4d, 0xff, 0xfe, 0x00], 'the backup holds the original bytes')
  await homes.writeMemory('b1', 'fresh')
  assert.equal(await homes.readMemory('b1'), 'fresh')
})

test('recovery: a directory where SOUL.md should be is moved aside and the file is recreated empty', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const homes = new BotHomes(() => ({ DSH_HOME: h.home }))
  const dir = homes.dir('b1')
  await mkdir(join(dir, 'SOUL.md', 'nested'), { recursive: true })
  await homes.ensure('b1')
  assert.equal(await homes.readSoul('b1'), '')
  const entries = await readdir(dir)
  assert.ok(entries.some(entry => entry.startsWith('SOUL.md.corrupt-')), 'the stray directory was preserved under a .corrupt- name')
  assert.ok(entries.includes('SOUL.md'))
  await homes.writeSoul('b1', 'reborn')
  assert.equal(await homes.readSoul('b1'), 'reborn')
})

test('skills/<name>/SKILL.md are listed and written; unsafe names and unreadable skill files are refused / skipped', async (t) => {
  const h = await createHarness()
  t.after(() => h.cleanup())
  const homes = new BotHomes(() => ({ DSH_HOME: h.home }))
  await homes.ensure('b1')
  assert.deepEqual(await homes.listSkills('b1'), [])
  await homes.writeSkill('b1', 'review', '# Review\nLook carefully.')
  await homes.writeSkill('b1', 'deploy', '# Deploy')
  await homes.writeSkill('b1', 'Broken', '')
  await mkdir(homes.path('b1', 'skills', 'corrupt'), { recursive: true })
  await writeFile(homes.path('b1', 'skills', 'corrupt', 'SKILL.md'), Buffer.from([0xff, 0xfe, 0x00]))
  await writeFile(homes.path('b1', 'skills', 'corrupt', '.abc.tmp'), 'x')
  assert.deepEqual(await homes.listSkills('b1'), [
    { name: 'deploy', content: '# Deploy' },
    { name: 'review', content: '# Review\nLook carefully.' },
  ])
  assert.ok((await names(homes.path('b1', 'skills', 'corrupt'))).some(e => e.startsWith('SKILL.md.corrupt-')))
  await homes.ensure('b1')
  assert.equal((await names(homes.path('b1', 'skills', 'corrupt'))).some(e => e.endsWith('.tmp')), false, 'ensure also cleans temp files inside skills/')
  for (const bad of ['../x', 'a/b', '', '.hidden', 'with space']) {
    await assert.rejects(homes.writeSkill('b1', bad, 'x'), (error: unknown) => error instanceof BotRoomsError && error.code === 'invalidRequest')
  }
  await homes.remove('b1')
  await assert.rejects(readFile(homes.dir('b1')), /ENOENT/)
})

test('a restart keeps every home file', async (t) => {
  const h: Harness = await createHarness()
  t.after(() => h.cleanup())
  const storage = await h.open()
  await storage.home.ensure('b1')
  await storage.home.writeSoul('b1', 'soul')
  await storage.home.writeMemory('b1', 'memory')
  await storage.home.writeSkill('b1', 's', 'c')
  const after = await h.restart()
  assert.equal(await after.home.readSoul('b1'), 'soul')
  assert.equal(await after.home.readMemory('b1'), 'memory')
  assert.deepEqual(await after.home.listSkills('b1'), [{ name: 's', content: 'c' }])
})
