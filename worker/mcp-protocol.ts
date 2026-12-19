import { Effect, Option, Schema } from 'effect'

export const mcpVersions = ['2025-11-25', '2025-06-18', '2025-03-26'] as const
export type McpVersion = (typeof mcpVersions)[number]
export const ProtocolVersion = Schema.Literals(mcpVersions)

export const RpcIdValue = Schema.Union([Schema.String, Schema.Int])
export type RpcIdValue = typeof RpcIdValue.Type
export type RpcId = RpcIdValue | null

export const JsonRpcEnvelope = Schema.Struct({
  jsonrpc: Schema.Literal('2.0'),
  id: Schema.optional(Schema.Unknown),
  method: Schema.optional(Schema.Unknown),
  params: Schema.optional(Schema.Unknown),
})
export type JsonRpcEnvelope = typeof JsonRpcEnvelope.Type

export const JsonRpcParams = Schema.Record(Schema.String, Schema.Unknown)
export type JsonRpcParams = typeof JsonRpcParams.Type

export const ToolInputSchema = Schema.Struct({
  type: Schema.Literal('object'),
  properties: Schema.Record(Schema.String, Schema.Unknown),
  required: Schema.Array(Schema.String),
  additionalProperties: Schema.Literal(false),
})
export type ToolInputSchema = typeof ToolInputSchema.Type

export const McpTool = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  inputSchema: ToolInputSchema,
  scope: Schema.optional(Schema.String),
})
export type McpTool = typeof McpTool.Type

export const ToolArguments = Schema.Record(Schema.String, Schema.Unknown)
export type ToolArguments = typeof ToolArguments.Type

export const ToolCallResult = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      type: Schema.Literal('text'),
      text: Schema.String,
    }),
  ),
  isError: Schema.optional(Schema.Boolean),
})
export type ToolCallResult = typeof ToolCallResult.Type

export class McpProtocolError extends Schema.TaggedError<McpProtocolError>()('McpProtocolError', {
  id: Schema.NullOr(RpcIdValue),
  code: Schema.Number,
  message: Schema.String,
  status: Schema.Number,
}) {}

export const protocolError = (id: RpcId, code: number, message: string, status = 200): McpProtocolError =>
  new McpProtocolError({ id, code, message, status })

export const decodeRpcEnvelope = (input: unknown): Effect.Effect<JsonRpcEnvelope, McpProtocolError> =>
  Schema.decodeUnknownEffect(JsonRpcEnvelope)(input).pipe(
    Effect.mapError(() => protocolError(null, -32600, 'Invalid JSON-RPC message.', 400)),
  )

export function parseRpcId(value: unknown): RpcId {
  const decoded = Schema.decodeUnknownOption(RpcIdValue)(value)
  return Option.isSome(decoded) ? decoded.value : null
}

export function selectProtocolVersion(value: unknown): McpVersion {
  const decoded = Schema.decodeUnknownOption(ProtocolVersion)(value)
  return Option.isSome(decoded) ? decoded.value : mcpVersions[0]
}

export function isMcpVersion(value: unknown): value is McpVersion {
  return mcpVersions.some((version) => version === value)
}

export const decodeRpcParams = (id: RpcId, input: unknown): Effect.Effect<JsonRpcParams, McpProtocolError> =>
  input === undefined
    ? Effect.succeed({})
    : Schema.decodeUnknownEffect(JsonRpcParams)(input).pipe(
        Effect.mapError(() => protocolError(id, -32602, 'Expected object parameters.')),
      )

export const decodeToolArguments = (
  id: RpcId,
  tool: McpTool,
  input: unknown,
  requireRequired: boolean,
): Effect.Effect<ToolArguments, McpProtocolError> =>
  Effect.gen(function* () {
    const args =
      input === undefined
        ? {}
        : yield* Schema.decodeUnknownEffect(ToolArguments)(input).pipe(
            Effect.mapError(() => protocolError(id, -32602, 'Expected tool arguments as an object.')),
          )
    if (Object.keys(args).some((key) => !Object.hasOwn(tool.inputSchema.properties, key)))
      return yield* Effect.fail(protocolError(id, -32602, 'Unexpected tool argument.'))
    if (requireRequired && tool.inputSchema.required.some((key) => !Object.hasOwn(args, key)))
      return yield* Effect.fail(protocolError(id, -32602, 'Missing required tool argument.'))
    return args
  })

export function callResult(result: unknown, isError = false): ToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(result) }],
    ...(isError ? { isError: true } : {}),
  }
}
