/**
 * Locks the browser bundle to the lazy-CJS factory format the dsh module loader expects
 * (docs/ref/evidence/dsh-client-contract.json, "bundle 工厂注册（逐字模板）").
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as zod from 'zod'

const source = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8')

interface StylesheetDescriptor {
  text: (context: unknown) => string
}

interface Registration {
  id: string
  chunk?: string
  deps?: string[]
  factory: (require: (spec: string) => unknown) => Record<string, unknown>
  meta?: () => { stylesheets?: Record<string, StylesheetDescriptor> }
  provides?: unknown
}

function register(): Registration {
  let captured: Registration | undefined
  const window = {
    __ModuleLoader__: {
      load(registration: Registration): void {
        assert.equal(captured, undefined, 'the entry must register exactly once')
        captured = registration
      },
    },
  }
  runInNewContext(source, { window, console })
  assert.ok(captured, 'window.__ModuleLoader__.load must be called')
  return captured
}

test('entry file opens with the loader registration and closes with the stylesheet metadata', () => {
  assert.ok(source.startsWith('window.__ModuleLoader__.load({\n\tid: "dsh-bot-rooms",\n\tfactory: (require) => {'), source.slice(0, 120))
  assert.match(source, /\n\t\tvar module = \{ exports: \{\} \};\n\t\tvar exports = module\.exports;\n/u)
  // `meta` carries the one stylesheet the shell installs on materialization (client-module.ts:4-12).
  assert.ok(source.includes('\n\t\treturn module.exports;\n\t},\n\tmeta: () => ({ stylesheets: { "client/styles.css": { text: () => "'), 'stylesheet metadata follows module.exports')
  assert.match(source, /\} \} \}\)\n\}\);\n\n\/\/# sourceMappingURL=client\.js\.map\n?$/)
})

test('the registered factory is lazy: no module body runs until factory(require) is called', () => {
  const registration = register()
  assert.equal(registration.id, 'dsh-bot-rooms')
  assert.equal(registration.chunk, undefined, 'the entry is not a chunk')
  assert.equal(registration.provides, undefined, 'a feature plugin never provides module ids')
  assert.equal(typeof registration.factory, 'function')
  const stylesheets = registration.meta?.().stylesheets
  assert.deepEqual(stylesheets === undefined ? [] : Object.keys(stylesheets), ['client/styles.css'])
  const css = stylesheets?.['client/styles.css']?.text({ asset: () => '' })
  assert.ok(css?.includes('--br-bg: #151517'), 'design tokens from the prototype are shipped')
  assert.ok(css?.includes('.br-root'), 'every rule is scoped under .br-root')
})

/** A stand-in for a platform module whose members are both callable and indexable. */
const callable: unknown = new Proxy(() => callable, {
  get: (_target, key) => (key === '__esModule' ? true : callable),
  apply: () => callable,
})

test('factory materializes the plugin exports through the module-table require', () => {
  const registration = register()
  const requested: string[] = []
  const require = (specifier: string): unknown => {
    requested.push(specifier)
    // zod builds the shared schemas at materialization, so the real module stands in; every other
    // external is a platform module the shell answers and a Proxy suffices.
    if (specifier === 'zod') return zod
    // react is touched at module top level (createContext), so the stand-in must be callable.
    return callable
  }
  const exports = registration.factory(require)
  assert.equal(typeof exports.apply, 'function')
  assert.equal(typeof exports.createStore, 'function')
  // Arrays come from the vm realm; compare by value through this realm's Array.
  assert.deepEqual(Array.from(exports.inject as string[]), ['slots', 'layout', 'locale', 'betterSidebar'])
  assert.equal(exports.PANEL_ID, 'bot-rooms')
  assert.equal(exports.NS, 'botRooms')
  const dictionary = exports.DICTIONARY as Record<'zh' | 'en', Record<string, string>>
  assert.equal(dictionary.zh['panel'], '机器人房间')
  assert.deepEqual(Object.keys(dictionary.zh).sort(), Object.keys(dictionary.en).sort(), 'zh / en list the same keys')
  const baseline = new Set([
    'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis', 'zod', '@tanstack/react-virtual',
    '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-dockkit',
  ])
  assert.deepEqual(requested.sort(), ['@deepseek-ai/dsh-client-ui-primitives', 'react', 'react/jsx-runtime', 'zod'])
  for (const specifier of requested) assert.ok(baseline.has(specifier), `non-baseline require "${specifier}" cannot be answered by the module table`)
})
