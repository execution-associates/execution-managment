import { useEffect, useRef, useState } from 'react'
import { ImagePlus, Sparkles, Undo2, X } from 'lucide-react'
import { api, Field } from './ui'
import { gateways, type ChatTurn, type Gateway } from './assistant'
import { hostedDemo, type Connection, type LiveClient } from './AIConnections'
import {
  applyPageAnswer,
  pageCopy,
  parsePageAnswer,
  targets,
  type PageAnswer,
  type PageCopy,
} from './site-edit'
import { changesOnly, sameReviewValue, selectReviewValues } from './assistant-review'
import type { WebsiteDraft } from './website-template'

const labels = { ...gateways, codex: 'Codex CLI', claude: 'Claude Code' }
export type SiteConversation = {
  history: ChatTurn[]
  target?: string
  selection?: string
  provider?: Connection
  undo?: { before: Partial<PageCopy>; after: Partial<PageCopy>; history: ChatTurn[]; selection?: string }
}
type Props = {
  draft: WebsiteDraft
  selection?: string
  selectionSize?: number
  clearSelection?: () => void
  page: string
  member: string
  demo: boolean
  connecting: boolean
  connect: () => void
  change: (draft: WebsiteDraft) => void
  lock: (busy: boolean) => void
  conversation: SiteConversation
  updateConversation: (conversation: SiteConversation) => void
}
export default function SiteAssistant({
  draft,
  selection,
  selectionSize,
  clearSelection,
  page,
  member,
  demo,
  connecting,
  connect,
  change,
  lock,
  conversation,
  updateConversation,
}: Props) {
  const [options, available] = useState<Connection[]>([])
  const [provider, choose] = useState<Connection>()
  const [message, write] = useState('')
  const { undo, target = targets[0] } = conversation
  const history = selection === conversation.selection ? conversation.history : []
  const canUndo = undo && sameReviewValue(undo.after, selectReviewValues(pageCopy(draft), undo.after))
  const latest = useRef({ draft, page, selection })
  latest.current = { draft, page, selection }
  const [status, report] = useState('')
  const [pending, busy] = useState(false)
  const [error, fail] = useState('')
  const [image, attach] = useState<string>()
  const reader = useRef<FileReader>(undefined)
  const active = useRef(false)
  const cancel = useRef<() => void>(undefined)
  const acceptsImages = provider !== undefined && provider !== 'codex' && provider !== 'claude'
  function clearImage() {
    reader.current?.abort()
    reader.current = undefined
    attach(undefined)
  }
  function pick(file?: File) {
    if (!file || !acceptsImages || pending) return
    clearImage()
    if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 1_500_000) {
      fail('Choose a PNG or JPEG under 1.5 MB.')
      return
    }
    fail('')
    const input = new FileReader()
    reader.current = input
    input.onload = () => attach(String(input.result))
    input.onerror = () => fail('Unable to read the screenshot.')
    input.readAsDataURL(file)
  }
  useEffect(clearImage, [provider, target, page, selection])
  useEffect(() => {
    fail('')
    report('')
  }, [page, selection])
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      cancel.current?.()
      reader.current?.abort()
    }
  }, [])
  useEffect(() => {
    if (demo || connecting || hostedDemo) return
    let current = true
    Promise.all([
      api<{ connections: Record<Gateway, { configured: boolean }> }>('assistant'),
      api<{ online: boolean; client: LiveClient | null }>('assistant/client'),
    ])
      .then(([result, cli]) => {
        if (!current) return
        const choices: Connection[] = (Object.keys(gateways) as Gateway[]).filter(
          (p) => result.connections[p]?.configured,
        )
        if (cli.online && cli.client) choices.unshift(cli.client)
        available(choices)
        const wanted = conversation.provider ?? sessionStorage.getItem('crm.chat.' + member)
        const selected = choices.find((p) => p === wanted) ?? choices[0]
        choose(selected)
      })
      .catch((e) => {
        if (current) fail(e.message)
      })
    return () => {
      current = false
    }
  }, [demo, connecting, member])
  function focus(target: string) {
    updateConversation({ ...conversation, target })
    report('')
  }
  async function ask() {
    if (!provider || pending || !message.trim()) return
    const question = message.trim()
    const context = {
      message: question,
      history,
      siteEdit: { slug: page, target, selection, selectionSize, copy: pageCopy(draft) },
    }
    let stopped = false
    let turn = ''
    const controller = new AbortController()
    const stop = () => {
      stopped = true
      controller.abort()
      if (turn) void api('assistant/live', { client: provider, action: 'cancel', id: turn }).catch(() => {})
    }
    cancel.current = stop
    fail('')
    report('Waiting for ' + labels[provider] + '…')
    busy(true)
    lock(true)
    try {
      let result: PageAnswer | undefined
      if (provider === 'codex' || provider === 'claude') {
        turn = (await api<{ id: string }>('assistant/live', { action: 'ask', client: provider, ...context }))
          .id
        if (stopped) {
          stop()
          return
        }
        for (let i = 0; i < 60 && !stopped && !result; i++) {
          await new Promise((resolve) => setTimeout(resolve, 2000))
          if (stopped) return
          result = (
            await api<{ answer?: PageAnswer }>(
              'assistant/live',
              { action: 'poll', id: turn, client: provider },
              'POST',
              controller.signal,
            )
          ).answer
        }
        if (!result && !stopped)
          throw Error('No reply in two minutes. Check that the CLI runner is still open.')
      } else
        result = await api<PageAnswer>(
          'assistant',
          { provider, ...context, image },
          'POST',
          controller.signal,
        )
      if (stopped || !active.current || !result) return
      if (
        page !== latest.current.page ||
        selection !== latest.current.selection ||
        !sameReviewValue(draft, latest.current.draft)
      )
        throw Error('The page or selection changed. Review the current preview and ask again.')
      result = parsePageAnswer(JSON.stringify(result), context.siteEdit, question)
      const next = applyPageAnswer(draft, result, selection)
      const exchange: ChatTurn[] = [
        { role: 'user', content: question },
        { role: 'assistant', content: result.reply },
      ]
      const nextHistory = [...history, ...exchange].slice(-8)
      const before = pageCopy(draft)
      const changes = changesOnly(before, pageCopy(next))
      const changed = Object.keys(changes).length > 0
      updateConversation({
        ...conversation,
        provider,
        selection,
        history: nextHistory,
        undo: changed
          ? { before: selectReviewValues(before, changes), after: changes, history, selection }
          : undo,
      })
      write('')
      clearImage()
      if (changed) {
        change(next)
        report(
          'Preview updated' +
            (selection ? ' · ' + selection : '') +
            '. Review it before saving or publishing.',
        )
      } else
        report(result.changes || result.text !== undefined ? 'The preview already matches this edit.' : '')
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
            The model receives the page’s text, style, selected area, recent chat and any screenshot you
            attach.
          </p>
          <div className="actions">
            {provider && (
              <select
                aria-label="Website AI connection"
                value={provider}
                disabled={pending}
                onChange={(e) => {
                  choose(e.target.value as Connection)
                  updateConversation({
                    ...conversation,
                    provider: e.target.value as Connection,
                    undo: undo && { ...undo, history: [] },
                    history: [],
                  })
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
          {selection && (
            <div className="actions">
              <strong>Selected · {selection}</strong>
              {clearSelection && (
                <button
                  className="btn small"
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    focus(targets[0])
                    clearSelection()
                  }}
                >
                  Whole page
                </button>
              )}
            </div>
          )}
          {provider && (
            <>
              {!selection && (
                <Field label="What does “this” refer to?">
                  <select value={target} disabled={pending} onChange={(e) => focus(e.target.value)}>
                    {targets.map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                </Field>
              )}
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
                placeholder="Change the red buttons to black, then move About above Services."
                rows={3}
                value={message}
                disabled={pending}
                maxLength={4000}
                onChange={(e) => write(e.target.value)}
                onPaste={(e) => {
                  if (acceptsImages && e.clipboardData.files.length) {
                    e.preventDefault()
                    pick(e.clipboardData.files[0])
                  }
                }}
              />
              {image && (
                <div className="row">
                  <img src={image} width="96" alt="Screenshot to send" />
                  <button
                    className="icon-btn"
                    type="button"
                    aria-label="Remove screenshot"
                    onClick={clearImage}
                  >
                    <X size={16} />
                  </button>
                </div>
              )}
              <div className="actions">
                {acceptsImages && (
                  <div className="studio-tools">
                    <label className="btn small">
                      <ImagePlus size={16} />
                      Screenshot
                      <input
                        type="file"
                        accept="image/png,image/jpeg"
                        disabled={pending}
                        onChange={(e) => {
                          pick(e.target.files?.[0])
                          e.target.value = ''
                        }}
                      />
                    </label>
                  </div>
                )}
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
                {canUndo && (
                  <button
                    className="btn small"
                    disabled={pending}
                    onClick={() => {
                      change({ ...draft, ...undo.before })
                      updateConversation({
                        ...conversation,
                        history: undo.history,
                        selection: undo.selection,
                        undo: undefined,
                      })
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
