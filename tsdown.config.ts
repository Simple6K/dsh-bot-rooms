/**
 * Dual-face build: host ESM entry (lib/index.js) + browser lazy-CJS entry (lib/client.js).
 *
 * The client face reproduces the `clientBundle` preset of
 * deepseek-harness/packages/client/tsdown.client.ts, which is not a published package:
 * baseline externals stay `require()` calls answered by the shell module table, every other
 * bare specifier is inlined, and the output is wrapped in the `window.__ModuleLoader__.load`
 * registration (banner :1512-1527, footer :1532, intro :1533).
 */
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { defineConfig, type UserConfig } from 'tsdown'

interface PackageManifest {
  name: string
  version: string
  dsh?: { client?: { external?: string[] } }
}

const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as PackageManifest
const id = manifest.name

/** Global stylesheet installed through the module loader's `meta().stylesheets` (document-styles.ts:84-92). */
const STYLESHEET_PATH = 'client/styles.css'
const stylesheetCss = readFileSync(new URL(`./${STYLESHEET_PATH}`, import.meta.url), 'utf8')

/** deepseek-harness/packages/client/web/src/platform.ts:13-20 — implicit for every dynamic bundle. */
const PLATFORM_MODULES = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis',
  'zod', '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
] as const

/** A request for `<spec>` also covers `<spec>/client` (tsdown.client.ts:650-658). */
const requested = new Set<string>([...PLATFORM_MODULES, ...(manifest.dsh?.client?.external ?? [])])
const isRequested = (specifier: string): boolean =>
  requested.has(specifier) || requested.has(specifier.endsWith('/client') ? specifier.slice(0, -'/client'.length) : specifier)

const host: UserConfig = {
  name: `${id}/host`,
  entry: { index: 'host/index.ts' },
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  target: 'node24',
  sourcemap: true,
  dts: false,
  // The Node entry is written beside the browser entry; cleaning here would wipe it.
  clean: false,
  // S2: the zero-dependency prompt MCP server is spawned by path, so it ships beside the bundle
  // (`host/backends/claude-stream-json/index.ts` resolves `./prompt-server.mjs` next to itself).
  copy: 'host/backends/claude-stream-json/prompt-server.mjs',
  // `"type": "module"` makes tsdown default to `.mjs`; exports["."] must stay `./lib/index.js`.
  outExtensions: () => ({ js: '.js' }),
  define: {
    // Reported by GET /ping; the bundled entry cannot resolve ../../package.json from lib/.
    'process.env.BOT_ROOMS_VERSION': JSON.stringify(manifest.version),
  },
  deps: {
    // Shared-identity packages (cordis, zod) resolve from the running dsh installation at load time.
    neverBundle: (specifier: string): boolean => !specifier.startsWith('.') && !isAbsolute(specifier),
  },
}

const client: UserConfig = {
  name: `${id}/client`,
  entry: { client: 'client/index.tsx' },
  outDir: 'lib',
  format: 'cjs',
  platform: 'browser',
  target: 'es2024',
  sourcemap: true,
  dts: false,
  clean: false,
  deps: {
    neverBundle: isRequested,
    alwaysBundle: (specifier) => !isRequested(specifier),
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
    'import.meta.env.MODE': JSON.stringify(process.env.NODE_ENV ?? 'production'),
    'import.meta.env': JSON.stringify({ MODE: process.env.NODE_ENV ?? 'production' }),
  },
  inputOptions: {
    resolve: {
      conditionNames: [
        (process.env.NODE_ENV ?? 'production') === 'development' ? 'development' : 'production',
        'browser', 'import', 'module', 'default',
      ],
    },
  },
  // Banner / intro / footer must be rolldown-level output options: tsdown's own `banner`/`footer`
  // are applied as postBanner/postFooter, i.e. after rolldown's CJS shim, which would land outside
  // the factory. This mirrors dsh's preset (tsdown.client.ts:1505-1533).
  outputOptions: {
    entryFileNames: 'client.js',
    chunkFileNames: 'client.[name]',
    sourcemapExcludeSources: false,
    banner: () => `window.__ModuleLoader__.load({ id: ${JSON.stringify(id)}, factory: (require) => {`,
    intro: 'var module = { exports: {} }; var exports = module.exports;',
    // `meta` is the deferred stylesheet metadata the shell installs on materialization
    // (ClientModuleMeta, deepseek-harness/packages/util/package-manifest/src/client-module.ts:4-12).
    footer: `return module.exports; }, meta: () => ({ stylesheets: { ${JSON.stringify(STYLESHEET_PATH)}: { text: () => ${JSON.stringify(stylesheetCss)} } } }) });`,
  },
}

// Standalone offline rollback entry. A separate build avoids shared chunks in the host plugin.
const rollback: UserConfig = {
  name: `${id}/rollback`, entry: { rollback: 'host/storage/rollback.ts' },
  outDir: 'lib', platform: 'node', target: 'node24', format: 'esm', clean: false, dts: false,
  deps: host.deps!, outExtensions: () => ({ js: '.js' }),
}
export default defineConfig([host, client, rollback])
