/**
 * Crash-durable whole-file replacement for the bot home directory (design 1.5 "writeAtomic").
 * Mirrors dsh's JSON backend publish protocol (`packages/storage/storage-json/src/atomic.ts:24-56`):
 * same-directory temp `.<uuid>.tmp` opened `wx` (0o600) → write → fsync → rename → fsync the
 * directory on POSIX; on any failure the temp file is removed and the error rethrown. dsh's
 * exported `writeFileAtomic` (`@deepseek-ai/dsh-atomic-write`) is not a declared dependency and
 * skips fsync, so the storage-json protocol is reproduced here.
 */
import { randomUUID } from 'node:crypto'
import { open, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** Temp sibling left behind by a crashed write; `recoverDir` removes these. */
export const TEMP_FILE_RE = /^\.[0-9a-f-]+\.tmp$/

/** Durably replace `path` with `data`; the parent directory must exist. */
export async function writeAtomicText(path: string, data: string): Promise<void> {
  const tmp = join(dirname(path), `.${randomUUID()}.tmp`)
  try {
    const handle = await open(tmp, 'wx', 0o600)
    try {
      await handle.writeFile(data, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(tmp, path)
    await fsyncDirectory(dirname(path))
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

async function fsyncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
