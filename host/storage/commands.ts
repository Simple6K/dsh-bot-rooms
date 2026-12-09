/**
 * `commands` table: the commandId dedup log (F22, design 1.5 "命令去重"). Only successful
 * results are recorded; a hit returns the first result so a retried command is never executed
 * twice. Eviction: older than 24 h, or the oldest beyond 1000 entries — both on every record.
 */
import { LIMITS } from '../../shared/protocol/limits.ts'
import type { CommandRecord } from './records.ts'
import type { RecordTable } from './table.ts'

export type CommandLookup = { readonly hit: true; readonly result: unknown } | { readonly hit: false }

export class CommandLog {
  private readonly table: RecordTable<CommandRecord>
  private readonly now: () => number

  constructor(table: RecordTable<CommandRecord>, now: () => number = () => Date.now()) {
    this.table = table
    this.now = now
  }

  /** Synchronous; the executor checks before running and records only after success. */
  lookup(commandId: string): CommandLookup {
    const record = this.table.get(commandId)
    return record === undefined ? { hit: false } : { hit: true, result: record.result }
  }

  size(): number {
    return this.table.size
  }

  /** First and only write of a commandId (create). */
  async record(commandId: string, result: unknown): Promise<void> {
    await this.table.create(commandId, { id: commandId, at: this.now(), result: result as CommandRecord['result'] })
    await this.evict()
  }

  /** Removes stale / surplus entries; returns how many were deleted. */
  async evict(): Promise<number> {
    const cutoff = this.now() - LIMITS.commandsEvictMs
    const entries = this.table.list().sort((a, b) => a.at - b.at)
    const stale = entries.filter(entry => entry.at < cutoff).map(entry => entry.id)
    const keep = entries.filter(entry => entry.at >= cutoff)
    const surplus = keep.length > LIMITS.commandsEvictCount
      ? keep.slice(0, keep.length - LIMITS.commandsEvictCount).map(entry => entry.id)
      : []
    const doomed = [...stale, ...surplus]
    if (doomed.length === 0) return 0
    for (const key of doomed) await this.table.delete(key)
    return doomed.length
  }
}
