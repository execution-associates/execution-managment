import { operationsPrompt, parseQuery } from '../src/reports/operations'
import { policyPrompt, parsePolicy } from '../src/briefing'
import { reportPrompt, validateCard } from '../src/reports/spec'
export function draftFormat(kind: unknown) {
  if (kind === 'operations') return operationsPrompt
  return kind === 'report' ? reportPrompt : kind === 'briefing' ? policyPrompt : undefined
}
export function parseDraft(kind: unknown, answer: string) {
  if (kind === 'operations') return { query: parseQuery(answer) }
  if (kind === 'briefing') return { policy: parsePolicy(answer) }
  if (kind === 'report')
    return { report: validateCard(JSON.parse(answer.trim().replace(/^\x60{3}(?:json)?|\x60{3}$/gi, ''))) }
  throw Error('Unknown draft type.')
}
