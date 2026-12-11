/**
 * Structural mirror of dsh's `defineTool` for the subset of the value-schema DSL our tools use
 * (dsh `packages/core/tools/src/schema.ts:559-639`). `@deepseek-ai/dsh-tools` is not a dependency of
 * this package (same reason as the storage mirror, S1-2 / I-13), so a definition is built the way
 * `defineTool` builds it: `parameters` is the compiled raw JSON schema of the implicit open object
 * root (`parameterSchemaSpecToJsonSchema`, schema.ts:450-459) and `execute` validates the model's
 * arguments before the body runs, throwing an `INVALID_ARGS` error (schema.ts:604-608). The
 * registry asserts the shape at `register()` (`entries.ts:40-58`); the pipeline validates the
 * returned value against `output.schema` (`pipeline.ts:671-674`) and turns a throw into the
 * model-facing `Error: <message>` result (`pipeline.ts:840-847`).
 */

export type ScalarType = 'string' | 'number' | 'integer' | 'boolean'
export type ParamType = ScalarType | 'array' | 'object' | 'json'

/** One author-facing property of the implicit parameter object (dsh `ParameterPropertySpec`). */
export interface ParamSpec {
  readonly type: ParamType
  readonly description?: string
  readonly enum?: readonly (string | number)[]
  readonly items?: ParamSpec
  readonly properties?: Readonly<Record<string, ParamSpec>>
  /** `object` only: `false` rejects undeclared keys (dsh requires it to be explicit on an object node). */
  readonly additionalProperties?: boolean
  /** Present only on a property: the key is required (`ParameterPropertySpec.required`). */
  readonly required?: true
}

/** Raw JSON schema node of the enforced subset (dsh `json-schema.ts:31-56`); no `type` = any lossless JSON. */
export interface JsonSchemaNode {
  readonly type?: ScalarType | 'array' | 'object' | 'null'
  readonly description?: string
  readonly enum?: readonly (string | number | boolean | null)[]
  readonly items?: JsonSchemaNode
  readonly properties?: Readonly<Record<string, JsonSchemaNode>>
  readonly required?: readonly string[]
  readonly additionalProperties?: boolean
}

export interface ContentBlock {
  readonly type: 'text'
  readonly text: string
}

/** The slice of dsh `ToolRunContext` (`contracts.ts:350-367`) a body may read. */
export interface ToolRunContext {
  readonly callId: string
  readonly signal: AbortSignal
  readonly arguments: unknown
}

/** `ToolDefinition` as `ctx.tools.register` checks it (`contracts.ts:57-173`, `entries.ts:40-58`). */
export interface ToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: JsonSchemaNode
  readonly output: {
    readonly schema: JsonSchemaNode
    render(args: unknown, value: unknown): ContentBlock[]
  }
  readonly environment?: 'bound' | 'explicit' | 'independent'
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>
}

/* ---------------------------------------------------------------------------------------------
 * Schema constructors (plain JSON so the compiled schema is exactly what the model sees)
 * ------------------------------------------------------------------------------------------- */

export interface StringParam extends ParamSpec { readonly type: 'string'; readonly enum?: readonly string[] }
export interface EnumParam<T extends readonly string[]> extends ParamSpec { readonly type: 'string'; readonly enum: T }
export interface NumberParam extends ParamSpec { readonly type: 'number' | 'integer' }
export interface BooleanParam extends ParamSpec { readonly type: 'boolean' }
export interface ArrayParam<I extends ParamSpec> extends ParamSpec { readonly type: 'array'; readonly items: I }
export interface ObjectParam<P extends Readonly<Record<string, ParamSpec>>> extends ParamSpec {
  readonly type: 'object'
  readonly properties: P
}
export interface JsonParam extends ParamSpec { readonly type: 'json' }

export const str = (description?: string): StringParam => ({ type: 'string', ...(description === undefined ? {} : { description }) })
export const int = (description?: string): NumberParam => ({ type: 'integer', ...(description === undefined ? {} : { description }) })
export const bool = (description?: string): BooleanParam => ({ type: 'boolean', ...(description === undefined ? {} : { description }) })
/** Any lossless JSON value (dsh annotation-only `json` node); used for null-able or free-form fields. */
export const json = (description?: string): JsonParam => ({ type: 'json', ...(description === undefined ? {} : { description }) })
export const enumeration = <const T extends readonly string[]>(values: T, description?: string): EnumParam<T> =>
  ({ type: 'string', enum: values, ...(description === undefined ? {} : { description }) })
