export type DesktopClient = 'auto' | 'codex' | 'claude' | 'other'
export const clientNames = {
  auto: 'Detect my assistant',
  codex: 'Codex',
  claude: 'Claude Code',
  other: 'Another MCP app',
}

function handoff(origin: string) {
  return (
    'Use only ' +
    origin +
    ' for this request. Preserve my supplied endpoint. If a different CRM was mentioned and I have not confirmed which one, ask once before requesting any secret. Respect an already confirmed domain. Never reuse keys, server names or grants from another workspace. Reject redirects. ' +
    'Do every technical step yourself on my own computer. Never ask me to open a terminal, run a command or report versions, including on failure. Never put secrets in chat, URLs, arguments, logs, plaintext settings or a repository. ' +
    'Use the secure input feature of the desktop agent. If unavailable, stop before collecting a secret and give the exact in-app option or admin step. Do not install software or change unrelated connections.'
  )
}

export function personalPrompt(endpoint: string, client: DesktopClient) {
  const origin = new URL(endpoint).origin
  const choice =
    client === 'auto' ? 'Detect my active client automatically.' : 'Use ' + clientNames[client] + '.'
  return (
    'Connect my external assistant to my personal CRM tools at ' +
    endpoint +
    '. ' +
    choice +
    ' This is personal MCP access, not AI studio chat pairing. ' +
    handoff(origin) +
    ' Once the target is established immediately open a private credential field for my existing Personal MCP key (request_secret when available). Do not ask whether I have the key, rotate it, or use a shared token. Detect the local client yourself. ' +
    'For T3 agents use request_secret and t3_mcp_server_update with the secretRef as a Bearer authorization header scoped to a new workspace-specific server. ' +
    (client === 'other'
      ? 'For other MCP apps use their protected remote MCP bearer field. '
      : 'For standalone Codex or Claude Code on my own computer use a protected file from the secure prompt (request_secret delivery=file in T3). Verify ' +
        origin +
        '/crm-mcp.mjs against the trusted Execution Managment release. Run the verified helper yourself with Node 24.15+, arguments connect ' +
        client +
        ' ' +
        endpoint +
        ' and the protected input file path. It registers a user-level server and uses OS-protected storage. If both clients are installed use the client I named. ') +
    'Verify the registered connection with tools/list only. Never call business tools during setup. Report the domain, client and available tool names, distinguishing a verified key from a connected client. If access is missing, name the needed grant in Team → MCP access. For missing or unsupported software offer Profile → Personal MCP → Check key and a compatible desktop app. For login problems offer the app’s sign-in screen and retry the same endpoint.'
  )
}
export function browserPrompt(endpoint: string) {
  return (
    'Connect my external assistant to my personal CRM tools at ' +
    endpoint +
    ' using browser sign-in. ' +
    'Add it yourself as a remote MCP server over Streamable HTTP with OAuth, named for this workspace, and start its sign-in so my browser opens. Never ask me to open a terminal or run a command. ' +
    'I will sign in and choose the permissions in the browser. Never ask for my CRM password, a personal key or a sign-in link in chat. ' +
    'Do not change unrelated connections. When I return, verify with tools/list only and report the domain and tool names. ' +
    'If this app does not support OAuth for remote MCP servers, say so and point me to Profile → Personal MCP to use a personal key instead.'
  )
}
export function chatPrompt(origin: string, client: 'codex' | 'claude') {
  return (
    'Pair ' +
    clientNames[client] +
    ' to answer inside AI studio at ' +
    origin +
    '. This uses a one-time pairing code, never my Personal MCP key. ' +
    handoff(origin) +
    ' Detect the native client and sign-in automatically. Review ' +
    origin +
    '/crm-chat.mjs first. Ask me to click Get pairing code in AI studio, then immediately open a secure field for that one-time code (request_secret delivery=file when available). Start the connector privately in the background yourself using Node 24.15+ with arguments ' +
    client +
    ' ' +
    origin +
    ' and the protected input file path. Confirm that AI studio reports connected. If expired ask for Replace code and retry securely. If sign-in is needed open the app’s sign-in flow. If unavailable, offer AI studio → Connect AI → Use an API key if permitted or ask the administrator for Pair a personal CLI.'
  )
}

export async function checkPersonalKey(key: string, version: string, signal: AbortSignal) {
  const endpoint = new URL('/mcp', location.origin)
  if (endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))
    throw Error('Open this workspace over HTTPS to check a key.')
  if (!/^exa_mcp_[\w-]{43}$/.test(key) || !version)
    throw Error(
      'Use the entire personal key from this profile. Pairing codes and service keys cannot be used here.',
    )
  const response = await fetch(endpoint, {
    method: 'POST',
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    mode: 'same-origin',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + key,
      'X-CRM-Profile-Version': version,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }).catch(() => {
    throw Error('Could not reach this workspace. Check the address and your connection, then retry.')
  })
  if (response.status === 401)
    throw Error(
      'This key does not match your current profile. Reopen Personal MCP on this domain, check your grants and use your active key.',
    )
  if (response.status === 403)
    throw Error(
      'Access denied. Ask your admin to check Team → MCP access and this workspace’s allowed origin.',
    )
  if (!response.ok)
    throw Error('MCP unavailable. Ask your administrator to check this workspace’s /mcp endpoint.')
  const body = (await response.json().catch(() => null)) as {
    id?: number
    jsonrpc?: string
    result?: { tools?: unknown }
  } | null
  const tools = body?.result?.tools
  if (
    body?.id !== 1 ||
    body.jsonrpc !== '2.0' ||
    !Array.isArray(tools) ||
    tools.some((t) => !t || typeof t.name !== 'string')
  )
    throw Error('This endpoint did not return a valid MCP tool list. Check the workspace address.')
  if (!tools.length)
    throw Error(
      'No tools available. Ask your administrator to grant the required module and tools in Team → MCP access.',
    )
  return tools.map((t) => t.name) as string[]
}
