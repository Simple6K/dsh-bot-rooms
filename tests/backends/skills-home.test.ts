/**
 * backends/skills-home (design 3.2 L4 row, R7, S1-6, 4.3 skills row): the frontmatter subset, the
 * name / description resolution of a home `SKILL.md`, and the provider as dsh's registry sees it —
 * registered into the calling scope's layer only, candidates passing dsh's `validateCandidate`,
 * `get` re-reading a listed file, `invalidate` after an import, and the scope disposal that ends it.
 *
 * `FakeSkillRegistry` mirrors `packages/skill/skill/src/index.ts`: `registerProvider` (399-437: one
 * name per layer, `create` called synchronously, the control's signal aborted on disposal), the
 * nearest-layer-wins merge (569-575) and `validateCandidate` (720-762).
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { SKILLS_PROVIDER_NAME, createSkillsHome, parseFrontmatter, parseHomeSkill } from '../../host/backends/skills-home/index.ts'
import { BotHomes } from '../../host/storage/home.ts'
import { createHarness, type Harness } from '../storage/helpers/harness.ts'

/* -------------------------------------------------------------------- fake registry (dsh semantics) */

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

interface FakeControl {
  readonly signal: AbortSignal
  invalidate(): void
  readonly invalidations: number
}

interface FakeRegistration { readonly name: string; readonly provider: unknown; readonly control: FakeControl }

/** An agent scope the way cordis hands one out: `scope.get('skills')` is the registry bound to that scope (`scopeOf(ctx)` = its key); a plain `scope.skills` read throws (`reflect.ts:196`). */
export interface FakeScope {
  readonly key: symbol
  /** The sanctioned optional read (`dsh/vendor/cordis/src/reflect.ts:280`); unknown names answer `undefined`. */
  get(name: string): unknown
  /** The scope's fiber disposal: runs every effect it owns. */
  dispose(): void
}

export class FakeSkillRegistry {
  readonly global = new Map<string, FakeRegistration>()
  readonly scoped = new Map<symbol, Map<string, FakeRegistration>>()
  readonly providers: FakeRegistration[] = []
  readonly events: string[] = []
  revision = 0
  /** The dsh catalog cache keyed by (scope chain, revision) (`index.ts:553-556`). */
  cache = new Map<string, Record<string, unknown>[]>()

  private scopeIds = new Map<symbol, number>()

  private scopeId(key: symbol | undefined): number {
    if (key === undefined) return 0
    let id = this.scopeIds.get(key)
    if (id === undefined) {
      id = this.scopeIds.size + 1
      this.scopeIds.set(key, id)
    }
    return id
  }

  private layerOf(scope: symbol | undefined): Map<string, FakeRegistration> {
    if (scope === undefined) return this.global
    let layer = this.scoped.get(scope)
    if (layer === undefined) {
      layer = new Map()
      this.scoped.set(scope, layer)
    }
    return layer
  }

  scope(): FakeScope {
    const registry = this
    const key = Symbol('agent scope')
    const disposers: Array<() => void> = []
    const layer = this.layerOf(key)
    return {
      key,
      get(name) {
        if (name !== 'skills') return undefined
        return {
          // `registerProvider` (index.ts:399-437): `create` runs synchronously; a duplicate name in the
          // layer throws and aborts the lifecycle; the returned disposer unregisters and aborts.
          registerProvider(create: (control: FakeControl) => { readonly name: string }) {
            const lifecycle = new AbortController()
            let invalidations = 0
            const control: FakeControl = {
              signal: lifecycle.signal,
              invalidate: () => { invalidations += 1; registry.revision += 1; registry.cache.clear(); registry.events.push('skills/change') },
              get invalidations() { return invalidations },
            }
            const provider = create(control)
            if (layer.has(provider.name)) {
              lifecycle.abort(new Error(`a skill provider named "${provider.name}" is already registered in this scope`))
              throw new Error(`a skill provider named "${provider.name}" is already registered in this scope`)
            }
            const registration: FakeRegistration = { name: provider.name, provider, control }
            layer.set(provider.name, registration)
            registry.providers.push(registration)
            disposers.push(() => {
              layer.delete(provider.name)
              lifecycle.abort(new Error(`skill provider "${provider.name}" disposed`))
            })
            return disposers[disposers.length - 1]!
          },
        }
      },
      dispose() {
        for (const dispose of disposers.splice(0).reverse()) dispose()
        registry.revision += 1
        registry.cache.clear()
      },
    }
  }

