import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, Download, FileSignature, FileText, ShieldCheck } from 'lucide-react'
import { demoSignatures } from '../demo-signatures'
import type { PageProps } from '../model'
import {
  eventLabel,
  statusLabel,
  type SignDetail,
  type SignStatus,
  type SignSummary,
  type TeamSigner,
} from '../signing'
import { api, Modal, PageHeader } from '../ui'
import SignaturePrepare from './SignaturePrepare'
import './work.css'
import './signatures.css'

const when = (at: number | null) =>
  at ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''
const tone: Partial<Record<SignStatus, string>> = {
  sent: 'blue',
  finishing: 'blue',
  completed: 'green',
  declined: 'red',
  expired: 'brass',
}
export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.')
function Status({ value }: { value: SignStatus }) {
  return (
    <span className="work-badge" data-tone={tone[value]}>
      {statusLabel[value]}
    </span>
  )
}

export default function Signatures({ id, ...props }: PageProps & { id?: string }) {
  return (
    <main className="work-page sign-page">
      {id ? <SignatureRequest key={id} id={id} {...props} /> : <SignatureList {...props} />}
    </main>
  )
}

function SignatureList({ demo, go }: PageProps) {
  const [rows, setRows] = useState<SignSummary[] | undefined>(() => (demo ? demoSignatures() : undefined))
  const [more, setMore] = useState<number | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(async (before?: number) => {
    try {
      const page = await api<{ requests: SignSummary[]; more: number | null }>(
        'signatures' + (before ? '?before=' + before : ''),
      )
      setRows((now) => (before ? [...(now ?? []), ...page.requests] : page.requests))
      setMore(page.more)
    } catch (e) {
      setError(errorText(e))
    }
  }, [])
  useEffect(() => {
    if (!demo) void load()
  }, [demo, load])
  return (
    <>
      <PageHeader
        title="Signatures"
        description="Documents you sent for signature, and ones shared with the team."
        actions={
          <button className="btn" onClick={() => go('Files')}>
            <ArrowLeft /> Back to Files
          </button>
        }
      />
      {error && (
        <p className="work-error" role="alert">
          {error}
        </p>
      )}
      {!rows && !error && <p role="status">Loading signatures…</p>}
      {rows && !rows.length && (
        <div className="work-panel work-empty">
          <FileSignature size={23} />
          <strong>Nothing sent for signature yet</strong>
          <p>In Files, open More actions on a PDF or Word document and choose Request signatures.</p>
        </div>
      )}
      {rows && rows.length > 0 && (
        <ul className="work-panel sign-list">
          {rows.map((r) => (
            <li key={r.id}>
              <a href={'#signatures/' + r.id}>
                <strong>{r.title}</strong>
                <small>
                  {r.signers.length
                    ? `${r.signers.filter((s) => s.signedAt).length} of ${r.signers.length} signed · ${r.signers
                        .map((s) => s.name)
                        .filter(Boolean)
                        .join(', ')}`
                    : 'No signers yet'}
                </small>
              </a>
              <small className="sign-when">{when(r.closedAt ?? r.sentAt ?? r.createdAt)}</small>
              <Status value={r.status} />
            </li>
          ))}
        </ul>
      )}
      {more && (
        <button className="btn" onClick={() => void load(more)}>
          Show more
        </button>
      )}
    </>
  )
}

function SignatureRequest({ id, ...props }: PageProps & { id: string }) {
  const { demo, notify } = props
  const [detail, setDetail] = useState<SignDetail | undefined>(() =>
    demo ? demoSignatures().find((d) => d.id === id) : undefined,
  )
  const [error, setError] = useState('')
  useEffect(() => {
    if (demo) return
    let current = true
    const load = () =>
      api<SignDetail>('signatures/' + encodeURIComponent(id))
        .then(
          (d) => current && setDetail((now) => (now?.status === 'draft' && d.status === 'draft' ? now : d)),
        )
        .catch((e) => current && setError(errorText(e)))
    void load()
    window.addEventListener('focus', load)
    return () => {
      current = false
      window.removeEventListener('focus', load)
    }
  }, [id, demo])
  if (!detail)
    return (
      <>
        {error || demo ? (
          <p className="work-error" role="alert">
            {error || 'This sample is not available.'}
          </p>
        ) : (
          <p role="status">Opening…</p>
        )}
        <a className="btn" href="#signatures">
          <ArrowLeft /> All signatures
        </a>
      </>
    )
  if (detail.status === 'draft' && detail.own)
    return (
      <SignaturePrepare
        {...props}
        detail={detail}
        onSent={(d) => {
          setDetail(d)
          const failed = d.signers.some((s) => s.mail === 'failed' || s.mail === 'uncertain')
          notify(failed ? 'Sent. Check the delivery status below.' : 'Sent for signature')
        }}
      />
    )
  return <Record {...props} detail={detail} onChange={setDetail} />
}

