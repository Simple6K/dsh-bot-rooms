/**
 * Locks the browser bundle to the lazy-CJS factory format the dsh module loader expects
 * (docs/ref/evidence/dsh-client-contract.json, "bundle 工厂注册（逐字模板）").
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8')

interface Registration {
  id: string
  chunk?: string
  deps?: string[]
  factory: (require: (spec: string) => unknown) => Record<string, unknown>
  meta?: unknown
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
  runInNewContext(source, { window })
  assert.ok(captured, 'window.__ModuleLoader__.load must be called')
  return captured
}

test('entry file opens with the loader registration and closes by returning module.exports', () => {
  assert.ok(source.startsWith('window.__ModuleLoader__.load({\n\tid: "dsh-bot-rooms",\n\tfactory: (require) => {'), source.slice(0, 120))
  assert.match(source, /\n\t\treturn module\.exports;\n\t\}\n\}\);\n\n\/\/# sourceMappingURL=client\.js\.map\n?$/u)
  assert.match(source, /\n\t\tvar module = \{ exports: \{\} \};\n\t\tvar exports = module\.exports;\n/u)
})

test('the registered factory is lazy: no module body runs until factory(require) is called', () => {
  const registration = register()
  assert.equal(registration.id, 'dsh-bot-rooms')
  assert.equal(registration.chunk, undefined, 'the entry is not a chunk')
  assert.equal(registration.provides, undefined, 'a feature plugin never provides module ids')
  assert.equal(registration.meta, undefined, 'no stylesheets in S0')
  assert.equal(typeof registration.factory, 'function')
})

test('factory materializes the plugin exports through the module-table require', () => {
  const registration = register()
  const requested: string[] = []
  const require = (specifier: string): unknown => {
    requested.push(specifier)
    // Every external is a platform module the shell answers; a Proxy stands in for its exports.
    return new Proxy({}, { get: (_target, key) => (key === '__esModule' ? true : String(key)) })
  }
  const exports = registration.factory(require)
  assert.equal(typeof exports.apply, 'function')
  // Arrays come from the vm realm; compare by value through this realm's Array.
  assert.deepEqual(Array.from(exports.inject as string[]), ['slots', 'layout', 'locale'])
  assert.equal(exports.PANEL_ID, 'bot-rooms')
  assert.equal(exports.NS, 'botRooms')
  const baseline = new Set([
    'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis', 'zod', '@tanstack/react-virtual',
    '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-dockkit',
  ])
  assert.deepEqual(requested, ['react/jsx-runtime'])
  for (const specifier of requested) assert.ok(baseline.has(specifier), `non-baseline require "${specifier}" cannot be answered by the module table`)
})