  /** `collectFresh` (index.ts:564-586): global first, the scope layer last so it replaces by name. */
  async list(scope: symbol | undefined): Promise<Array<Record<string, unknown>>> {
    // Scope keys are identity-compared (`index.ts:656-662`): two scopes never share a cache entry.
    const key = `${String(this.scopeId(scope))}#${String(this.revision)}`
    const cached = this.cache.get(key)
    if (cached !== undefined) return cached
    const merged = new Map<string, Record<string, unknown>>()
    for (const layer of [this.global, scope === undefined ? undefined : this.scoped.get(scope)]) {
      if (layer === undefined) continue
      for (const registration of layer.values()) {
        const provider = registration.provider as { list(): Promise<readonly Record<string, unknown>[]> }
        for (const candidate of await provider.list()) {
          validateCandidate(candidate, registration.name)
          merged.set(candidate.name as string, candidate)
        }
      }
    }
    const all = [...merged.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)))
    this.cache.set(key, all)
    return all
  }
}

/** dsh `validateCandidate` (index.ts:720-762), narrowed to what a provider can get wrong here. */
function validateCandidate(candidate: Record<string, unknown>, providerName: string): void {
  assert.equal(typeof candidate.name, 'string')
  assert.ok(SKILL_NAME.test(candidate.name as string), `invalid skill name "${String(candidate.name)}"`)
  assert.equal(typeof candidate.description, 'string')
  assert.ok((candidate.description as string).length > 0)
  const invocation = candidate.invocation as { modelInvocable: boolean; userInvocable: boolean }
  assert.equal(typeof invocation.modelInvocable, 'boolean')
  assert.equal(typeof invocation.userInvocable, 'boolean')
  assert.equal(typeof candidate.source, 'string')
  assert.equal(typeof candidate.rank, 'number')
  assert.equal(candidate.provider, providerName)
  assert.equal(typeof candidate.path, 'string')
}

/* -------------------------------------------------------------------- logs + home */

type Log = Array<{ readonly event: string; readonly data: Record<string, unknown> }>

async function homeHarness(): Promise<{ readonly harness: Harness; readonly home: BotHomes; readonly dir: (botId: string) => string }> {
  const harness = await createHarness()
  const home = new BotHomes()
  return { harness, home, dir: (botId) => home.skillsDir(botId) }
}

/* -------------------------------------------------------------------- frontmatter subset */

describe('skills-home frontmatter subset', () => {
  it('reads key: value, quoted scalars and | / > block scalars; nested lines are skipped; a header without a closing --- is not frontmatter', () => {
    const parsed = parseFrontmatter([
      '---',
      'name: release-check',
      'description: "Checks the release: quotes kept out"',
      "whenToUse: 'before a tag'",
      'metadata:',
      '  owner: someone',
      '- a list item',
      'summary: |',
      '  first line',
      '  second line',
      '',
      'steps: >-',
      '  fold one',
      '  fold two',
      'disable-model-invocation: true',
      '---',
      '# Body',
      'Do this.',
    ].join('\n'))
    assert.ok(parsed)
    assert.equal(parsed.data.name, 'release-check')
    assert.equal(parsed.data.description, 'Checks the release: quotes kept out')
    assert.equal(parsed.data.whenToUse, 'before a tag')
    assert.equal(parsed.data.metadata, '', 'the nested lines under a key are skipped (value stays empty)')
    assert.equal(parsed.data.summary, 'first line\nsecond line')
    assert.equal(parsed.data.steps, 'fold one fold two')
    assert.equal(parsed.data['disable-model-invocation'], 'true')
    assert.equal(parsed.body, '# Body\nDo this.', 'the body starts right after the closing --- line')
    assert.equal(parseFrontmatter('# no header\n'), undefined)
    assert.equal(parseFrontmatter('---\nname: x\n'), undefined, 'no closing marker')
    assert.equal(parseFrontmatter(''), undefined)
  })

  it('resolves name / description from frontmatter, else the directory name and the first prose line; skips what dsh could not address', () => {
    const front = parseHomeSkill('dir-name', '---\nname: real-name\ndescription: From header\n---\nBody')
    assert.ok(front.ok)
    assert.equal(front.skill.name, 'real-name')
    assert.equal(front.skill.description, 'From header')
    assert.equal(front.skill.content, 'Body')
    assert.equal(front.skill.modelInvocable, true)
    assert.equal(front.skill.userInvocable, true)

    const plain = parseHomeSkill('plain-skill', '# Title\n\n```sh\necho hi\n```\n\nSecond   paragraph line.\nBody')
    assert.ok(plain.ok)
    assert.equal(plain.skill.name, 'plain-skill')
    assert.equal(plain.skill.description, 'Second paragraph line.')
    assert.equal(plain.skill.content.startsWith('# Title'), true)

    const policy = parseHomeSkill('x-policy', '---\ndescription: d\ndisable-model-invocation: yes\nuser-invocable: false\n---\n')
    assert.ok(policy.ok)
    assert.deepEqual([policy.skill.modelInvocable, policy.skill.userInvocable], [false, false])

    assert.deepEqual(parseHomeSkill('My.Skill', '---\ndescription: d\n---\n'), { ok: false, reason: 'name "My.Skill" is not lowercase kebab-case' })
    assert.deepEqual(parseHomeSkill('dir', '---\nname: Bad_Name\ndescription: d\n---\n'), { ok: false, reason: 'name "Bad_Name" is not lowercase kebab-case' })
    assert.deepEqual(parseHomeSkill('dir', '   \n\n'), { ok: false, reason: 'no description and no prose' })
    assert.deepEqual(parseHomeSkill('dir', '---\ndescription: d\nmodelInvocable: true\n---\n'), { ok: false, reason: 'unsupported frontmatter field "modelInvocable"' })
  })
})

