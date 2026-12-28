import { useEffect, useState } from 'react'
import { api, CopyButton, Field } from '../ui'

type Link = { createdAt: number; expiresAt: number | null; version: string }
type Result = { link: Link | null; url?: string }
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' })

export default function FileLink({
  fileId,
  notify,
  quick = false,
}: {
  fileId: string
  notify: (notice: string) => void
  quick?: boolean
}) {
  const endpoint = 'files/' + encodeURIComponent(fileId) + '/link'
  const [link, setLink] = useState<Link | null>()
  const [url, setUrl] = useState('')
  const [days, setDays] = useState('30')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [notice, setNotice] = useState('')
  const [replacing, replace] = useState(false)
  const [original, setOriginal] = useState('')

  const [reload, setReload] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)

  function refreshLink() {
    setLink(undefined)
    setUrl('')
    setNotice('')
    setLoadFailed(false)
    setOriginal('')
    replace(false)
    setReload((n) => n + 1)
  }

  function show(result: Result, copy: boolean) {
    setLink(result.link)
    setUrl(result.url ?? '')
    setOriginal('')
    replace(false)
    setNotice('')
    if (result.url && copy) {
      // Safari can require a fresh user gesture after an asynchronous request.
      // Keep the address and manual copy button available in every browser.
      const clipboard = navigator.clipboard
      if (clipboard)
        void clipboard.writeText(result.url).then(
          () => setNotice('Link copied'),
          () => setNotice('Select the address or press Copy link below.'),
        )
      else setNotice('Select the address to copy it.')
    }
  }
  useEffect(() => {
    const ac = new AbortController()
    api<Result>(endpoint, undefined, 'GET', ac.signal)
      .then((r) => {
        if (!ac.signal.aborted) show(r, quick && !reload)
      })
      .catch((e) => {
        if (!ac.signal.aborted) {
          setLoadFailed(true)
          fail(e.message)
        }
      })
    return () => ac.abort()
  }, [endpoint, quick, reload])

  async function change(action: 'create' | 'restore' | 'delete') {
    if (busy || link === undefined) return
    wait(true)
    fail('')
    try {
      const version = link?.version
      if (link && !version) throw new Error('Update the server and refresh Files before changing this link.')
      const result =
        action === 'delete'
          ? await api<Result>(endpoint + '?version=' + encodeURIComponent(version!), undefined, 'DELETE')
          : await api<Result>(
              endpoint,
              action === 'restore'
                ? { restoreUrl: original.trim(), version }
                : { days: days ? Number(days) : null, version },
            )
      show(result, quick && action !== 'delete')
      notify(
        action === 'delete'
          ? 'Public link turned off'
          : action === 'restore'
            ? 'Existing address saved'
            : 'Public link created',
      )
    } catch (e) {
      // A conflict, or even a lost response, can leave a different link active.
      // Clear stale addresses and never auto-copy an unexpected replacement.
      fail((e as Error).message)
      refreshLink()
    } finally {
      wait(false)
    }
  }

  return (
    <section className="file-link stack" aria-label="Public link">
      <div>
        <strong>Public link</strong>
        <p className="work-muted work-small">
          {link === undefined
            ? loadFailed
              ? 'Could not check the public link.'
              : 'Checking link…'
            : link
              ? 'Anyone with the link can open this file without signing in. ' +
                (link.expiresAt
                  ? 'It stops working on ' + dateFormat.format(link.expiresAt) + '.'
                  : 'It has no expiry date.')
              : 'Creating a public link lets anyone with it open this file without signing in.'}
        </p>
      </div>
      {loadFailed && (
        <button
          type="button"
          className="btn small"
          onClick={() => {
            fail('')
            refreshLink()
          }}
        >
          Try again
        </button>
      )}
      {url && !replacing && (
        <>
          {notice && <p role="status">{notice}</p>}
          <div className="file-link-address">
            <input
              readOnly
              aria-label="Public link address"
              value={url}
              onFocus={(e) => e.currentTarget.select()}
            />
            <CopyButton value={url} label="Copy link" />
          </div>
        </>
      )}
      {link && !url && !replacing && (
        <>
          <p className="work-small">
            The link still works, but its address is unavailable. Older links were saved without a recoverable
            address. If you have the link, paste it here to keep the same address.
          </p>
          <Field label="Existing public link">
            <input
              type="url"
              autoComplete="off"
              spellCheck={false}
              value={original}
              onChange={(e) => setOriginal(e.target.value)}
            />
          </Field>
          <button
            className="btn small"
            disabled={busy || !original.trim()}
            onClick={() => void change('restore')}
          >
            Save existing link
          </button>
        </>
      )}
      {replacing && (
        <p role="alert">
          Replacing the link immediately stops the old address from working for everyone who has it.
        </p>
      )}
      {(link === null || replacing) && (
        <Field label="Link works for">
          <select value={days} onChange={(e) => setDays(e.target.value)} disabled={busy}>
            <option value="7">7 days</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
            <option value="">Until I turn it off</option>
          </select>
        </Field>
      )}
      {link !== undefined && (
        <div className="work-inline work-inline-wrap">
          {link && !replacing ? (
            <>
              <button type="button" className="btn small" disabled={busy} onClick={() => replace(true)}>
                Replace link
              </button>
              <button
                type="button"
                className="btn small"
                disabled={busy}
                onClick={() => void change('delete')}
              >
                Turn off link
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn small primary"
                disabled={busy}
                onClick={() => void change('create')}
              >
                {replacing ? 'Confirm replacement' : 'Create link'}
              </button>
              {replacing && (
                <button type="button" className="btn small" disabled={busy} onClick={() => replace(false)}>
                  Keep existing link
                </button>
              )}
            </>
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
