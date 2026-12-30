#!/usr/bin/env node
/** Stop dsh and back up DSH_HOME before --apply. Keep unknown fields and event data verbatim. */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { botRoomsSpec as spec, resolveDshHome, writeAtomicText } from '../lib/rollback.js'

const args = process.argv.slice(2)
if (args.length > 1 || (args.length && args[0] !== '--apply')) throw new Error('Usage: node scripts/strip-design-016.mjs [--apply]')
const apply = args[0] === '--apply'
const root = join(resolveDshHome(), 'storages')
const dir = join(root, spec.name, 'items')
const changes = []
let links = 0

// Validate the entire input before the first write. The local storage test facility uses unit/value,
// while the dsh per-record JSON backend uses version/record. Preserve the original envelope.
const files = await readdir(dir, { withFileTypes: true }).catch(error => {
  if (error.code === 'ENOENT') return []
  throw error
})
for (const file of files) {
  if (!file.name.endsWith('.json')) continue
  if (!file.isFile() || !/^[a-zA-Z0-9_-]+\.json$/u.test(file.name)) throw new Error('Unexpected item file')
  const path = join(dir, file.name)
  const original = await readFile(path, 'utf8')
  const doc = JSON.parse(original)
  const row = doc.record ?? doc.value
  const key = file.name.slice(0, -5)
  if ((doc.version ?? doc.unit?.version) !== spec.version || !spec.tables.items.valueSchema.safeParse(row).success || key !== row.id) {
    throw new Error('Unrecognized item record: ' + file.name)
  }
  const keep = row.links.filter(link => link.type !== 'handoff')
  if (keep.length === row.links.length) continue
  links += row.links.length - keep.length
  row.links = keep
  changes.push({ key, path, doc, original })
}

console.log(`${apply ? 'apply' : 'dry-run'}: links=${links} rows=${changes.length}`)
if (apply && changes.length) {
  // An unpacked dsh runtime may supply its own JSON backend. Standalone installs use
  // the identical atomic replacement protocol from the plugin's built storage entry.
  const runtime = process.env.DSH_RUNTIME
  const require = createRequire(runtime ? join(runtime, 'package.json') : import.meta.url)
  let backend
  try {
    const { JsonStorageBackend } = require('@deepseek-ai/dsh-storage-json')
    backend = new JsonStorageBackend(root)
  } catch (error) {
    if (runtime || error.code !== 'MODULE_NOT_FOUND') throw error
  }
  try {
    const unit = await backend?.kv.open({ name: spec.name, version: spec.version, layout: spec.layout, tables: Object.keys(spec.tables), hasGlobal: false })
    for (const { key, path, doc, original } of changes) {
      if (await readFile(path, 'utf8') !== original) throw new Error('Item changed during rollback: ' + key)
      if (unit && doc.record && Object.keys(doc).length === 2) await unit.putRecord('items', key, doc.record)
      else await writeAtomicText(path, JSON.stringify(doc) + '\n')
    }
  } finally {
    await backend?.close()
  }
}
