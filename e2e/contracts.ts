import { Effect, Schema } from 'effect'
import { Contact, SetupProposal } from '../src/model'
export { Snapshot as SnapshotSchema } from '../src/model'
export { Failure as RuntimeErrorSchema } from '../src/protocol'

// Every failure the journey can produce is tagged and typed. Nothing is thrown
// across an Effect boundary; promise rejections are mapped at the SDK edge.
export class BrowserStepError extends Schema.TaggedError<BrowserStepError>()('BrowserStepError', {
  step: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export class HttpStepError extends Schema.TaggedError<HttpStepError>()('HttpStepError', {
  step: Schema.String,
  status: Schema.Number,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export class ContractError extends Schema.TaggedError<ContractError>()('ContractError', {
  schema: Schema.String,
  message: Schema.String,
}) {}

export class HarnessError extends Schema.TaggedError<HarnessError>()('HarnessError', {
  step: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export class AssertionFailure extends Schema.TaggedError<AssertionFailure>()('AssertionFailure', {
  step: Schema.String,
  message: Schema.String,
}) {}

export class McpToolFailure extends Schema.TaggedError<McpToolFailure>()('McpToolFailure', {
  tool: Schema.String,
  message: Schema.String,
}) {}

export type JourneyError =
  BrowserStepError | HttpStepError | ContractError | HarnessError | AssertionFailure | McpToolFailure

export function messageOf(cause: unknown): string {
  if (cause instanceof Error) return cause.message
  if (typeof cause === 'string') return cause
  try {
    return JSON.stringify(cause) ?? String(cause)
  } catch {
    return String(cause)
  }
}

export const decode = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  label: string,
  input: unknown,
): Effect.Effect<S['Type'], ContractError> =>
  Effect.try({
    try: () => Schema.decodeUnknownSync(schema)(input),
    catch: (cause) => new ContractError({ schema: label, message: messageOf(cause) }),
  })

export const parseJson = (label: string, text: string): Effect.Effect<unknown, ContractError> =>
  Effect.try({
    try: () => JSON.parse(text) as unknown,
    catch: (cause) => new ContractError({ schema: label, message: messageOf(cause) }),
  })

export const check = (
  step: string,
  condition: boolean,
  message: string,
): Effect.Effect<void, AssertionFailure> =>
  condition ? Effect.void : Effect.fail(new AssertionFailure({ step, message }))

export const checkEqual = (
  step: string,
  actual: unknown,
  expected: unknown,
): Effect.Effect<void, AssertionFailure> =>
  check(
    step,
    Object.is(actual, expected) ||
      (typeof actual === 'object' && actual !== null && JSON.stringify(actual) === JSON.stringify(expected)),
    `expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`,
  )

// Only MCP-specific views differ from the full workspace returned over HTTP.
export const WorkspaceContextSchema = Schema.Struct({
  company: Schema.String,
  setupComplete: Schema.Boolean,
  proposalPending: Schema.Boolean,
  totals: Schema.Struct({
    contacts: Schema.Number,
    deals: Schema.Number,
    projects: Schema.Number,
    tasks: Schema.Number,
  }),
  pipelines: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      stages: Schema.Array(Schema.String),
    }),
  ),
})

export const ProposalResultSchema = Schema.Struct({
  status: Schema.Literal('pending_review'),
  proposal: SetupProposal,
})

export const ListContactsSchema = Schema.Struct({
  items: Schema.Array(Contact),
  total: Schema.Number,
})

export const ListTeamSchema = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
  }),
)

export const InitializeResultSchema = Schema.Struct({
  protocolVersion: Schema.String,
  serverInfo: Schema.Struct({
    name: Schema.String,
    version: Schema.String,
  }),
})

export const ToolsListResultSchema = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String,
    }),
  ),
})

export const ToolResultSchema = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      type: Schema.Literal('text'),
      text: Schema.String,
    }),
  ),
  isError: Schema.optional(Schema.Boolean),
})

export const McpEnvelopeSchema = Schema.Struct({
  jsonrpc: Schema.Literal('2.0'),
  id: Schema.Union([Schema.String, Schema.Number, Schema.Null]),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(
    Schema.Struct({
      code: Schema.Number,
      message: Schema.String,
    }),
  ),
})

export type McpEnvelope = Schema.Schema.Type<typeof McpEnvelopeSchema>
export type WorkspaceContext = Schema.Schema.Type<typeof WorkspaceContextSchema>
export type ToolResult = Schema.Schema.Type<typeof ToolResultSchema>
