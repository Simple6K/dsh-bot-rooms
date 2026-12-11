/**
 * Test doubles for `host/tools`: a recording fake Facade (every module is a Proxy that logs the
 * call and answers from a script), a capturing agent scope standing in for dsh `ctx.tools`, and
 * the `ToolRunContext` slice a tool body reads.
 */
import assert from 'node:assert/strict'
import type { Facade } from '../../host/facade.ts'
import type { JsonSchemaNode, ToolDefinition, ToolRunContext } from '../../host/tools/define.ts'

export interface Call {
  readonly module: string
  readonly method: string
  readonly args: readonly unknown[]
}

export type Script = (call: Call) => unknown

const MODULES = ['bots', 'rooms', 'posts', 'turns', 'handoff', 'items', 'dispatch', 'approval'] as const

export function createFakeFacade(script: Script = () => undefined): { readonly facade: Facade; readonly calls: Call[] } {
  const calls: Call[] = []
  const facade = Object.fromEntries(MODULES.map((name) => [
    name,
    new Proxy({}, {
      get: (_target, method: string) =>
        (...args: unknown[]) => {
          const call: Call = { module: name, method, args }
          calls.push(call)
          return script(call)
        },
    }),
  ])) as unknown as Facade
  return { facade, calls }
}

export interface CapturedScope {
  /** The agent scope handed to `ToolRegistrar.register` (`scope.tools.register`). */
  readonly scope: object
  readonly definitions: Map<string, ToolDefinition>
  /** Names disposed, in order (a rolled-back registration disposes what landed). */
  readonly disposed: string[]
  /** Names whose registration throws (stands in for dsh `ToolCompositionError`). */
  failOn?: string | undefined
}

export function captureScope(options: { readonly failOn?: string | undefined } = {}): CapturedScope {
  const captured: CapturedScope = { scope: {}, definitions: new Map(), disposed: [], ...(options.failOn === undefined ? {} : { failOn: options.failOn }) }
  ;(captured.scope as { tools: unknown }).tools = {
    register(tool: ToolDefinition): () => void {
      if (captured.failOn === tool.name) throw new Error(`tool "${tool.name}" is already registered in this scope`)
      captured.definitions.set(tool.name, tool)
      return () => { captured.disposed.push(tool.name) }
    },
  }
  return captured
}

export function execOf(args: unknown, callId = 'call_1', signal: AbortSignal = new AbortController().signal): ToolRunContext {
  return { callId, signal, arguments: args }
}

export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Error & { readonly code?: string } }

/** Runs one registered tool the way the dsh pipeline does: argument validation, then the body; a throw is the failure. */
export async function invoke<T = unknown>(definitions: Map<string, ToolDefinition>, name: string, args: unknown, exec?: ToolRunContext): Promise<Outcome<T>> {
  const tool = definitions.get(name)
  if (tool === undefined) throw new Error(`tool ${name} is not registered`)
  try {
    return { ok: true, value: await tool.execute(args, exec ?? execOf(args)) as T }
  } catch (error) {
    return { ok: false, error: error as Error & { readonly code?: string } }
  }
}

const KEYWORDS = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples'])
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])

/** The subset dsh `assertSupportedJsonSchema` enforces (`packages/core/tools/src/json-schema.ts:385`), for our nodes. */
export function assertSupportedSchema(node: JsonSchemaNode, path = 'schema'): void {
  for (const key of Object.keys(node)) assert.ok(KEYWORDS.has(key), `${path}.${key} is not a supported keyword`)
  // No `type` is the annotation-only "any JSON" node; constraint keywords then require a type.
  if (node.type === undefined) {
    for (const key of ['properties', 'required', 'additionalProperties', 'items', 'enum', 'const']) assert.equal(key in node, false, `${path}.${key} requires type or oneOf`)
    return
  }
  assert.ok(TYPES.has(node.type), `${path}.type ${String(node.type)}`)
  if (node.type === 'object') {
    for (const name of node.required ?? []) assert.ok(Object.hasOwn(node.properties ?? {}, name), `${path}.required names "${name}" which is not in properties`)
    for (const [name, property] of Object.entries(node.properties ?? {})) assertSupportedSchema(property, `${path}.properties.${name}`)
  }
  if (node.type === 'array' && node.items !== undefined) assertSupportedSchema(node.items, `${path}.items`)
  if (node.enum !== undefined) assert.ok(['string', 'number', 'integer', 'boolean', 'null'].includes(node.type ?? ''), `${path}.enum needs a scalar type`)
}

/** `assertToolDefinition` (`entries.ts:40-58`) as our definitions must satisfy it. */
export function assertRegisterable(tool: ToolDefinition): void {
  assert.notEqual(tool.name, 'run_code')
  assert.ok(tool.description.trim().length > 0, `${tool.name} needs a description`)
  assert.equal(tool.parameters.type, 'object', `${tool.name} parameters must be an object root`)
  assert.equal(typeof tool.output.render, 'function')
  assertSupportedSchema(tool.parameters, `${tool.name}.parameters`)
  assertSupportedSchema(tool.output.schema, `${tool.name}.output.schema`)
  assert.doesNotThrow(() => JSON.stringify(tool.parameters))
}
