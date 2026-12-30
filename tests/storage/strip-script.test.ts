import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('rollback strips only handoff links, dry-run and reapply do not write', async t => {
  const home = await mkdtemp(join(tmpdir(), 'br-rollback-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const dir = join(home, 'storages', 'dsh_bot_rooms', 'items')
  await mkdir(dir, { recursive: true })
  const run = (...args: string[]) => execFileSync(process.execPath, ['scripts/strip-design-016.mjs', ...args],
    { encoding: 'utf8', env: { ...process.env, DSH_HOME: home }, timeout: 10_000 })
  const link = { type: 'handoff', ref: 'm', toBotId: 'b' }
  const keep = { type: 'file', ref: 'notes' }
  const rows = ['a','b'].map(id => ({ id, roomId: 'r', ownerId: id, number: 1, ownerName: 'A', title: 't',
    status: 'planned', sourcePostId: 'p', titleSource: 'model', description: null, doneMeans: null, extra: 2,
    links: [link, keep], version: 1, lastEventId: 'e', createdAt: 1, updatedAt: 1,
    events: [{ id: 'e', kind: 'linked', data: { link }, actor: { kind: 'system' }, at: 1, mail: null }] }))
  const doc = (row: typeof rows[number]) => row.id === 'a' ? { version: 1, record: row } : { unit: { version: 1 }, value: row }
  const path = (id: string) => join(dir, id + '.json')
  for (const row of rows) await writeFile(path(row.id), JSON.stringify(doc(row)))
  assert.match(run(), /dry-run: links=2 rows=2/u)
  for (const row of rows) assert.equal(await readFile(path(row.id), 'utf8'), JSON.stringify(doc(row)))
  assert.match(run('--apply'), /links=2 rows=2/u)
  for (const row of rows) assert.deepEqual(JSON.parse(await readFile(path(row.id), 'utf8')), doc({ ...row, links: [keep] }))
  assert.match(run('--apply'), /links=0 rows=0/u)
})
