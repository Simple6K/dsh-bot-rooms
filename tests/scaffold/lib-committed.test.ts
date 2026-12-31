/**
 * `lib/*.js` is committed (DECISIONS AN-1): the desktop profile installs this package from GitHub,
 * where nothing builds it. The build is deterministic, so a rebuild that changes a committed file
 * means the working tree's `lib/` was stale. The test then fails and leaves the fresh build in
 * place, ready to commit.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const FILES = ['lib/index.js', 'lib/client.js', 'lib/rollback.js', 'lib/prompt-server.mjs'] as const
const digest = (file: string): string => createHash('sha256').update(readFileSync(new URL(file, new URL('../../', import.meta.url)))).digest('hex')

test('lib/ is the build of the current source (a failure means: the rebuilt files are in place, commit them)', () => {
  for (const file of FILES) assert.ok(existsSync(new URL(file, new URL('../../', import.meta.url))), `${file} is missing: run pnpm build`)
  const before = new Map(FILES.map((file) => [file, digest(file)] as const))
  execFileSync('pnpm', ['build'], { cwd: root, stdio: 'ignore' })
  const stale = FILES.filter((file) => digest(file) !== before.get(file))
  assert.deepEqual(stale, [], `stale build output: ${stale.join(', ')}`)
})
