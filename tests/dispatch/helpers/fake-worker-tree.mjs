/**
 * #4 fake worker CLI for the process-tree cancel test: a stream-json worker that ignores SIGTERM and spawns a child
 * process in the same process group (a grandchild of the host), then hangs. Cancelling must escalate to the process
 * group's SIGKILL and wait for the whole group; the pid file lets the test check both processes are really gone.
 */
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const pidFile = argv[argv.indexOf('--pid-file') + 1]
const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], { stdio: 'ignore' })
process.on('SIGTERM', () => {})
let started = false
const ready = () => {
  if (started) return
  started = true
  process.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-tree-1', cwd: process.cwd(), model: 'fake-tree', tools: ['Bash'], uuid: 'init-tree' })}\n`)
  if (pidFile !== undefined) writeFileSync(pidFile, JSON.stringify({ parent: process.pid, child: child.pid }))
}
process.stdin.once('data', ready)
process.stdin.once('end', ready)
setInterval(() => {}, 1000)
