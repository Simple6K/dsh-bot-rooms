import assert from 'node:assert/strict'
import test from 'node:test'
import { codexOptions } from '../../shared/domain/codex.ts'

test('codexOptions: --model and --effort in = and space forms; anything else is refused (DECISIONS AO-3)', () => {
  assert.deepEqual(codexOptions([]), { model: undefined, effort: undefined })
  assert.deepEqual(codexOptions(['--model=local', '--effort=persistent']), { model: 'local', effort: 'persistent' })
  assert.deepEqual(codexOptions(['-m', 'gpt-x', '--reasoning-effort', 'high']), { model: 'gpt-x', effort: 'high' })
  for (const args of [['--yolo'], ['--effort='], ['--effort', 'bad value'], ['--model=local', 'extra'], ['--config=x']]) {
    assert.throws(() => codexOptions(args), /--model=<model> and --effort=<level>/)
  }
})
