import { useEffect, useRef, useState } from 'react'
import { Effect } from 'effect'
import { Sparkles, Undo2 } from 'lucide-react'
import { http, run } from './client'
import {
  AssistantClientStatus,
  AssistantStatus,
  AssistantTurnId,
  Ok,
  PageAnswer as PageAnswerSchema,
  PageAnswerResponse,
} from './contracts'
import { Field } from './ui'
import { gateways, type ChatTurn, type Gateway } from './assistant'
import { hostedDemo, type Connection } from './AIConnections'
import { pageCopy, targets } from './site-edit'
import type { WebsiteDraft } from './website-template'

const labels = { ...gateways, codex: 'Codex CLI', claude: 'Claude Code' }
type Props = {
  draft: WebsiteDraft
  page: string
  member: string
  demo: boolean
  connecting: boolean
  connect: () => void
  change: (draft: WebsiteDraft) => void
  lock: (busy: boolean) => void
}
export default function SiteAssistant({
  draft,
  page,
  member,
  demo,
  connecting,
  connect,
  change,
  lock,
}: Props) {
  const [target, focus] = useState<string>(targets[0])
  const [options, available] = useState<Connection[]>([])
  const [provider, choose] = useState<Connection>()
  const [message, write] = useState('')
  const [history, update] = useState<ChatTurn[]>([])
  const [undo, remember] = useState<WebsiteDraft>()
  const [status, report] = useState('')
  const [pending, busy] = useState(false)
  const [error, fail] = useState('')
  const active = useRef(false)
  const cancel = useRef<() => void>(undefined)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      cancel.current?.()
    }
  }, [])
  useEffect(() => {
    if (demo || connecting || hostedDemo) return
    let current = true
    void run(
      Effect.gen(function* () {
        const [result, cli] = yield* Effect.all([
          http.get(AssistantStatus, 'assistant'),
          http.get(AssistantClientStatus, 'assistant/client'),
        ], { concurrency: 'unbounded' })
        if (!current) return
        const choices: Connection[] = (Object.keys(gateways) as Gateway[]).filter(
          (p) => result.connections[p]?.configured,
        )
        if (cli.online && (cli.client === 'claude' || cli.client === 'codex'))
          choices.unshift(cli.client)
        available(choices)
        const selected = choices.find((p) => p === sessionStorage.getItem('crm.chat.' + member)) ?? choices[0]
        choose(selected)
        update([])
      }),
    ).catch((e) => {
      if (current) fail(e instanceof Error ? e.message : 'AI connections could not be loaded.')
    })
    return () => {
      current = false
    }
  }, [demo, connecting, member])
  async function ask() {
    if (!provider || pending || !message.trim()) return
    const question = message.trim()
    const context = { message: question, history, siteEdit: { slug: page, target, copy: pageCopy(draft) } }
    let stopped = false
    let turn = ''
    const controller = new AbortController()
    const stop = () => {
      stopped = true
      controller.abort()
      if (turn)
        void run(
          http.post(Ok, 'assistant/live', { client: provider, action: 'cancel', id: turn }),
        ).catch(() => {})
    }
    cancel.current = stop
    fail('')
    report('Waiting for ' + labels[provider] + '…')
    busy(true)
    lock(true)
    try {
      const result = await run(
        Effect.gen(function* () {
          if (provider === 'codex' || provider === 'claude') {
            const asked = yield* http.post(AssistantTurnId, 'assistant/live', {
              action: 'ask',
              client: provider,
              ...context,
            })
            turn = asked.id
            if (stopped) return undefined
            for (let i = 0; i < 60 && !stopped; i++) {
              yield* Effect.sleep(2000)
              if (stopped) return undefined
              const polled = yield* http.post(
                PageAnswerResponse,
                'assistant/live',
                { action: 'poll', id: turn, client: provider },
                controller.signal,
              )
              if (polled.answer) return polled.answer
            }
            if (!stopped)
              return yield* Effect.fail(
                new Error('No reply in two minutes. Check that the CLI runner is still open.'),
              )
            return undefined
          }
          return yield* http.post(
            PageAnswerSchema,
            'assistant',
            { provider, ...context },
            controller.signal,
          )
        }),
      )
      if (stopped || !active.current || !result) return
      update(
        [
          ...history,
          { role: 'user', content: question } as const,
          { role: 'assistant', content: result.reply } as const,
        ].slice(-8),
      )
      write('')
      if (result.changes) {
        remember(draft)
        change({ ...draft, ...result.changes })
        report(
          'Preview updated · ' + Object.keys(result.changes).join(', ') + '. Review it before publishing.',
        )
      } else report('')
    } catch (e) {
      if (!stopped) {
        fail((e as Error).message)
        report('')
      }
    } finally {
      stop()
      cancel.current = undefined
      if (active.current) {
        busy(false)
        lock(false)
      }
    }
  }
  return (
    <section className="website-builder-section site-agent">
      <h3>
        <Sparkles size={16} /> Edit {page ? '/landing/' + page : 'the homepage'} with AI
      </h3>
      {demo || hostedDemo ? (
        <p>Connect a CLI or API key on your own installation to edit a page here.</p>
      ) : (
        <>
          <p>
            Only this page’s text, style, selected area and recent chat go to the model. Lead routing and
            booking settings stay private.
          </p>
          <div className="actions">
            {provider && (
              <select
                aria-label="Website AI connection"
                value={provider}
                disabled={pending}
                onChange={(e) => {
                  choose(e.target.value as Connection)
                  update([])
                  report('')
                }}
              >
                {options.map((key) => (
                  <option value={key} key={key}>
                    {labels[key]}
                  </option>
                ))}
              </select>
            )}
            <button className="btn small" disabled={pending} onClick={connect}>
              {provider ? 'Manage AI' : 'Connect AI'}
            </button>
          </div>
          {provider && (
            <>
              <Field label="What does “this” refer to?">
                <select value={target} disabled={pending} onChange={(e) => focus(e.target.value)}>
                  {targets.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </Field>
              {history.length > 0 && (
                <div className="site-conversation">
                  {history.slice(-2).map((t) => (
                    <p key={t.role}>
                      <strong>{t.role === 'user' ? 'You' : labels[provider]}</strong> · {t.content}
                    </p>
                  ))}
                </div>
              )}
              <textarea
                aria-label="Describe a website change"
                placeholder="Change this from red to blue"
                rows={3}
                value={message}
                disabled={pending}
                maxLength={4000}
                onChange={(e) => write(e.target.value)}
              />
              <div className="actions">
                {!pending ? (
                  <button className="btn primary" disabled={!message.trim()} onClick={() => void ask()}>
                    Update preview
                  </button>
                ) : (
                  <button
                    className="btn"
                    onClick={() => {
                      cancel.current?.()
                      report('Request canceled.')
                    }}
                  >
                    Cancel request
                  </button>
                )}
                {undo && (
                  <button
                    className="btn small"
                    disabled={pending}
                    onClick={() => {
                      change(undo)
                      remember(undefined)
                      report('Last edit undone.')
                    }}
                  >
                    <Undo2 size={14} /> Undo edit
                  </button>
                )}
              </div>
              <p role="status">{status}</p>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </section>
  )
}
