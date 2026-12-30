/**
 * Locks the package manifest and bundle layer to the dsh bundle/client contract
 * (docs/user/develop/basic/publish.md; packages/client/modules/README.md "Declaring a client plugin").
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

interface Manifest {
  name: string
  type: string
  main: string
  exports: Record<string, string>
  engines: { dsh?: string; node?: string }
  dsh: { manifestVersion?: number; bundle?: { patch?: string }; client?: { platform?: string; inject?: string[]; external?: string[] } }
  peerDependencies: Record<string, string>
  devDependencies: Record<string, string>
}

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as Manifest
const patch = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')

test('manifest declares a bundle whose patch is exported', () => {
  assert.equal(pkg.name, 'dsh-bot-rooms')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.dsh.bundle?.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.manifestVersion, 1)
  assert.equal(pkg.exports['./cordis.patch.yml'], './cordis.patch.yml')
})

test('manifest declares the web client half with a ./client export', () => {
  assert.equal(pkg.dsh.client?.platform, 'web')
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.equal(pkg.exports['.'], './lib/index.js')
  assert.equal(pkg.main, 'lib/index.js')
  assert.equal(pkg.dsh.client?.external, undefined, 'baseline externals are implicit; never repeat them')
  for (const name of pkg.dsh.client?.inject ?? []) assert.ok(name !== 'dsh-bot-rooms', 'a package never lists itself')
})

test('engines pin the dsh range and the Node floor', () => {
  // dsh checks this range alone, with prereleases included (`app-boot/src/plugin-compatibility.ts`). It covers
  // 0.2.3-alpha.4, the 0.3 line (0.3.0-rc.1 and 0.3.0 itself) and the 0.4 line (0.4.0-rc.1, 2026-12-28: typecheck and the
  // suite against its packages; the real-machine check is `VERIFICATION.md`「dsh 0.4.0-rc.1」).
  assert.equal(pkg.engines.dsh, '>=0.2.2-rc.3 <0.5.0')
  assert.equal(pkg.engines.node, '>=24.22.3')
  // dsh only reads the dsh-* peers when engines.dsh is absent; they say the same thing so the two cannot drift apart.
  for (const name of ['@deepseek-ai/dsh-brand', '@deepseek-ai/dsh-host-webserver', '@deepseek-ai/dsh-llm']) assert.equal(pkg.peerDependencies[name], pkg.engines.dsh, name)
})

test('better-sidebar is declared as the hard-dependency peer', () => {
  // Two alternatives because node-semver only lets a prerelease satisfy a comparator with the same
  // `major.minor.patch` that itself carries a tag: 0.33.x (dsh rc.5) and 0.34.0-alpha.x (dsh alpha).
  // 0.34.1 (dsh 0.3.0-rc.x) needs no second alternative; 0.35.x / 0.36.0 are untested and stay out.
  // The third alternative is the dsh 0.4 line's own build: 0.37.0 (2026-12-27) declares `dsh >=0.4.0-rc.1 <0.5.0`.
  // Its ceiling is the sidebar's own line (`<0.38`), not dsh's: a range is on the sidebar's version, where 0.37 > 0.5.
  const range = '>=0.33.0 <0.35 || >=0.34.0-0 <0.35 || >=0.37.0 <0.38'
  assert.equal(pkg.peerDependencies['dsh-better-sidebar'], range)
  assert.ok(inRange('0.33.0', range) && inRange('0.34.0-alpha.4', range) && inRange('0.34.1', range) && inRange('0.37.0', range), 'every paired build is admitted')
  assert.ok(!inRange('0.35.1', range) && !inRange('0.36.0', range) && !inRange('0.38.0', range), 'untested lines stay out')
  // Typecheck against the build the dsh 0.4.0-rc.1 app pairs with; 0.34.1 (dsh 0.3.x) still loads there through includePrerelease.
  assert.equal(pkg.devDependencies['dsh-better-sidebar'], '0.37.0', 'typecheck against the build the real dsh 0.4.0-rc.1 loads')
  assert.ok(inRange(pkg.devDependencies['dsh-better-sidebar']!, range), 'the pinned dev dependency satisfies the peer range')
  assert.ok('@deepseek-ai/cordis' in pkg.peerDependencies, 'cordis is both a peer and a dev dependency')
})

/** `>=a <b || >=c <d` over the numeric dotted part only (every bound here is a plain release); an alternative whose floor is not below its ceiling admits nothing. */
function inRange(version: string, range: string): boolean {
  const tuples = (value: string): number[] => value.split('-')[0]!.split('.').map(Number)
  const compare = (a: number[], b: number[]): number => {
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
      const difference = (a[index] ?? 0) - (b[index] ?? 0)
      if (difference !== 0) return difference
    }
    return 0
  }
  const actual = tuples(version)
  return range.split(' || ').some((alternative) => {
    const bounds = /^>=(\S+) <(\S+)$/u.exec(alternative.trim())
    assert.ok(bounds, `alternative "${alternative}" is not a >=floor <ceiling pair`)
    const floor = tuples(bounds[1]!), ceiling = tuples(bounds[2]!)
    assert.ok(compare(floor, ceiling) < 0, `alternative "${alternative}" admits nothing: its floor is not below its ceiling`)
    return compare(actual, floor) >= 0 && compare(actual, ceiling) < 0
  })
}

test('one bare root carries the client, an auxiliary preference row supplies the task namespace', async () => {
  assert.match(patch, /- insert:\n\s+- id: bot-rooms\n\s+name: dsh-bot-rooms\n/u)
  assert.equal(patch.match(/name: dsh-bot-rooms$/gmu)?.length, 1)
  assert.match(patch, /id: auxiliary-model-bot-rooms-task-summary\n\s+name: dsh-bot-rooms\/auxiliary-slot/u)
  const slotSource = readFileSync(new URL('../../host/auxiliary-slot.mjs', import.meta.url), 'utf8')
  assert.match(slotSource, /await import\(/u)
  assert.doesNotMatch(slotSource, /createRequire/u)
  const slot = await import(new URL('../../host/auxiliary-slot.mjs', import.meta.url).href)
  assert.deepEqual(slot.inject, ['auxiliaryModel'])
  assert.equal(typeof slot.Config, 'function')
})
