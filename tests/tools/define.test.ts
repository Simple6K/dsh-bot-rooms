/**
 * The local `defineTool` mirror (dsh `packages/core/tools/src/schema.ts:450-471,559-639`): parameter
 * compilation, argument validation before the body, lossless-schema guard, reserved name.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ToolArgsError, arr, closed, defineTool, enumeration, int, json, obj, outputSchemaOf, parameterSchemaOf, req, str, validateValue, type ParamSpec,
} from '../../host/tools/define.ts'

describe('tools/define', () => {
  it('compiles the implicit open object root exactly like parameterSchemaSpecToJsonSchema', () => {
    const schema = parameterSchemaOf({ delta: req(str('note')), count: int(), kind: enumeration(['a', 'b']), list: arr(obj({ x: req(str()) })) })
    assert.deepEqual(schema, {
      type: 'object',
      properties: {
        delta: { type: 'string', description: 'note' },
        count: { type: 'integer' },
        kind: { type: 'string', enum: ['a', 'b'] },
        list: { type: 'array', items: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } },
      },
      required: ['delta'],
    })
    // Open root (dsh default): undeclared keys are allowed; only `closed()` rejects them.
    assert.equal('additionalProperties' in schema, false)
    assert.equal(outputSchemaOf(closed({ ok: req(str()) })).additionalProperties, false)
  })

  it('validateValue reports path-qualified violations for the subset the tools use', () => {
    assert.deepEqual(validateValue(parameterSchemaOf({ a: req(str()), b: int() }), { a: 'x', b: 1 }), [])
    assert.deepEqual(validateValue(parameterSchemaOf({ a: req(str()), b: int() }), { b: 'no' }), ['missing required property "a"', '"b" must be an integer'])
    assert.deepEqual(validateValue(parameterSchemaOf({ a: enumeration(['x', 'y']) }), { a: 'z' }), ['"a" must be one of ["x","y"]'])
    assert.deepEqual(validateValue(parameterSchemaOf({ a: arr(obj({ b: req(str()) })) }), { a: [{}, 3] }), ['missing required property "a[0].b"', '"a[1]" must be an object'])
    assert.deepEqual(validateValue({ type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false }, { a: 'x', extra: 1 }), ['"extra" is not a declared property (additionalProperties: false)'])
    // The author-only `json` node compiles to an annotation-only schema (dsh schema.ts:439-443).
    const any = outputSchemaOf(json('anything'))
    assert.deepEqual(any, { description: 'anything' })
    assert.deepEqual(validateValue(any, { a: [1, null] }), [])
    assert.deepEqual(validateValue(any, { a: undefined }), ['"arguments" must be a lossless JSON value'])
  })

  it('execute validates the arguments first and throws the INVALID_ARGS error; extra keys pass on the open root', async () => {
    const seen: unknown[] = []
    const tool = defineTool({
      name: 'bot-rooms_probe', description: 'probe',
      parameters: { a: req(str()), b: int() },
      output: closed({ ok: req(str()) }),
      execute: async (args) => { seen.push(args); return { ok: 'yes' } },
    })
    await assert.rejects(tool.execute({ b: 1 }, { callId: 'c', signal: new AbortController().signal, arguments: {} }), (error: unknown) =>
      error instanceof ToolArgsError && error.name === 'ToolArgsError' && error.code === 'INVALID_ARGS' && /missing required property "a"/u.test(error.message))
    await tool.execute({ a: 'x', b: 2, bot_id: 'forged' }, { callId: 'c', signal: new AbortController().signal, arguments: {} })
    assert.deepEqual(seen, [{ a: 'x', b: 2, bot_id: 'forged' }])
    assert.deepEqual(tool.output.render({}, { ok: 'yes' }), [{ type: 'text', text: JSON.stringify({ ok: 'yes' }) }])
  })

  it('refuses the reserved name, a non-lossless schema and a misplaced additionalProperties', () => {
    assert.throws(() => defineTool({ name: 'run_code', description: 'x', parameters: {}, output: closed({}), execute: async () => ({}) }), /reserved/u)
    assert.throws(() => defineTool({ name: 't', description: 'x', parameters: { a: { type: 'string', description: undefined } as unknown as ParamSpec }, output: closed({}), execute: async () => ({}) }), /lossless/u)
    assert.throws(() => outputSchemaOf({ type: 'string', additionalProperties: false }), /additionalProperties/u)
  })
})
