/**
 * Bot home directory (decision 13, design 2.4): `$DSH_HOME/data/dsh-bot-rooms/bots/<id>/` holding
 * SOUL.md, MEMORY.md and skills/<name>/SKILL.md. Files are replaced atomically (A1.5 "弱": a
 * crash loses at most the last write); the per-bot serial MEMORY queue is host/bots (I13), this
 * module is only the file layer. Size caps per design 1.3: SOUL ≤ 8 000 code units (reject),
 * MEMORY delta ≤ 4 000 code units (truncate with a marker).
 */
import { mkdir, readdir, readFile, rename, rm, stat, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { LIMITS } from '../../shared/protocol/limits.ts'
import { BotRoomsError } from '../../shared/protocol/errors.ts'
import { TEMP_FILE_RE, writeAtomicText } from './atomic.ts'
import { botHomeDir, type Env } from './dsh-home.ts'
export type { Env } from './dsh-home.ts'

export const SOUL_FILE = 'SOUL.md'
export const MEMORY_FILE = 'MEMORY.md'
export const SKILLS_DIR = 'skills'
export const SKILL_FILE = 'SKILL.md'
/** Code units are UTF-16 units, the unit the design's limits are stated in. */
export type CodeUnits = number

export const MEMORY_TRUNCATION_MARK = '\n\n[已截断]'
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export interface SkillFile {
  readonly name: string
  readonly content: string
}

export interface RecoveredText {
  readonly text: string
  /** true when the file was unreadable (invalid UTF-8 / wrong kind) and was moved aside. */
  readonly recovered: boolean
  /** Backup path when `recovered`. */
  readonly backup: string | undefined
}

/** Trims a MEMORY delta to LIMITS.memoryDeltaMax code units, marking the tail (design 1.3). */
export function fitMemoryDelta(delta: string): { readonly text: string; readonly truncated: boolean } {
  if (delta.length <= LIMITS.memoryDeltaMax) return { text: delta, truncated: false }
  return { text: delta.slice(0, LIMITS.memoryDeltaMax - MEMORY_TRUNCATION_MARK.length) + MEMORY_TRUNCATION_MARK, truncated: true }
}

export class BotHomes {
  private readonly env: () => Env

  constructor(env: () => Env = () => process.env) {
    this.env = env
  }

  /** Absolute home path; recorded in `BotRecord.homeDir` so the UI can reveal it. */
  dir(botId: string): string {
    return botHomeDir(botId, this.env())
  }

  path(botId: string, ...segments: string[]): string {
    return join(this.dir(botId), ...segments)
  }

  skillsDir(botId: string): string {
    return join(this.dir(botId), SKILLS_DIR)
  }

  /**
   * `mkdir -p` home + skills/, create empty SOUL.md / MEMORY.md when absent, and remove temp
   * siblings left by a crashed write. Returns whether the home was created by this call.
   */
  async ensure(botId: string): Promise<{ readonly dir: string; readonly created: boolean }> {
    const dir = this.dir(botId)
    if (!isAbsolute(dir) || !/^[A-Za-z0-9_-]+$/.test(botId)) {
      throw new BotRoomsError('BotNotFound', `invalid bot id '${botId}'`)
    }
    const existed = await exists(dir)
    await mkdir(join(dir, SKILLS_DIR), { recursive: true })
    for (const file of [SOUL_FILE, MEMORY_FILE]) {
      const path = join(dir, file)
      // A directory (or other non-file) where a file belongs is the "corrupt" case: move it aside.
      if (await isNotFile(path)) await rename(path, `${path}.corrupt-${Date.now()}`)
      await this.writeIfAbsent(path, '')
    }
    await this.recoverTree(dir)
    return { dir, created: !existed }
  }

  async readSoul(botId: string): Promise<string> {
    return (await this.readText(this.path(botId, SOUL_FILE))).text
  }

  /** The only SOUL.md write; rejects SoulTooLong (> LIMITS.soulMax code units). */
  async writeSoul(botId: string, soul: string): Promise<void> {
    const length = soulLength(soul)
    if (length > LIMITS.soulMax) throw new BotRoomsError('SoulTooLong', `${length} > ${LIMITS.soulMax}`)
    await writeAtomicText(this.path(botId, SOUL_FILE), soul)
  }

  async readMemory(botId: string): Promise<string> {
    return (await this.readText(this.path(botId, MEMORY_FILE))).text
  }

  /** Whole-file replacement; callers serialize per bot (I13) and pre-trim deltas with `fitMemoryDelta`. */
  async writeMemory(botId: string, content: string): Promise<void> {
    await writeAtomicText(this.path(botId, MEMORY_FILE), content)
  }

  async listSkills(botId: string): Promise<SkillFile[]> {
    const dir = this.skillsDir(botId)
    const names = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const skills: SkillFile[] = []
    for (const entry of names) {
      if (!entry.isDirectory() || !SKILL_NAME_RE.test(entry.name)) continue
      const content = await this.readText(join(dir, entry.name, SKILL_FILE))
      if (content.recovered || content.text.length === 0) continue
      skills.push({ name: entry.name, content: content.text })
    }
    return skills.sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Writes skills/<name>/SKILL.md atomically; the name is a single path segment (no traversal). */
  async writeSkill(botId: string, name: string, content: string): Promise<void> {
    if (!SKILL_NAME_RE.test(name)) throw new BotRoomsError('invalidRequest', `skill name '${name}'`)
    const dir = join(this.skillsDir(botId), name)
    await mkdir(dir, { recursive: true })
    await writeAtomicText(join(dir, SKILL_FILE), content)
  }

  async remove(botId: string): Promise<void> {
    await rm(this.dir(botId), { recursive: true, force: true })
  }

  /**
   * #33 (user's choice A, 2026-12-26): a removed bot's home is user data (SOUL / MEMORY / skills), so it is
   * renamed aside rather than deleted — `<id>.removed-<ms>` beside the live homes, where nothing reads it. A bot
   * that never got a home (no SOUL / memory / skill was written) has nothing to rename. Resolves the new path, or
   * `undefined` when there was no directory.
   */
  async archive(botId: string): Promise<string | undefined> {
    const dir = this.dir(botId)
    try {
      if (!(await stat(dir)).isDirectory()) return undefined
    } catch {
      return undefined
    }
    const archived = `${dir}.removed-${Date.now()}`
    await rename(dir, archived)
    return archived
  }

  /**
   * Reads a text file; a missing file is empty. A file that is not valid UTF-8, or a directory
   * where the file should be, is moved to `<name>.corrupt-<ms>` and reads as empty from then on
   * (the next write recreates it) — the documented "损坏文件恢复".
   */
  private async readText(path: string): Promise<RecoveredText> {
    let buffer: Buffer
    try {
      buffer = await readFile(path)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return { text: '', recovered: false, backup: undefined }
      if (code !== 'EISDIR') throw error
      return this.quarantine(path, '')
    }
    if (!Buffer.from(buffer.toString('utf8'), 'utf8').equals(buffer)) {
      return this.quarantine(path, '')
    }
    return { text: buffer.toString('utf8'), recovered: false, backup: undefined }
  }

  private async quarantine(path: string, text: string): Promise<RecoveredText> {
    const backup = `${path}.corrupt-${Date.now()}`
    await rename(path, backup)
    return { text, recovered: true, backup }
  }

  private async writeIfAbsent(path: string, content: string): Promise<void> {
    if (await exists(path)) return
    await writeAtomicText(path, content)
  }

  /** Remove `.<uuid>.tmp` siblings left by a write that crashed before its rename (home + skills tree). */
  private async recoverTree(dir: string, depth = 0): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isFile()) {
        if (TEMP_FILE_RE.test(entry.name)) await unlink(join(dir, entry.name)).catch(() => {})
      } else if (entry.isDirectory() && depth < SKILLS_TREE_DEPTH) {
        await this.recoverTree(join(dir, entry.name), depth + 1)
      }
    }
  }
}

/** skills/<name>/SKILL.md — two directory levels below the home. */
const SKILLS_TREE_DEPTH = 2

function soulLength(soul: string): CodeUnits {
  return soul.length
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

async function isNotFile(path: string): Promise<boolean> {
  const info = await stat(path).catch(() => undefined)
  return info !== undefined && !info.isFile()
}
