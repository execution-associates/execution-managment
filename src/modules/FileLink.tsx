import { useEffect, useState } from 'react'
import { api, CopyButton, Field } from '../ui'

type Link = { createdAt: number; expiresAt: number | null }
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' })

export default function FileLink({ fileId, notify }: { fileId: string; notify: (notice: string) => void }) {
  const endpoint = 'files/' + encodeURIComponent(fileId) + '/link'
  const [link, setLink] = useState<Link | null>()
  const [url, setUrl] = useState('')
  const [days, setDays] = useState('30')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')

  useEffect(() => {
    const ac = new AbortController()
    api<{ link: Link | null }>(endpoint, undefined, 'GET', ac.signal)
      .then((r) => {
        if (!ac.signal.aborted) setLink(r.link)
      })
      .catch((e) => {
        if (!ac.signal.aborted) fail(e.message)
      })
    return () => ac.abort()
  }, [endpoint])

  async function change(method: 'POST' | 'DELETE') {
    if (busy) return
    wait(true)
    fail('')
    try {
      const result = await api<{ link: Link | null; url?: string }>(
        endpoint,
        method === 'POST' ? { days: days ? Number(days) : null } : undefined,
        method,
      )
      setLink(result.link)
      setUrl(result.url ?? '')
      notify(method === 'POST' ? 'Public link created' : 'Public link turned off')
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }

  return (
    <section className="file-link stack" aria-labelledby="file-link-title">
      <div>
        <strong id="file-link-title">Public link</strong>
        <p className="work-muted work-small">
          {link
            ? 'Anyone with the link can open this file without signing in. ' +
              (link.expiresAt
                ? 'It stops working on ' + dateFormat.format(link.expiresAt) + '.'
                : 'It has no expiry date.')
            : 'Let people outside your team open this file without signing in.'}
        </p>
      </div>
      {url && (
        <>
          <div className="file-link-address">
            <input
              readOnly
              aria-label="Public link address"
              value={url}
              onFocus={(e) => e.currentTarget.select()}
            />
            <CopyButton value={url} label="Copy link" />
          </div>
          <p className="work-small">Copy it now. The address is not shown again.</p>
        </>
      )}
      {link !== undefined && !url && (
        <Field label={link ? 'A new link replaces this one and works for' : 'Link works for'}>
          <select value={days} onChange={(e) => setDays(e.target.value)} disabled={busy}>
            <option value="7">7 days</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
            <option value="">Until I turn it off</option>
          </select>
        </Field>
      )}
      {link !== undefined && (
        <div className="work-inline">
          {!url && (
            <button type="button" className="btn small" disabled={busy} onClick={() => void change('POST')}>
              {link ? 'Replace link' : 'Create link'}
            </button>
          )}
          {link && (
            <button type="button" className="btn small" disabled={busy} onClick={() => void change('DELETE')}>
              Turn off link
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="work-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
