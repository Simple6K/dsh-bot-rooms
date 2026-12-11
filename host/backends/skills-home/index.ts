/**
 * `backends/skills-home` (design 3.2 L4 row, 3.5 skills row, R7, S1-6): the one place
 * `ctx.skills.registerProvider` is called. Each bot's agent scope gets one provider that lists the
 * bot home's `skills/<name>/SKILL.md`. `registerProvider` files into the calling context's layer and
 * owns its disposer through `ctx.effect` (`packages/skill/skill/src/index.ts:399-437`,
 * `packages/core/scope/src/store.ts:226-233`), so registering through the agent scope context is
 * enough: the provider lives and dies with that agent. The nearest layer wins a duplicate name
 * (`index.ts:569-575`), so a bot's own skill shadows a global skill of the same name. The registry
 * caches completed catalogs; `invalidate(botId)` is called after an import (`index.ts:405-409`) and
 * the catalog is re-read on every pre-step (`packages/skill/tool-skill/src/index.ts:237`).
 *
 * `ctx.skills` is read optionally (like `ctx.agents`): a profile without the skill service only
 * loses the home skills, never the turn. The frontmatter parser is a small subset of YAML
 * (`key: value`, quoted scalars, `|` / `>` block scalars) because `yaml` is not a dependency and
 * the import path (`host/bots.importPack`) is the only writer.
 */
import type { SkillMount, ToolScope } from '../../ports.ts'
import type { SkillFile } from '../../storage/home.ts'

/** `ctx.skills.registerProvider` as used here (`packages/skill/skill/src/index.ts:399`). */
export interface SkillRegistryLike {
  registerProvider(create: (control: { readonly signal: AbortSignal; readonly invalidate: () => void }) => SkillProviderLike): () => void
}

/** Structural `SkillProvider` (`packages/skill/skill/src/index.ts:256-276`); candidates and definitions are plain data. */
export interface SkillProviderLike {
  readonly name: string
  list(options: unknown): Promise<readonly unknown[]>
  get(candidate: unknown, options: unknown): Promise<unknown>
}

export interface SkillsHomeOptions {
  /** The bot's `skills/<name>/SKILL.md` files (host/storage `BotHomes.listSkills`). */
  readonly readSkills: (botId: string) => Promise<readonly SkillFile[]>
  /** Absolute `skills/` directory of the bot home (the skill's `resourceBase`). */
  readonly skillsDir: (botId: string) => string
  readonly log?: ((event: string, data: Record<string, unknown>) => void) | undefined
}

export interface SkillsHome extends SkillMount {
  /** After `bots.importPack` wrote a skill: drop the registry's cached catalog so the next step re-reads the directory. */
  invalidate(botId: string): void
}

export const SKILLS_PROVIDER_NAME = 'bot-rooms-skills'
/** Same bucket as the filesystem provider's `customSkillDirs` (`packages/skill/skill-filesystem/src/index.ts:50`). */
const CUSTOM_RANK = 300
/** dsh skill-name grammar (`packages/skill/skill/src/index.ts:25`); a home skill that cannot be spelled this way is skipped, not renamed. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SKILLS_PER_BOT_MAX = 200
const DESCRIPTION_MAX = 200

interface ParsedSkill {
  readonly name: string
  readonly description: string
  readonly whenToUse: string | undefined
  readonly modelInvocable: boolean
  readonly userInvocable: boolean
  readonly content: string
}

interface Locator {
  readonly botId: string
  readonly dirName: string
}

interface ParsedFrontmatter {
  readonly data: Record<string, string>
  readonly body: string
}

/* -------------------------------------------------------------------- frontmatter subset */

/**
 * `---` … `---` header of `key: value` lines. Nested structures and list items are skipped (their
 * lines only ever deepen the indent); a key given twice keeps the last value like YAML.
 */
