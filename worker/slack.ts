import { HttpError, isObject, readBoundedStream } from './http'
import type { Env } from './platform'

// Slack access deliberately uses operator-provided connection settings. Never accept
// a tool name, channel, authentication identity or HTTP endpoint from an agent.
export async function readSlackChannel(env: Env) {
  const {
    COMPOSIO_API_KEY: key,
    COMPOSIO_SLACK_CONNECTED_ACCOUNT_ID: account,
    COMPOSIO_SLACK_CHANNEL_ID: channel,
    COMPOSIO_SLACK_TOOL_VERSION: version,
  } = env
  if (!key || !account || !channel || !/^C[A-Z0-9]{7,}$/.test(channel) || !version)
    throw new HttpError(503, 'Configure the Slack connection, channel ID and toolkit version on the host.')
  try {
    const response = await fetch(
      'https://backend.composio.dev/api/v3.1/tools/execute/SLACK_FETCH_CONVERSATION_HISTORY',
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connected_account_id: account,
          version,
          user_id: env.COMPOSIO_SLACK_USER_ID,
          arguments: { channel, limit: 10 },
        }),
      },
    )
    if (!response.ok) {
      await response.body?.cancel()
      throw Error()
    }
    const payload = JSON.parse(new TextDecoder().decode(await readBoundedStream(response.body, 256000)))
    const data = payload?.data?.response_dict ?? payload?.data
    if (payload.successful !== true || payload.error || data?.ok === false || !Array.isArray(data?.messages))
      throw Error()
    const messages = data.messages
      .slice(0, 10)
      .flatMap((item: unknown) =>
        isObject(item) && typeof item.text === 'string'
          ? [{ text: item.text.slice(0, 1500), ts: typeof item.ts === 'string' ? item.ts.slice(0, 40) : '' }]
          : [],
      )
    return { channel, untrustedContent: true, messages }
  } catch {
    throw new HttpError(502, 'Unable to read Slack. Verify the account, toolkit version and channel access.')
  }
}