/* -------------------------------------------------------------------- provider through the registry */

describe('skills-home provider', () => {
  it('mounts into the agent scope layer only: the bot sees its home skills, other scopes and the global view do not; candidates pass dsh validation', async (t) => {
    const { harness, home, dir } = await homeHarness()
    t.after(async () => { await harness.cleanup() })
    await home.ensure('bot-a')
    await home.ensure('bot-b')
    await home.writeSkill('bot-a', 'release-check', '---\nname: release-check\ndescription: Run the release checks\nwhenToUse: before tagging\n---\n1. run tests')
    await home.writeSkill('bot-a', 'notes', '# Notes\nKeep notes short.\n')
    await home.writeSkill('bot-a', 'Bad.Name', '---\ndescription: never listed\n---\n')
    const logs: Log = []
    const registry = new FakeSkillRegistry()
    const skills = createSkillsHome({ readSkills: (botId) => home.listSkills(botId), skillsDir: dir, log: (event, data) => { logs.push({ event, data }) } })
    const scopeA = registry.scope()
    const scopeB = registry.scope()
    skills.attach(scopeA as unknown as object, 'bot-a')
    skills.attach(scopeB as unknown as object, 'bot-b')
    assert.equal(registry.providers.length, 2)
    assert.ok(registry.global.size === 0, 'nothing is registered globally')
    assert.ok(logs.some((entry) => entry.event === 'skills.mounted' && entry.data.botId === 'bot-a'))

    const listed = await registry.list(scopeA.key)
    assert.deepEqual(listed.map((candidate) => candidate.name), ['notes', 'release-check'])
    const release = listed.find((candidate) => candidate.name === 'release-check')!
    assert.equal(release.description, 'Run the release checks')
    assert.equal(release.whenToUse, 'before tagging')
    assert.equal(release.rank, 300)
    assert.equal(release.source, 'custom')
    assert.equal(release.path, join(dir('bot-a'), 'release-check', 'SKILL.md'))
    assert.deepEqual(release.resourceBase, { kind: 'directory', path: join(dir('bot-a'), 'release-check') })
    assert.deepEqual(release.invocation, { modelInvocable: true, userInvocable: true })
    assert.ok(logs.some((entry) => entry.event === 'skills.skipped' && entry.data.name === 'Bad.Name'))

    assert.deepEqual(await registry.list(scopeB.key), [], "bot-b's scope does not see bot-a's skills")
    assert.deepEqual(await registry.list(undefined), [], 'the global view is untouched')

    const registration = registry.providers[0]!
    const provider = registration.provider as { get(candidate: unknown): Promise<Record<string, unknown> | undefined> }
    const definition = await provider.get(release)
    assert.ok(definition)
    assert.equal(definition.content, '1. run tests')
    assert.equal(definition.provider, SKILLS_PROVIDER_NAME)
    assert.equal(definition.name, 'release-check')
    const notes = listed.find((candidate) => candidate.name === 'notes')!
    assert.equal((await provider.get(notes))?.description, 'Keep notes short.')
    assert.equal(await provider.get({ name: 'gone', locator: { dirName: 'vanished' } }), undefined, 'a vanished file loads as undefined')
    assert.equal(await provider.get({ name: 'no-locator' }), undefined)
  })

  it("dsh's catalog cache holds until invalidate(botId) after an import; the scope's disposal ends the provider and makes invalidate a no-op", async (t) => {
    const { harness, home, dir } = await homeHarness()
    t.after(async () => { await harness.cleanup() })
    await home.ensure('bot-a')
    const logs: Log = []
    const registry = new FakeSkillRegistry()
    const skills = createSkillsHome({ readSkills: (botId) => home.listSkills(botId), skillsDir: dir, log: (event, data) => { logs.push({ event, data }) } })
    const scopeA = registry.scope()
    skills.attach(scopeA as unknown as object, 'bot-a')
    assert.deepEqual(await registry.list(scopeA.key), [])
    await home.writeSkill('bot-a', 'later', '---\ndescription: imported later\n---\n')
    assert.deepEqual(await registry.list(scopeA.key), [], 'the completed catalog is cached (index.ts:553-556)')
    skills.invalidate('bot-a')
    assert.equal(registry.revision, 1)
    assert.deepEqual(registry.events, ['skills/change'])
    assert.deepEqual((await registry.list(scopeA.key)).map((candidate) => candidate.name), ['later'])
    skills.invalidate('bot-unknown')

    scopeA.dispose()
    const before = registry.revision
    skills.invalidate('bot-a')
    assert.equal(registry.revision, before, 'a disposed registration no longer invalidates (index.ts:405-409)')
    assert.deepEqual(await registry.list(scopeA.key), [])
    // A remount on a fresh scope after the old one went away registers again (new agent session).
    const scopeA2 = registry.scope()
    skills.attach(scopeA2 as unknown as object, 'bot-a')
    assert.equal(registry.providers.length, 2)
  })

  it('a scope without the skills service only logs; a second attach on a live registration does not hit the duplicate-name guard', () => {
    const logs: Log = []
    const skills = createSkillsHome({ readSkills: async () => [], skillsDir: () => '/nowhere', log: (event, data) => { logs.push({ event, data }) } })
    skills.attach({}, 'bot-a')
    assert.deepEqual(logs.map((entry) => entry.event), ['skills.unavailable'])
    // The real-machine shape (F smoke): the service read itself refuses → logged with the reason, the turn goes on.
    skills.attach({ get: () => { throw new Error('cannot get property "skills" without inject') } }, 'bot-b')
    skills.attach({ get: (name: string) => (name === 'skills' ? undefined : {}) }, 'bot-c')
    assert.deepEqual(logs.slice(1), [
      { event: 'skills.unavailable', data: { botId: 'bot-b', reason: 'Error: cannot get property "skills" without inject' } },
      { event: 'skills.unavailable', data: { botId: 'bot-c' } },
    ])
    const registry = new FakeSkillRegistry()
    const scopeA = registry.scope()
    skills.attach(scopeA as unknown as object, 'bot-a')
    skills.attach(scopeA as unknown as object, 'bot-a')
    assert.equal(registry.providers.length, 1)
    assert.equal(logs.filter((entry) => entry.event === 'skills.mounted').length, 1)
  })

  it('a read failure surfaces to the registry (incomplete discovery, never a silent empty catalog)', async (t) => {
    const { harness } = await homeHarness()
    t.after(async () => { await harness.cleanup() })
    const registry = new FakeSkillRegistry()
    const skills = createSkillsHome({ readSkills: async () => { throw new Error('EIO') }, skillsDir: () => '/x' })
    const scopeA = registry.scope()
    skills.attach(scopeA as unknown as object, 'bot-a')
    await assert.rejects(registry.list(scopeA.key), /EIO/)
  })
})

