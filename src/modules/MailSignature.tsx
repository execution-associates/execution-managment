import { useEffect, useState, type FormEvent } from 'react'
import { http, run } from '../client'
import { MailSignature, Ok } from '../contracts'
import { Modal } from '../ui'
import { cleanSignature, maxSignatureLength, signatureDelimiter } from '../mail-compose'

const demoKey = (memberId: string) => 'execution-mail-signature:' + memberId

/** The member's reusable signature. The sample workspace keeps it in this browser only. */
export function useSignature(demo: boolean, memberId: string) {
  const [state, setState] = useState({ signature: '', available: true, loaded: false })
  useEffect(() => {
    let active = true
    if (demo) {
      let signature = ''
      try {
        signature = cleanSignature(localStorage.getItem(demoKey(memberId)) ?? '') ?? ''
      } catch {
        // Storage can be unavailable in private windows.
      }
      setState({ signature, available: true, loaded: true })
      return
    }
    void run(http.get(MailSignature, 'mail?signature=1'))
      .then((result) => {
        if (!active) return
        setState({
          signature: cleanSignature(result.signature) ?? '',
          available: result.available,
          loaded: true,
        })
      })
      .catch(() => {
        if (active) setState({ signature: '', available: true, loaded: true })
      })
    return () => {
      active = false
    }
  }, [demo, memberId])

  async function save(text: string) {
    const signature = cleanSignature(text)
    if (signature === null)
      throw new Error(`Use plain text of up to ${maxSignatureLength.toLocaleString()} characters.`)
    if (demo) localStorage.setItem(demoKey(memberId), signature)
    else await run(http.post(Ok, 'mail', { signature }))
    setState({ signature, available: true, loaded: true })
    return signature
  }

  return { ...state, save }
}

export function SignatureDialog({
  signature,
  available,
  demo,
  onSave,
  onClose,
}: {
  signature: string
  available: boolean
  demo: boolean
  onSave: (text: string) => Promise<unknown>
  onClose: () => void
}) {
  const [text, setText] = useState(signature)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      await onSave(text)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The signature could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title="Email signature" onClose={() => !saving && onClose()}>
      <form className="work-inbox-compose" onSubmit={(event) => void submit(event)} aria-busy={saving}>
        <p className="work-small work-muted">
          New messages, replies and forwards start with this plain-text signature below a “
          {signatureDelimiter}” line. Edit or remove it in any message before sending.{' '}
          {demo ? 'In the sample workspace it is saved in this browser.' : 'Only you can see or use it.'}
        </p>
        {!available && (
          <p className="work-small work-muted" role="status">
            Saving signatures needs the latest database migration. Ask an administrator to apply it.
          </p>
        )}
        <label className="field">
          <span>Signature</span>
          <textarea
            name="signature"
            rows={5}
            value={text}
            maxLength={maxSignatureLength}
            onChange={(event) => setText(event.target.value)}
            readOnly={saving}
            autoFocus
          />
        </label>
        <p className="work-small work-muted">
          {text.length.toLocaleString()} / {maxSignatureLength.toLocaleString()} characters. Leave it empty to
          stop adding a signature.
        </p>
        {error && (
          <p className="work-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button className="btn" type="button" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save signature'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
