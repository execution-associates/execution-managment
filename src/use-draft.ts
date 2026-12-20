import { useEffect, useRef, useState } from 'react'
import { Effect } from 'effect'
import { http, run } from './client'
import {
  AssistantClientStatus,
  AssistantStatus,
  AssistantTurnId,
  DraftAnswer,
  DraftAnswerResponse,
  Ok,
} from './contracts'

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
    void run(
      Effect.gen(function* () {
        const [cli, status] = yield* Effect.all([
          http
            .get(AssistantClientStatus, 'assistant/client', signal)
            .pipe(Effect.orElseSucceed(() => null)),
          http.get(AssistantStatus, 'assistant', signal).pipe(Effect.orElseSucceed(() => null)),
        ], { concurrency: 'unbounded' })
        if (!signal.aborted)
          setClients([
            ...(cli?.online && cli.client && ['claude', 'codex'].includes(cli.client) ? [cli.client] : []),
            ...(['openrouter', 'cheaperinference'] as const).filter(
              (k) => status?.connections[k]?.configured,
            ),
          ])
      }),
    )
    return () => {
      controller.abort()
      cancel()
    }
  }, [enabled])
  async function ask(
    provider: string,
    kind: 'briefing' | 'report' | 'operations',
    message: string,
  ): Promise<DraftAnswer> {
    if (!clients.includes(provider)) throw Error('Connect AI and choose a provider first.')
    cancel()
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    let id = ''
    const program = Effect.gen(function* () {
      if (provider !== 'claude' && provider !== 'codex') {
        return yield* http.post(
          DraftAnswer,
          'assistant',
          { provider, message, [kind]: true },
          signal,
        )
      }
      const live = { client: provider }
      const asked = yield* http.post(
        AssistantTurnId,
        'assistant/live',
        { ...live, action: 'ask', kind, message },
        signal,
      )
      id = asked.id
      for (let n = 0; n < 60 && !signal.aborted; n++) {
        yield* Effect.sleep(2000)
        if (signal.aborted) break
        const data = yield* http.post(
          DraftAnswerResponse,
          'assistant/live',
          { ...live, action: 'poll', id },
          signal,
        )
        if (data.answer) return data.answer
      }
      return yield* Effect.fail(new Error('No CLI reply after two minutes. Check the runner.'))
    })
    try {
      return await run(program)
    } catch (error) {
      if (signal.aborted) throw Error('Draft cancelled.')
      throw error
    } finally {
      if (id)
        void run(
          http.post(Ok, 'assistant/live', { client: provider, action: 'cancel', id }),
        ).catch(() => {})
      if (active.current === controller) active.current = null
    }
  }
  return { clients, ask, cancel }
}
export const clientNames: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  openrouter: 'OpenRouter',
  cheaperinference: 'Cheaper Inference',
}