export const arr = <I extends ParamSpec>(items: I, description?: string): ArrayParam<I> => ({ type: 'array', items, ...(description === undefined ? {} : { description }) })
export const obj = <P extends Readonly<Record<string, ParamSpec>>>(properties: P, description?: string): ObjectParam<P> =>
  ({ type: 'object', properties, ...(description === undefined ? {} : { description }) })
/** An object whose undeclared keys are rejected; outputs are declared this way. */
export const closed = <P extends Readonly<Record<string, ParamSpec>>>(properties: P, description?: string): ObjectParam<P> =>
  ({ type: 'object', properties, additionalProperties: false, ...(description === undefined ? {} : { description }) })
/** Marks a property required (`{ ...spec, required: true }`). */
export const req = <P extends ParamSpec>(spec: P): P & { readonly required: true } => ({ ...spec, required: true })

type InferProp<P extends ParamSpec> = P extends { readonly type: 'string'; readonly enum: readonly (infer E)[] }
  ? E
  : P extends { readonly type: 'string' } ? string
    : P extends { readonly type: 'number' | 'integer' } ? number
      : P extends { readonly type: 'boolean' } ? boolean
        : P extends { readonly type: 'array'; readonly items: infer I extends ParamSpec } ? InferProp<I>[]
          : P extends { readonly type: 'object'; readonly properties: infer Q extends Readonly<Record<string, ParamSpec>> } ? InferArgs<Q>
            : P extends { readonly type: 'json' } ? unknown
              : never

/** The argument object of one property map: required keys without `?`, the rest optional. */
export type InferArgs<S extends Readonly<Record<string, ParamSpec>>> =
  & { [K in keyof S as S[K] extends { readonly required: true } ? K : never]: InferProp<S[K]> }
  & { [K in keyof S as S[K] extends { readonly required: true } ? never : K]?: InferProp<S[K]> }

/* ---------------------------------------------------------------------------------------------
 * Compilation and validation (the subset of dsh schema.ts / json-schema.ts we exercise)
 * ------------------------------------------------------------------------------------------- */

const ANNOTATION_KEYS: readonly string[] = ['description', 'title', 'default', 'examples']

function compileNode(spec: ParamSpec, path: string): JsonSchemaNode {
  // dsh turns the author-only `json` node into an annotation-only schema (schema.ts:439-443): no `type`.
  const node: Record<string, unknown> = spec.type === 'json' ? {} : { type: spec.type }
  for (const key of Object.keys(spec)) {
    if (key === 'type' || key === 'items' || key === 'properties' || key === 'required' || key === 'additionalProperties') continue
    if (key === 'enum') {
      node.enum = [...(spec.enum ?? [])]
      continue
    }
    if (!ANNOTATION_KEYS.includes(key)) throw new TypeError(`${path}.${key} is not supported by the value schema DSL`)
    node[key] = (spec as unknown as Record<string, unknown>)[key]
  }
  if (spec.additionalProperties !== undefined) {
    if (spec.type !== 'object') throw new TypeError(`${path}.additionalProperties is not supported on type "${spec.type}"`)
    node.additionalProperties = spec.additionalProperties
  }
  if (spec.type === 'object' && spec.properties !== undefined) {
    const properties: Record<string, JsonSchemaNode> = {}
    const required: string[] = []
    for (const [key, property] of Object.entries(spec.properties)) {
      properties[key] = compileNode(property, `${path}.properties.${key}`)
      if (property.required === true) required.push(key)
    }
    node.properties = properties
    if (required.length > 0) node.required = required
  } else if (spec.type === 'array' && spec.items !== undefined) {
    node.items = compileNode(spec.items, `${path}.items`)
  }
  return node as JsonSchemaNode
}

/** dsh `parameterSchemaSpecToJsonSchema` (schema.ts:450-459): implicit open object root. */
export function parameterSchemaOf(spec: Readonly<Record<string, ParamSpec>>): JsonSchemaNode {
  const properties: Record<string, JsonSchemaNode> = {}
  const required: string[] = []
  for (const [key, property] of Object.entries(spec)) {
    properties[key] = compileNode(property, `parameters.${key}`)
    if (property.required === true) required.push(key)
  }
  return { type: 'object', properties, ...(required.length === 0 ? {} : { required }) }
}

/** dsh `valueSchemaSpecToJsonSchema` (schema.ts:439-443) for an explicit object output. */
export function outputSchemaOf(spec: ParamSpec): JsonSchemaNode {
  return compileNode(spec, 'schema')
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)
}

function scalarOk(type: ScalarType, value: unknown): boolean {
  switch (type) {
    case 'string': return typeof value === 'string'
    case 'number': return isFiniteNumber(value)
    case 'integer': return isFiniteNumber(value) && Number.isInteger(value)
    case 'boolean': return typeof value === 'boolean'
  }
}

