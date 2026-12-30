import { useEffect, useRef, useState } from 'react'
import { api } from './ui'
import type { Policy } from './briefing'
import type { Question } from './reports/operations'
import type { Card } from './reports/spec'

type Answer = { query?: Question; report?: Card; policy?: Policy }
export function useDraft(enabled: boolean) {
  const [clients, setClients] = useState<string[]>([])
  const active = useRef<AbortController | null>(null)
  function cancel() {
    active.current?.abort()
  }
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    void Promise.all([
      api<{ client: string; online: boolean }>('assistant/client', undefined, 'GET', signal).catch(
        () => null,
      ),
      api<{ connections: Record<string, { configured: boolean }> }>(
        'assistant',
        undefined,
        'GET',
        signal,
      ).catch(() => null),
    ]).then(([cli, status]) => {
      if (!signal.aborted)
        setClients([
          ...(cli?.online && ['claude', 'codex'].includes(cli.client) ? [cli.client] : []),
          ...['refuseless', 'openrouter', 'cheaperinference'].filter(
            (k) => status?.connections?.[k]?.configured,
          ),
        ])
    })
    return () => {
      controller.abort()
      cancel()
    }
  }, [enabled])
  async function ask(
    provider: string,
    kind: 'briefing' | 'report' | 'operations',
    message: string,
  ): Promise<Answer> {
    if (!clients.includes(provider)) throw Error('Connect AI and choose a provider first.')
    cancel()
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    let id = ''
    try {
      if (provider !== 'claude' && provider !== 'codex')
        return await api<Answer>('assistant', { provider, message, [kind]: true }, 'POST', signal)
      const live = { client: provider }
      id = (await api<{ id: string }>('assistant/live', { ...live, action: 'ask', kind, message })).id
      for (let n = 0; n < 60 && !signal.aborted; n++) {
        await new Promise((resolve) => setTimeout(resolve, 2000))
        if (signal.aborted) break
        const data = await api<{ answer?: Answer }>(
          'assistant/live',
          { ...live, action: 'poll', id },
          'POST',
          signal,
        )
        if (data.answer) return data.answer
      }
      throw Error('No CLI reply after two minutes. Check the runner.')
    } catch (e) {
      if (signal.aborted) throw Error('Draft cancelled.')
      throw e
    } finally {
      if (id) void api('assistant/live', { client: provider, action: 'cancel', id }).catch(() => {})
      if (active.current === controller) active.current = null
    }
  }
  return { clients, ask, cancel }
}
export const clientNames: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  refuseless: 'Refuseless',
  openrouter: 'OpenRouter',
  cheaperinference: 'Cheaper Inference',
}
