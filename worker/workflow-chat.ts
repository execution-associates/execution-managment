import type { ChatWorkflowProvider } from '../src/model'
import { readBoundedStream } from './http'
import { ProviderError } from './providers'

export interface WorkflowChatEnv {
  AUTOMATION_SLACK_WEBHOOK_URL?: string
  AUTOMATION_MATTERMOST_WEBHOOK_URL?: string
  AUTOMATION_MATTERMOST_ORIGIN?: string
}

export function workflowWebhook(env: WorkflowChatEnv, provider: ChatWorkflowProvider): URL | null {
  const raw = provider === 'slack' ? env.AUTOMATION_SLACK_WEBHOOK_URL : env.AUTOMATION_MATTERMOST_WEBHOOK_URL
  const url = URL.parse(raw?.trim() ?? '')
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null
  if (provider === 'slack') {
    const slackOrigin =
      url.origin === 'https://hooks.slack.com' || url.origin === 'https://hooks.slack-gov.com'
    return slackOrigin && /^\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(url.pathname)
      ? url
      : null
  }
  const pinnedOrigin = env.AUTOMATION_MATTERMOST_ORIGIN?.trim().replace(/\/$/, '')
  const dnsName = /^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(url.hostname)
  return pinnedOrigin === url.origin && dnsName && /^(?:\/[\w-]+)*\/hooks\/[\w-]+$/.test(url.pathname)
    ? url
    : null
}

export function workflowChatStatus(env: WorkflowChatEnv): Record<ChatWorkflowProvider, boolean> {
  return {
    slack: Boolean(workflowWebhook(env, 'slack')),
    mattermost: Boolean(workflowWebhook(env, 'mattermost')),
  }
}

export class WorkflowWebhookRateLimit extends ProviderError {
  constructor(readonly retryAfterMs: number) {
    super('The chat provider rate limit was reached.', 429, 'retry')
  }
}

function retryAfterMs(response: Response): number {
  const header = response.headers.get('Retry-After')
  if (!header) return 0
  const delay = /^\d+$/.test(header) ? Number(header) * 1_000 : Date.parse(header) - Date.now()
  return Number.isNaN(delay) ? 0 : Math.min(86_400_000, Math.max(0, delay))
}

export async function sendWorkflowWebhook(url: URL, provider: ChatWorkflowProvider, text: string) {
  const payload =
    provider === 'slack'
      ? {
          text: text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
          mrkdwn: false,
          unfurl_links: false,
          unfurl_media: false,
        }
      : { text }
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    throw new ProviderError('The chat connection ended before delivery could be confirmed.', 502, 'uncertain')
  }
  if (response.status !== 200) {
    void response.body?.cancel().catch(() => {})
    if (response.status === 429) throw new WorkflowWebhookRateLimit(retryAfterMs(response))
    if (response.status === 408 || response.status >= 500)
      throw new ProviderError('The chat provider could not confirm delivery.', 502, 'uncertain')
    throw new ProviderError('The chat provider rejected the webhook (HTTP ' + response.status + ').')
  }
  let confirmation: string
  try {
    confirmation = new TextDecoder().decode(await readBoundedStream(response.body, 64)).trim()
  } catch {
    throw new ProviderError('The chat acknowledgement could not be read.', 502, 'uncertain')
  }
  if (confirmation !== 'ok')
    throw new ProviderError('The chat provider returned an unexpected acknowledgement.', 502, 'uncertain')
  return { providerId: null }
}
