#!/usr/bin/env node
/**
 * `bot-rooms` — the CLI an ACP subprocess (Claude Code, Codex, …) calls to reach the dsh-bot-rooms
 * Facade (design 3.5 tool reach, ADR-13). Plain Node, no dependencies: it posts one verb to the
 * plugin's local route with the token from the environment or the private config file the host
 * wrote at startup. The token is never printed.
 *
 *   bot-rooms <verb> [options]
 *
 *   progress       --dispatch-id <id> --text "<step>" [--state running|done|failed]
 *   worker-done    --dispatch-id <id> --subject "<summary>" --body "<details>" [--outcome failed]
 *   item-add       --bot-id <id> --room-id <roomId | exact room name> --title "<title>" [--description "<what it is about>"]
 *   item-update    --bot-id <id> [--item-id <id>] [--to <status>] [--note "<text>"] [--comment "<text>"] [--title "<t>"] [--description "<d>"]
 *   item-ask       --bot-id <id> [--item-id <id>] --questions '<json array of {prompt, options}>'
 *   memory-write   --bot-id <id> --text "<note>" [--op-key <key>]
 *   handoff-reply  --bot-id <id> --handoff-id <id> --accept <true|false> [--reason "<text>"]
 *   dispatch       --bot-id <id> --room-id <roomId | exact room name> --task "<complete task>" [--repo <path>] [--item-id <id>]
 *   dispatch-follow-up --bot-id <id> --dispatch-id <id> --revision "<what to change, add or retry>" --mode resume|fresh [--timeout-ms 120000]
 *   prev-round     --dispatch-id <id>
 *
 *   options: --url <origin>  --token-file <path>  --timeout-ms <n>  --help
 *   env:     DSH_BOT_ROOMS_CLI_URL  DSH_BOT_ROOMS_TOKEN  DSH_BOT_ROOMS_CLI_CONFIG
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const CLI_PREFIX = '/dsh-bot-rooms/cli'
export const TOKEN_HEADER = 'x-bot-rooms-token'

const VERBS = ['progress', 'worker-done', 'item-add', 'item-update', 'item-ask', 'memory-write', 'handoff-reply', 'dispatch', 'dispatch-follow-up', 'prev-round']

const HELP = `bot-rooms <verb> [options]

verbs:
  progress       --dispatch-id <id> --text "<step>" [--state running|done|failed]
  worker-done    --dispatch-id <id> --subject "<summary>" --body "<details>" [--outcome failed]
  prev-round     --dispatch-id <id>        (the previous round of a follow-up worker's task; null for a first round)
  item-add       --bot-id <id> --room-id <roomId | exact room name> --title "<title>" [--description "<what it is about>"]   (a work item you own, planned; the answer carries its id)
  人 @ 交办的那一轮可省 --item-id。
  item-update    --bot-id <id> [--item-id <id>] [--to <status>] [--note "<text>"] [--comment "<text>"] [--title "<t>"] [--description "<d>"]
  item-ask       --bot-id <id> [--item-id <id>] --questions '<json array of {prompt, options}>'
  memory-write   --bot-id <id> --text "<note>" [--op-key <key>]
  handoff-reply  --bot-id <id> --handoff-id <id> --accept <true|false> [--reason "<text>"]
  dispatch       --bot-id <id> --room-id <roomId | exact room name> --task "<complete task>" [--repo <path>] [--item-id <id>]
  dispatch-follow-up --bot-id <id> --dispatch-id <id> --revision "<what to change, add or retry>" --mode <resume|fresh> [--timeout-ms 120000]   (next round of a worker's task, same worktree; resume continues the previous round's agent session, fresh starts a new one with a pointer; the running round is cancelled first, so allow 120 s)

options:
  --url <origin>      dsh webserver origin (env DSH_BOT_ROOMS_CLI_URL, else the config file)
  --token-file <path> private JSON {url, token} the host wrote (env DSH_BOT_ROOMS_CLI_CONFIG)
  --timeout-ms <n>    request timeout (default 30000)
  --help              this text

The token comes from --token-file / DSH_BOT_ROOMS_TOKEN and is never printed.`

export function parseArgs(argv) {
  const options = {}
  const positional = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      if (eq !== -1) {
        options[arg.slice(2, eq)] = arg.slice(eq + 1)
        continue
      }
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`option ${arg} needs a value`)
      options[arg.slice(2)] = value
      i += 1
      continue
    }
    positional.push(arg)
  }
  return { options, positional }
}

const KEYS = {
  'dispatch-id': 'dispatchId', 'bot-id': 'botId', 'item-id': 'itemId', 'handoff-id': 'handoffId', 'room-id': 'roomId',
  'op-key': 'opKey', 'timeout-ms': 'timeoutMs', 'token-file': 'tokenFile',
}

export function camelize(key) {
  return KEYS[key] ?? key
}

function required(options, names) {
  for (const name of names) {
    if (options[name] === undefined || String(options[name]).length === 0) throw new Error(`--${name.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)} is required`)
  }
}

/** Body of one verb from the parsed options; throws on a missing or malformed field. */
export function bodyFor(verb, raw) {
  const options = Object.fromEntries(Object.entries(raw).map(([key, value]) => [camelize(key), value]))
  switch (verb) {
    case 'progress': {
      required(options, ['dispatchId', 'text'])
      return { dispatchId: options.dispatchId, text: options.text, ...(options.state === undefined ? {} : { state: options.state }) }
    }
    case 'worker-done': {
      required(options, ['dispatchId', 'subject', 'body'])
      return { dispatchId: options.dispatchId, subject: options.subject, body: options.body, ...(options.outcome === undefined ? {} : { outcome: options.outcome }) }
    }
    case 'item-update': {
      required(options, ['botId'])
      const body = { botId: options.botId, itemId: options.itemId }
      for (const key of ['to', 'note', 'comment', 'title', 'description']) if (options[key] !== undefined) body[key] = options[key]
      return body
    }
    case 'item-add': {
      required(options, ['botId', 'roomId', 'title'])
      return { botId: options.botId, roomId: options.roomId, title: options.title, ...(options.description === undefined ? {} : { description: options.description }) }
    }
    case 'item-ask': {
      required(options, ['botId', 'questions'])
      let questions
      try {
        questions = JSON.parse(options.questions)
      } catch (error) {
        throw new Error(`--questions is not JSON: ${error instanceof Error ? error.message : String(error)}`)
      }
      return { botId: options.botId, itemId: options.itemId, questions }
    }
    case 'memory-write': {
      required(options, ['botId', 'text'])
      return { botId: options.botId, delta: options.text, ...(options.opKey === undefined ? {} : { opKey: options.opKey }) }
    }
    case 'handoff-reply': {
      required(options, ['botId', 'handoffId', 'accept'])
      const accept = options.accept === 'true' ? true : options.accept === 'false' ? false : null
      if (accept === null) throw new Error('--accept must be true or false')
      return { botId: options.botId, handoffId: options.handoffId, accept, ...(options.reason === undefined ? {} : { reason: options.reason }) }
    }
    case 'dispatch': {
      required(options, ['botId', 'roomId', 'task'])
      return { botId: options.botId, roomId: options.roomId, task: options.task, ...(options.repo === undefined ? {} : { repo: options.repo }), ...(options.itemId === undefined ? {} : { itemId: options.itemId }) }
    }
    case 'dispatch-follow-up': {
      required(options, ['botId', 'dispatchId', 'revision', 'mode'])
      // Checked here too (like --accept): a typo must not cost the round trip and the cancel it could have started.
      if (options.mode !== 'resume' && options.mode !== 'fresh') throw new Error('--mode must be resume or fresh')
      return { botId: options.botId, dispatchId: options.dispatchId, revision: options.revision, mode: options.mode }
    }
    case 'prev-round': {
      required(options, ['dispatchId'])
      return { dispatchId: options.dispatchId }
    }
    default:
      throw new Error(`unknown verb ${verb}; verbs: ${VERBS.join(', ')}`)
  }
}