export function parseFrontmatter(raw: string): ParsedFrontmatter | undefined {
  const lines = raw.split('\n')
  if (lines[0]?.replace(/\r$/, '') !== '---') return undefined
  const data: Record<string, string> = {}
  let index = 1
  for (; index < lines.length; index += 1) {
    const line = lines[index]!.replace(/\r$/, '')
    if (line === '---') break
    const match = /^([A-Za-z0-9_-]+):([ \t]*(.*))?$/.exec(line)
    if (match === null) continue
    const key = match[1]!
    const rest = (match[3] ?? '').trim()
    if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-') {
      const block = readBlock(lines, index + 1, rest.startsWith('>'))
      data[key] = block.text
      index = block.next - 1
      continue
    }
    // Other block indicators (`|+`, indentation hints) are out of the subset; the key is ignored.
    if (rest.startsWith('|') || rest.startsWith('>')) continue
    data[key] = unquote(rest)
  }
  if (index >= lines.length) return undefined
  return { data, body: lines.slice(index + 1).join('\n') }
}

/** Indented block under a `|` (keeps line breaks) or `>` (folds them into spaces) scalar; trailing blanks dropped (`-`). */
function readBlock(lines: readonly string[], start: number, fold: boolean): { readonly text: string; readonly next: number } {
  const collected: string[] = []
  let indent: number | undefined
  let index = start
  for (; index < lines.length; index += 1) {
    const line = lines[index]!.replace(/\r$/, '')
    if (line.trim().length === 0) {
      collected.push('')
      continue
    }
    const leading = line.length - line.trimStart().length
    if (indent === undefined) indent = leading
    if (leading < indent) break
    collected.push(line.slice(indent))
  }
  while (collected.length > 0 && collected[collected.length - 1] === '') collected.pop()
  const joined = collected.join('\n')
  return { text: fold ? joined.replace(/\n/g, ' ') : joined, next: index }
}

function unquote(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1)
  }
  return value
}

function frontmatterBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined
  switch (value.toLowerCase()) {
    case 'true': case 'yes': case 'on': case '1': return true
    case 'false': case 'no': case 'off': case '0': return false
    default: return undefined
  }
}

/**
 * One home skill: frontmatter `name` / `description` when present, else the directory name and the
 * first prose line (the import path takes any `SKILL.md`, not only one with a header). Returns
 * `{ ok: false, reason }` when dsh could never address the skill (invalid name, no description).
 */
export type ParsedHomeSkill = { readonly ok: true; readonly skill: ParsedSkill } | { readonly ok: false; readonly reason: string }

export function parseHomeSkill(dirName: string, raw: string): ParsedHomeSkill {
  const frontmatter = parseFrontmatter(raw)
  const data = frontmatter?.data ?? {}
  const body = (frontmatter?.body ?? raw).trim()
  const name = data.name?.trim() || dirName
  if (!SKILL_NAME.test(name)) return { ok: false, reason: `name "${name}" is not lowercase kebab-case` }
  const description = (data.description?.trim() || firstProseLine(body)).slice(0, DESCRIPTION_MAX)
  if (description.length === 0) return { ok: false, reason: 'no description and no prose' }
  const whenToUse = data.whenToUse?.trim() || data['when-to-use']?.trim()
  const legacy = ['disableModelInvocation', 'modelInvocable', 'userInvocable'].find((key) => key in data)
  if (legacy !== undefined) return { ok: false, reason: `unsupported frontmatter field "${legacy}"` }
  const disableModel = frontmatterBoolean(data['disable-model-invocation'])
  const userInvocable = frontmatterBoolean(data['user-invocable'])
  return {
    ok: true,
    skill: {
      name, description,
      whenToUse: whenToUse === undefined || whenToUse.length === 0 ? undefined : whenToUse,
      modelInvocable: disableModel !== true,
      userInvocable: userInvocable !== false,
      content: body,
    },
  }
}

function firstProseLine(body: string): string {
  let fenced = false
  for (const line of body.split('\n')) {
    const trimmed = line.trim()
    // Headings, rules and fenced code are not a description; the fence's content is not either.
    if (trimmed.startsWith('```')) {
      fenced = !fenced
      continue
    }
    if (fenced || trimmed.length === 0 || trimmed.startsWith('#') || trimmed.startsWith('---')) continue
    return trimmed.replace(/\s+/gu, ' ')
  }
  return ''
}

/* -------------------------------------------------------------------- module */