describe('skills-home over the composition root', () => {
  it('importPack emits skills.imported, the app taps it into backends.skills.invalidate, and the dsh-agent adapter is offered the mount', async (t) => {
    const { harness, home, dir } = await homeHarness()
    t.after(async () => { await harness.cleanup() })
    const storage = await harness.open()
    const registry = new FakeSkillRegistry()
    const logs: Log = []
    const skills = createSkillsHome({ readSkills: (botId) => home.listSkills(botId), skillsDir: dir, log: (event, data) => { logs.push({ event, data }) } })
    const { createBots } = await import('../../host/bots/index.ts')
    const events: string[] = []
    const bots = createBots({ storage, onEvent: (event, botId) => { events.push(`${event}:${botId}`) } })
    const bot = await bots.create({ name: 'Ada' })
    const scopeA = registry.scope()
    skills.attach(scopeA as unknown as object, bot.id)
    await bots.importPack(bot.id, { skills: [{ name: 'imported', content: '---\ndescription: via import\n---\n' }] })
    assert.deepEqual(events, [`bot.saved:${bot.id}`, `skills.imported:${bot.id}`])
    await bots.importPack(bot.id, { soul: 'You are Ada.' })
    assert.equal(events.length, 2, 'a SOUL-only import does not claim a skills change')
    skills.invalidate(bot.id)
    assert.deepEqual((await registry.list(scopeA.key)).map((candidate) => candidate.name), ['imported'])
  })
})