export function readConfig(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch {
    return {}
  }
}

export function defaultConfigPath(env = process.env) {
  const home = env.DSH_HOME !== undefined && env.DSH_HOME.trim().length > 0 ? env.DSH_HOME : join(homedir(), '.dsh')
  return join(home, 'dsh-bot-rooms', 'cli.json')
}

/** Resolves origin + token: explicit flag > env > config file. Returns undefined fields when absent. */
export function resolveTarget(options, env = process.env) {
  const config = readConfig(options.tokenFile ?? env.DSH_BOT_ROOMS_CLI_CONFIG ?? defaultConfigPath(env))
  return {
    url: options.url ?? env.DSH_BOT_ROOMS_CLI_URL ?? (typeof config.url === 'string' ? config.url : undefined),
    token: env.DSH_BOT_ROOMS_TOKEN ?? (typeof config.token === 'string' ? config.token : undefined),
  }
}

export async function call(verb, body, target, { fetchImpl = fetch, timeoutMs = 30_000 } = {}) {
  if (target.url === undefined) throw new Error('no dsh origin: pass --url or set DSH_BOT_ROOMS_CLI_URL')
  if (target.token === undefined) throw new Error('no token: set DSH_BOT_ROOMS_TOKEN or point --token-file at the host config')
  const response = await fetchImpl(`${target.url.replace(/\/$/u, '')}${CLI_PREFIX}/${verb}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [TOKEN_HEADER]: target.token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  let payload
  const text = await response.text()
  try {
    payload = JSON.parse(text)
  } catch {
    payload = { ok: false, code: 'internal', message: `non-JSON response (${String(response.status)})` }
  }
  if (!response.ok || payload.ok !== true) {
    const error = new Error(`${payload.code ?? String(response.status)}${payload.message === undefined ? '' : `: ${payload.message}`}`)
    error.code = payload.code ?? 'internal'
    error.status = response.status
    throw error
  }
  return payload.result
}

export async function main(argv, env = process.env, io = { stdout: console.log, stderr: console.error }) {
  let parsed
  try {
    parsed = parseArgs(argv)
  } catch (error) {
    io.stderr(`bot-rooms: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  if (parsed.options.help === true || parsed.positional.length === 0) {
    io.stdout(HELP)
    return parsed.options.help === true ? 0 : 2
  }
  const [verb, ...extra] = parsed.positional
  if (extra.length > 0 || !VERBS.includes(verb)) {
    io.stderr(`bot-rooms: unknown verb ${parsed.positional.join(' ')}; verbs: ${VERBS.join(', ')}`)
    return 2
  }
  let body
  try {
    body = bodyFor(verb, parsed.options)
  } catch (error) {
    io.stderr(`bot-rooms: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  const timeoutMs = Number(parsed.options['timeout-ms'] ?? 30_000)
  try {
    const result = await call(verb, body, resolveTarget(parsed.options, env), { timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30_000 })
    io.stdout(JSON.stringify({ ok: true, result }))
    return 0
  } catch (error) {
    io.stderr(`bot-rooms ${verb} failed: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

const invokedDirectly = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (invokedDirectly) {
  process.exitCode = await main(process.argv.slice(2))
}