export function createSkillsHome(options: SkillsHomeOptions): SkillsHome {
  const log = options.log ?? (() => undefined)
  const controls = new Map<string, { readonly signal: AbortSignal; readonly invalidate: () => void }>()

  const candidateOf = (botId: string, file: SkillFile, skill: ParsedSkill) => ({
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
    invocation: { modelInvocable: skill.modelInvocable, userInvocable: skill.userInvocable },
    provider: SKILLS_PROVIDER_NAME,
    source: 'custom',
    rank: CUSTOM_RANK,
    locator: { botId, dirName: file.name } satisfies Locator,
    resourceBase: { kind: 'directory', path: `${options.skillsDir(botId)}/${file.name}` },
    path: `${options.skillsDir(botId)}/${file.name}/SKILL.md`,
  })

  const definitionOf = (candidate: ReturnType<typeof candidateOf>, skill: ParsedSkill) => ({
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
    invocation: candidate.invocation,
    provider: SKILLS_PROVIDER_NAME,
    source: 'custom',
    resourceBase: candidate.resourceBase,
    path: candidate.path,
    content: skill.content,
  })

  /** Reads the directory again: the registry only calls `get` after `list`, and a file that vanished is `undefined` (`index.ts:268-276`). */
  const load = async (botId: string, dirName: string): Promise<{ readonly file: SkillFile; readonly skill: ParsedSkill } | undefined> => {
    const file = (await options.readSkills(botId)).find((entry) => entry.name === dirName)
    if (file === undefined) return undefined
    const parsed = parseHomeSkill(file.name, file.content)
    return parsed.ok ? { file, skill: parsed.skill } : undefined
  }

  return {
    attach(scope: ToolScope, botId: string): void {
      // A plain `scope.skills` read throws "cannot get property without inject" on a real agent
      // scope (`dsh/vendor/cordis/src/reflect.ts:196`); `get` is the sanctioned optional read
      // (`reflect.ts:280`) and returns a value bound to that scope, so the provider still files
      // into the agent scope's layer.
      const get = (scope as { readonly get?: ((name: string) => unknown) | undefined }).get
      let registry: SkillRegistryLike | undefined
      if (typeof get === 'function') {
        try {
          registry = get.call(scope, 'skills') as SkillRegistryLike | undefined
        } catch (error) {
          log('skills.unavailable', { botId, reason: String(error) })
          return
        }
      }
      if (registry === undefined) {
        log('skills.unavailable', { botId })
        return
      }
      const existing = controls.get(botId)
      if (existing !== undefined && !existing.signal.aborted) {
        // One provider name per layer (`index.ts:424`): the bot's agent scope is already mounted.
        return
      }
      // The registration is already a scope effect (`store.ts:233`): the agent scope's disposal
      // unregisters the provider and aborts `control.signal`; nothing else to hold on to.
      registry.registerProvider((control) => {
        controls.set(botId, control)
        return {
          name: SKILLS_PROVIDER_NAME,
          async list() {
            if (control.signal.aborted) return []
            const files = await options.readSkills(botId)
            if (control.signal.aborted) return []
            const candidates: unknown[] = []
            for (const file of files.slice(0, SKILLS_PER_BOT_MAX)) {
              const parsed = parseHomeSkill(file.name, file.content)
              if (!parsed.ok) {
                log('skills.skipped', { botId, name: file.name, reason: parsed.reason })
                continue
              }
              candidates.push(candidateOf(botId, file, parsed.skill))
            }
            if (files.length > SKILLS_PER_BOT_MAX) log('skills.truncated', { botId, total: files.length })
            log('skills.listed', { botId, count: candidates.length })
            return candidates
          },
          async get(candidate) {
            const locator = (candidate as { readonly locator?: Partial<Locator> }).locator
            if (locator === undefined || typeof locator.dirName !== 'string') return undefined
            const loaded = await load(botId, locator.dirName)
            return loaded === undefined ? undefined : definitionOf(candidate as ReturnType<typeof candidateOf>, loaded.skill)
          },
        } satisfies SkillProviderLike
      })
      log('skills.mounted', { botId, provider: SKILLS_PROVIDER_NAME })
    },
    invalidate(botId: string): void {
      const control = controls.get(botId)
      if (control === undefined || control.signal.aborted) return
      control.invalidate()
      log('skills.invalidated', { botId })
    },
  }
}