function delivery(s: TeamSigner, d: SignDetail, index: number) {
  if (s.signedAt) return 'Signed ' + when(s.signedAt)
  if (s.declinedAt) return 'Declined ' + when(s.declinedAt)
  if (d.status !== 'sent') return 'Did not sign'
  if (s.mail === 'failed') return 'Email could not be delivered. Check the address and your mail settings.'
  if (s.mail === 'uncertain') return 'Email delivery is unconfirmed. Ask them, or send a reminder.'
  if (s.mail === 'queued' || s.mail === 'sending') return 'Email is on its way'
  if (!s.mail && d.ordered && index) return 'Waiting for the previous signer'
  return s.viewedAt ? 'Opened ' + when(s.viewedAt) : 'Email sent, not opened yet'
}

function Record({
  detail: d,
  onChange,
  notify,
  demo,
}: PageProps & { detail: SignDetail; onChange: (d: SignDetail) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [cancelling, cancel] = useState(false)
  const [checked, setChecked] = useState('')
  const path = 'signatures/' + encodeURIComponent(d.id)
  async function act(body: object, done: string) {
    setBusy(true)
    setError('')
    try {
      onChange(await api<SignDetail>(path, body))
      cancel(false)
      notify(done)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  async function verify() {
    setBusy(true)
    setError('')
    try {
      await api(path, { action: 'verify' })
      setChecked('The stored copies match this record.')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const people = new Map(d.signers.map((s) => [s.id, s.name]))
  return (
    <>
      <PageHeader
        title={d.title}
        description={
          d.status === 'sent'
            ? 'Links work until ' + when(d.expiresAt)
            : d.closedAt
              ? statusLabel[d.status] + ' ' + when(d.closedAt)
              : ''
        }
        actions={
          <>
            <a className="btn" href="#signatures">
              <ArrowLeft /> All signatures
            </a>
            {!demo && (
              <a className="btn" href={'/api/' + path + '/document'} target="_blank" rel="noopener">
                <FileText /> View document
              </a>
            )}
            {d.finalFileId && (
              <a className="btn primary" href={'/api/' + path + '/signed'} download>
                <Download /> Download signed copy
              </a>
            )}
          </>
        }
      />
      <Status value={d.status} />
      {demo && (
        <p className="work-muted">
          This is a sample record. Sending is switched off in the sample workspace.
        </p>
      )}
      {error && !cancelling && (
        <p className="work-error" role="alert">
          {error}
        </p>
      )}
      <section className="work-panel">
        <div className="work-panel-head">
          <h2>Signers</h2>
          {d.ordered && <p>One after another</p>}
        </div>
        <ul className="sign-list">
          {d.signers.map((s, i) => (
            <li key={s.id}>
              <div>
                <strong>{s.name}</strong>
                <small>{s.email}</small>
              </div>
              <small className="sign-when">{delivery(s, d, i)}</small>
              {d.own && !demo && d.status === 'sent' && !s.signedAt && s.mail && (
                <button
                  className="btn small"
                  disabled={busy}
                  onClick={() =>
                    void act({ action: 'remind', signerId: s.id }, 'Reminder requested for ' + s.name)
                  }
                >
                  Send reminder
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className="work-panel">
        <div className="work-panel-head">
          <h2>Record</h2>
          {!demo && (
            <button className="btn small" disabled={busy} onClick={() => void verify()}>
              <ShieldCheck /> Check stored copies
            </button>
          )}
        </div>
        <div className="work-panel-body">
          {checked && <p role="status">{checked}</p>}
          <dl className="sign-hashes">
            <dt>Record ID</dt>
            <dd>{d.id}</dd>
            <dt>Document every signer saw (SHA-256)</dt>
            <dd>{d.hash}</dd>
            <dt>Prepared from {d.sourceName} (SHA-256)</dt>
            <dd>{d.sourceHash}</dd>
            {d.finalHash && (
              <>
                <dt>Signed copy (SHA-256)</dt>
                <dd>{d.finalHash}</dd>
              </>
            )}
          </dl>
          <ol className="sign-events">
            {d.events.map((e) => (
              <li key={e.id}>
                <time>{when(e.at)}</time>
                <div>
                  <strong>
                    {eventLabel[e.kind] ?? e.kind}
                    {e.signerId && ' · ' + (people.get(e.signerId) ?? 'Signer')}
                  </strong>
                  {e.detail && <small>{e.detail}</small>}
                  {(e.ip || e.agent) && (
                    <small>{[e.ip && 'IP ' + e.ip, e.agent].filter(Boolean).join(' · ')}</small>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>
      {d.own && !demo && d.status === 'sent' && (
        <button className="btn sign-cancel" onClick={() => cancel(true)}>
          Cancel request
        </button>
      )}
      {cancelling && (
        <Modal title="Cancel this request" onClose={() => cancel(false)}>
          <p>Every link stops working and nobody can sign. Signatures already given stay in the record.</p>
          {error && (
            <p className="work-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button className="btn" onClick={() => cancel(false)}>
              Keep it open
            </button>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void act({ action: 'cancel' }, 'Request cancelled')}
            >
              Cancel request
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