function isJsonValue(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (isFiniteNumber(value)) return true
  if (Array.isArray(value)) return value.every(isJsonValue)
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value as object)
    if (prototype !== Object.prototype && prototype !== null) return false
    return Object.values(value as Record<string, unknown>).every(isJsonValue)
  }
  return false
}

/** Path-qualified violations of `value` against `schema`; empty means valid (dsh `validateJsonSchemaValue`). */
export function validateValue(schema: JsonSchemaNode, value: unknown, path = ''): string[] {
  const label = (at: string): string => (at === '' ? 'arguments' : at)
  const join = (key: string): string => (path === '' ? key : `${path}.${key}`)
  switch (schema.type) {
    case undefined:
      return isJsonValue(value) ? [] : [`"${label(path)}" must be a lossless JSON value`]
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return [`"${label(path)}" must be an object`]
      const record = value as Record<string, unknown>
      const violations: string[] = []
      for (const key of schema.required ?? []) {
        if (record[key] === undefined) violations.push(`missing required property "${join(key)}"`)
      }
      for (const [key, property] of Object.entries(schema.properties ?? {})) {
        if (record[key] === undefined) continue
        violations.push(...validateValue(property, record[key], join(key)))
      }
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(record)) {
          if (Object.hasOwn(schema.properties ?? {}, key)) continue
          violations.push(`"${join(key)}" is not a declared property (additionalProperties: false)`)
        }
      }
      return violations
    }
    case 'array': {
      if (!Array.isArray(value)) return [`"${label(path)}" must be an array`]
      return value.flatMap((entry, index) => (schema.items === undefined ? [] : validateValue(schema.items, entry, `${path}[${String(index)}]`)))
    }
    case 'null':
      return value === null ? [] : [`"${label(path)}" must be null`]
    default: {
      const type = schema.type as ScalarType
      if (!scalarOk(type, value)) return [`"${label(path)}" must be ${type === 'integer' ? 'an integer' : `a ${type}`}`]
      if (schema.enum !== undefined && !schema.enum.includes(value as string | number)) {
        return [`"${label(path)}" must be one of ${JSON.stringify(schema.enum)}`]
      }
      return []
    }
  }
}

/** Invalid model-generated arguments (dsh `ToolArgsError`, schema.ts:462-471). */
export class ToolArgsError extends Error {
  readonly code = 'INVALID_ARGS'
  readonly violations: readonly string[]
  constructor(toolName: string, violations: readonly string[]) {
    super(`invalid arguments for ${toolName}: ${violations.join('; ')}`)
    this.name = 'ToolArgsError'
    this.violations = violations
  }
}

export interface DefineToolOptions<S extends Readonly<Record<string, ParamSpec>>, O extends ParamSpec> {
  readonly name: string
  readonly description: string
  readonly parameters: S
  /** Canonical output; the pipeline validates every returned value against it. */
  readonly output: O
  readonly environment?: 'bound' | 'explicit' | 'independent'
  /** Renders the canonical value for the model; default is pretty JSON. */
  readonly render?: ((args: InferArgs<S>, value: unknown) => ContentBlock[]) | undefined
  execute(args: InferArgs<S>, exec: ToolRunContext): Promise<unknown>
}

export function defineTool<const S extends Readonly<Record<string, ParamSpec>>, O extends ParamSpec>(options: DefineToolOptions<S, O>): ToolDefinition {
  if (options.name === 'run_code') throw new Error('tool name "run_code" is reserved (dsh contracts.ts:15)')
  const parameters = parameterSchemaOf(options.parameters)
  const outputSchema = outputSchemaOf(options.output)
  // `projectToolSchema` snapshots `parameters` and the pipeline snapshots the output schema: an
  // `undefined` annotation (e.g. `description: undefined`) would make the definition non-lossless.
  if (!isJsonValue(parameters) || !isJsonValue(outputSchema)) throw new TypeError(`defineTool(${options.name}): schema must be lossless JSON`)
  const render = options.render ?? ((_args, value) => [{ type: 'text', text: JSON.stringify(value) }])
  return {
    name: options.name,
    description: options.description,
    parameters,
    ...(options.environment === undefined ? {} : { environment: options.environment }),
    output: { schema: outputSchema, render: (args, value) => render(args as InferArgs<S>, value) },
    async execute(args, exec) {
      const bad = validateValue(parameters, args)
      if (bad.length > 0) throw new ToolArgsError(options.name, bad)
      return await options.execute(args as InferArgs<S>, exec)
    },
  }
}
