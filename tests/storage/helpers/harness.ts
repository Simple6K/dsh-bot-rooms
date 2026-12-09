/**
 * Shared harness for the storage tests: a temporary `$DSH_HOME`, a fake storage-domain facility
 * rooted there (same place dsh's json backend keeps its units: `<home>/storages`), and a restart
 * helper that closes the storage and opens a new one over the same files.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStorage, type Storage } from '../../../host/storage/index.ts'
import { FakeDomain, FakeFacility } from './fake-domain.ts'

export interface Harness {
  readonly home: string
  readonly facility: FakeFacility
  readonly storages: Map<string, Storage>
  readonly domains: FakeDomain[]
  open(): Promise<Storage>
  /** Opens with storage options (an injected clock for the dedup log, a custom env for paths). */
  openWith(opts: { readonly now?: () => number; readonly env?: () => NodeJS.ProcessEnv }): Promise<Storage>
  /** Simulates a process restart: close every open storage, reopen over the same files. */
  restart(): Promise<Storage>
  cleanup(): Promise<void>
}

const homes: string[] = []

export async function createHarness(): Promise<Harness> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-bot-rooms-storage-'))
  homes.push(home)
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const root = join(home, 'storages')
  const storages = new Map<string, Storage>()
  const domains: FakeDomain[] = []
  const facility = new FakeFacility(root, domain => { domains.push(domain) })
  const openWith = async (opts: { readonly now?: () => number; readonly env?: () => NodeJS.ProcessEnv } = {}): Promise<Storage> => {
    const opened = await openStorage({ storageDomain: facility }, opts)
    if (!opened.ok) throw new Error(`storage did not open: ${opened.reason}`)
    storages.set(opened.storage.domainName, opened.storage)
    return opened.storage
  }
  const open = async (): Promise<Storage> => openWith()
  const restart = async (): Promise<Storage> => {
    for (const storage of storages.values()) await storage.close()
    storages.clear()
    return open()
  }
  return {
    home,
    facility,
    storages,
    domains,
    open,
    openWith,
    restart,
    async cleanup() {
      for (const storage of storages.values()) await storage.close()
      storages.clear()
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    },
  }
}

export async function cleanupHomes(): Promise<void> {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true })
}

export function post(id: string, roomId: string, seq: number, text = `post ${seq}`) {
  return {
    id,
    roomId,
    seq,
    author: { kind: 'human' as const },
    kind: 'message' as const,
    text,
    createdAt: 1_700_000_000_000 + seq,
  }
}
