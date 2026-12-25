/**
 * #29: the spawn double hands a child the env the production seam hands it — the inherited env scrubbed of
 * credential-named and `DSH_*` entries, then the spec's explicit entries. The adapters rely on that order
 * (`host/backends/process.ts` `spawnEnvOf`: 「explicit env merges after the scrub」); without it a bot session
 * running the suite leaks its live `DSH_BOT_ROOMS_*` set (config path, bot / dispatch id) into every fake CLI.
 */
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { createNodeSpawn } from './helpers/node-spawn.ts'

const planted = {
  DSH_BOT_ROOMS_CLI_CONFIG: '/planted/dsh-bot-rooms/cli.json',
  DSH_BOT_ROOMS_DISPATCH_ID: 'disp_planted',
  DSH_BOT_ROOMS_TOKEN: 'planted-session-token', // the spec sets this one explicitly: the spec must win
  DSH_HOME: '/planted/home',
  PLANTED_API_KEY: 'planted-key',
}

test('the double scrubs DSH_* and credential-named entries from the inherited env; the spec env wins; the rest passes through', async () => {
  const before = Object.fromEntries(Object.keys(planted).map((key) => [key, process.env[key]]))
  Object.assign(process.env, planted)
  try {
    const spawn = createNodeSpawn()
    const handle = spawn({
      argv: [process.execPath, '-e', 'process.stdout.write(JSON.stringify(process.env))'],
      cwd: tmpdir(),
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: 100,
      env: { DSH_BOT_ROOMS_TOKEN: 'explicit-token', DSH_BOT_ROOMS_BOT_ID: 'bot_explicit' },
    })
    let out = ''
    handle.stdout?.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    const outcome = await handle.done
    assert.equal(outcome.exitCode, 0)
    const env = JSON.parse(out) as Record<string, string>
    for (const key of Object.keys(planted)) {
      if (key === 'DSH_BOT_ROOMS_TOKEN') continue
      assert.equal(env[key], undefined, `${key} from the session must not reach the child`)
    }
    assert.equal(env.DSH_BOT_ROOMS_TOKEN, 'explicit-token', 'the spec entry wins')
    assert.equal(env.DSH_BOT_ROOMS_BOT_ID, 'bot_explicit')
    assert.equal(env.DSH_BOT_ROOMS_DISPATCH_ID, undefined, 'a turn child gets no dispatch id — not the session one')
    assert.equal(typeof env.PATH, 'string', 'an unrelated entry passes through')
    assert.equal(spawn.calls[0]?.spec.env?.DSH_BOT_ROOMS_TOKEN, 'explicit-token', 'the recorded spec is the one given')
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
