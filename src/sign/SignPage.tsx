import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Download, PenLine } from 'lucide-react'
import PdfPages, { Ink, openPdf, type Pdf } from '../pdf-pages'
import {
  consentStatement,
  disclosure,
  fieldLabel,
  formatSignDate,
  signStatement,
  type Mark,
  type SignField,
  type SignerView,
} from '../signing'
import { Modal } from '../ui'
import SignaturePad from './SignaturePad'

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
async function post(token: string, action: string, body: object = {}) {
  const response = await fetch('/api/sign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, action, ...body }),
  })
  if (response.ok) return response
  const result = (await response.json().catch(() => null)) as { error?: string } | null
  throw Error(result?.error || 'Something went wrong. Check your connection and try again.')
}
const message = (e: unknown) =>
  e instanceof TypeError || !(e instanceof Error) ? 'Check your connection and try again.' : e.message
function save(bytes: BlobPart, name: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name.replace(/[\\/:*?"<>|]/g, '_') + '.pdf'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const endings: Partial<Record<SignerView['state'], [string, string]>> = {
  completed: ['Everyone has signed', 'Your signed copy is ready. It was also sent to your email.'],
  declined: [
    'This document was declined',
    'It can no longer be signed. Contact the sender if you have questions.',
  ],
  cancelled: [
    'The sender cancelled this document',
    'It can no longer be signed. Contact them if you have questions.',
  ],
  expired: ['This link has expired', 'Ask the sender to send the document again.'],
  waiting: ['It is not your turn yet', 'We will email you when the person before you has signed.'],
}

export default function SignPage({ token }: { token: string }) {
  const [view, setView] = useState<SignerView>()
  const [error, setError] = useState('')
  const [agreed, agree] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pdf, setPdf] = useState<Pdf>()
  const [bytes, setBytes] = useState<ArrayBuffer>()
  const [broken, setBroken] = useState(false)
  const [name, setName] = useState('')
  const [title, setTitle] = useState('')
  const [mark, setMark] = useState<Mark>()
  const [dialog, open] = useState<'mark' | 'name' | 'title' | 'decline' | 'confirm'>()
  const today = useMemo(() => formatSignDate(Date.now(), zone), [])
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    post(token, 'view')
      .then((r) => r.json() as Promise<SignerView>)
      .then((v) => {
        setView(v)
        setName(v.me.name)
        document.title = v.title + ' · Review and sign'
      })
      .catch((e) => setError(message(e)))
  }, [token])

  const reading = Boolean(view && ((view.state === 'sign' && view.me.consented) || view.state === 'signed'))
  useEffect(() => {
    if (!reading || !view) return
    let current = true
    void (async () => {
      const data = await (await post(token, 'document')).arrayBuffer()
      const digest = await crypto.subtle.digest('SHA-256', data)
      const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
      if (hash !== view.hash) throw Error('The document did not arrive intact. Reload the page to try again.')
      if (!current) return
      setBytes(data.slice(0))
      setPdf(await openPdf(data))
    })().catch((e) => current && setError(message(e)))
    return () => {
      current = false
    }
  }, [reading, token]) // eslint-disable-line react-hooks/exhaustive-deps
  const failed = useCallback(() => setBroken(true), [])

  async function act(action: string, body: object = {}) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      setView((await (await post(token, action, body)).json()) as SignerView)
      open(undefined)
      if (action === 'sign') window.scrollTo({ top: 0 })
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function download() {
    setBusy(true)
    setError('')
    try {
      save(await (await post(token, 'copy')).arrayBuffer(), view!.title + ' (signed)')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  const head = (
    <header className="sign-head">
      <img src="/mark.png" alt="" width={30} />
      <div>
        <strong>{view?.title ?? 'Review and sign'}</strong>
        {view && (
          <small>
            From {view.sender.name || view.company}
            {view.sender.name ? ' · ' + view.company : ''}
          </small>
        )}
      </div>
    </header>
  )
  const alert = error && (
    <p className="sign-error" role="alert">
      {error}
    </p>
  )
  if (!view)
    return (
      <>
        {head}
        <main className="sign-card">
          {error ? (
            <>
              <h1>This link does not work</h1>
              {alert}
            </>
          ) : (
            <p role="status">Opening your document…</p>
          )}
        </main>
      </>
    )
  const { sender } = view
  const contact = sender.email && (
    <p className="sign-quiet">
      Questions? Write to <a href={'mailto:' + sender.email}>{sender.name || sender.email}</a> at{' '}
      {sender.email}.
    </p>
  )
  const ending = endings[view.state]
  if (ending)
    return (
      <>
        {head}
        <main className="sign-card">
          <h1>{ending[0]}</h1>
          <p>{ending[1]}</p>
          {view.state === 'completed' && (
            <button className="btn primary big" disabled={busy} onClick={() => void download()}>
              <Download /> {busy ? 'Preparing…' : 'Download signed copy'}
            </button>
          )}
          {alert}
          {contact}
        </main>
      </>
    )

  const decline = dialog === 'decline' && (
    <Modal title="Decline to sign" onClose={() => open(undefined)}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void act('decline', { reason: String(new FormData(e.currentTarget).get('reason') ?? '') })
        }}
      >
        <p>Nobody will be able to sign this document, and {sender.name || 'the sender'} will be told.</p>
        <label className="field">
          <span>Reason (optional, shared with the sender)</span>
          <textarea name="reason" rows={3} maxLength={500} />
        </label>
        {alert}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={() => open(undefined)}>
            Keep reviewing
          </button>
          <button className="btn primary" disabled={busy}>
            Decline to sign
          </button>
        </div>
      </form>
    </Modal>
  )

  if (view.state === 'sign' && !view.me.consented)
    return (
      <>
        {head}
        <main className="sign-card">
          <h1>
            {sender.name || view.company} asked you to sign “{view.title}”
          </h1>
          <p>
            This link is for <strong>{view.me.name}</strong> ({view.me.email}). It takes a few minutes and you
            do not need an account.
          </p>
          {view.message && <blockquote>{view.message}</blockquote>}
          <details>
            <summary>Signing electronically: your rights and what you need</summary>
            {disclosure(view.company, sender.email || 'the sender').map((text) => (
              <p key={text}>{text}</p>
            ))}
          </details>
          <label className="check">
            <input type="checkbox" checked={agreed} onChange={(e) => agree(e.target.checked)} />
            <span>{consentStatement}</span>
          </label>
          {!dialog && alert}
          <div className="sign-actions">
            <button
              className="btn primary big"
              disabled={!agreed || busy}
              onClick={() => void act('consent', { agree: true })}
            >
              {busy ? 'Opening…' : 'Read the document'}
            </button>
            <button className="btn big" disabled={busy} onClick={() => open('decline')}>
              Decline
            </button>
          </div>
          {contact}
        </main>
        {decline}
      </>
    )

  const signing = view.state === 'sign'
  const needsTitle = view.fields.some((f) => f.kind === 'title')
  const done = (f: SignField) =>
    f.kind === 'date' ||
    (f.kind === 'signature'
      ? Boolean(mark)
      : f.kind === 'name'
        ? Boolean(name.trim())
        : Boolean(title.trim()))
  const left = view.fields.filter((f) => !done(f))
  function next() {
    const field = left[0]
    if (!field) return open('confirm')
    const element = list.current?.querySelector<HTMLElement>(`[data-field="${field.id}"]`)
    element?.scrollIntoView({ block: 'center', behavior: 'instant' })
    element?.focus({ preventScroll: true })
    open(field.kind === 'signature' ? 'mark' : field.kind === 'date' ? undefined : field.kind)
  }
  const place = (f: { x: number; y: number; w: number; h: number }) => ({
    left: f.x * 100 + '%',
    top: f.y * 100 + '%',
    width: f.w * 100 + '%',
    height: f.h * 100 + '%',
  })
  const value = (f: SignField) => ({
    mark: f.kind === 'signature' ? mark : undefined,
    text: f.kind === 'name' ? name : f.kind === 'title' ? title : f.kind === 'date' ? today : '',
  })
  return (
    <>
      {head}
      <main className="sign-document">
        {!signing && (
          <div className="sign-card">
            <h1>
              <Check aria-hidden="true" /> You signed this document
            </h1>
            <p>
              {view.people.every((p) => p.signed)
                ? 'The final copy is being prepared. We will email it to you shortly.'
                : `Waiting for ${view.people
                    .filter((p) => !p.signed)
                    .map((p) => p.name)
                    .join(' and ')}. We will email you the signed copy when everyone has finished.`}
            </p>
          </div>
        )}
        {!dialog && alert}
        {broken && (
          <p className="sign-error" role="alert">
            Part of this document could not be shown. Download it and read it in full before you sign, or ask
            the sender for another copy.
          </p>
        )}
        {bytes && (
          <button className="btn small sign-download" onClick={() => save(bytes, view.title)}>
            <Download /> Download to read
          </button>
        )}
        <div ref={list}>
          {pdf ? (
            <PdfPages
              pdf={pdf}
              pages={view.pages}
              onError={failed}
              overlay={(page) => (
                <>
                  {view.filled
                    .filter((f) => f.page === page)
                    .map((f) => (
                      <div key={f.id} className="pdf-field" style={place(f)}>
                        <Ink
                          mark={f.mark}
                          text={f.text}
                          w={f.w * view.pages[page].w}
                          h={f.h * view.pages[page].h}
                        />
                      </div>
                    ))}
                  {signing &&
                    view.fields
                      .filter((f) => f.page === page)
                      .map((f) => {
                        const filled = done(f)
                        return (
                          <button
                            key={f.id}
                            data-field={f.id}
                            className="pdf-field sign-field"
                            data-done={filled || undefined}
                            style={place(f)}
                            disabled={f.kind === 'date'}
                            aria-label={fieldLabel[f.kind] + (filled ? ', filled in' : ', required')}
                            onClick={() =>
                              open(f.kind === 'signature' ? 'mark' : f.kind === 'name' ? 'name' : 'title')
                            }
                          >
                            {filled ? (
                              <Ink {...value(f)} w={f.w * view.pages[page].w} h={f.h * view.pages[page].h} />
                            ) : (
                              <span>{f.kind === 'signature' ? 'Sign here' : fieldLabel[f.kind]}</span>
                            )}
                          </button>
                        )
                      })}
                </>
              )}
            />
          ) : (
            !error && <p role="status">Loading the document…</p>
          )}
        </div>
      </main>
      {signing && (
        <footer className="sign-bar">
          <button className="link" onClick={() => open('decline')}>
            Decline
          </button>
          <span role="status">
            {left.length ? `${left.length} ${left.length === 1 ? 'field' : 'fields'} left` : 'Ready to sign'}
          </span>
          <button className="btn primary big" disabled={!pdf || busy} onClick={next}>
            <PenLine />{' '}
            {left.length
              ? left.length === view.fields.filter((f) => f.kind !== 'date' && f.kind !== 'name').length
                ? 'Start'
                : 'Next'
              : 'Review and finish'}
          </button>
        </footer>
      )}
      {decline}
      {dialog === 'mark' && (
        <SignaturePad
          name={name}
          initial={mark}
          onClose={() => open(undefined)}
          onDone={(m) => {
            setMark(m)
            open(undefined)
          }}
        />
      )}
      {(dialog === 'name' || dialog === 'title') && (
        <Modal title={dialog === 'name' ? 'Your full name' : 'Your title'} onClose={() => open(undefined)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              const text = String(new FormData(e.currentTarget).get('value')).trim()
              if (!text) return
              if (dialog === 'name') setName(text)
              else setTitle(text)
              open(undefined)
            }}
          >
            <label className="field">
              <span>{dialog === 'name' ? 'Full legal name' : 'Title, such as Owner or Managing member'}</span>
              <input
                name="value"
                autoFocus
                required
                maxLength={120}
                autoComplete={dialog === 'name' ? 'name' : 'organization-title'}
                defaultValue={dialog === 'name' ? name : title}
              />
            </label>
            <div className="modal-actions">
              <button className="btn primary">Use this</button>
            </div>
          </form>
        </Modal>
      )}
      {dialog === 'confirm' && mark && (
        <Modal title="Sign this document" onClose={() => open(undefined)}>
          <div className="stack">
            <div className="sign-preview">
              <Ink mark={mark} w={240} h={56} />
            </div>
            <p>
              <strong>{name}</strong>
              {needsTitle && ', ' + title}
              <br />
              {today}
            </p>
            <p>{signStatement}</p>
            {alert}
            <div className="modal-actions">
              <button className="btn" disabled={busy} onClick={() => open(undefined)}>
                Go back
              </button>
              <button
                className="btn primary"
                disabled={busy}
                onClick={() =>
                  void act('sign', {
                    hash: view.hash,
                    name: name.trim(),
                    title: title.trim(),
                    mark,
                    timeZone: zone,
                  })
                }
              >
                {busy ? 'Signing…' : 'Sign document'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
