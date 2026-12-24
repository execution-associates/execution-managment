import { useEffect, useState } from 'react'
import { FileSignature } from 'lucide-react'
import { statusLabel, type SignSummary } from '../signing'
import { api } from '../ui'

// Documents sent for signature from a deal or contact.
export default function SignatureLinks({
  kind,
  id,
  demo,
}: {
  kind: 'deal' | 'contact'
  id: string
  demo: boolean
}) {
  const [rows, setRows] = useState<SignSummary[]>([])
  useEffect(() => {
    if (demo) return
    const controller = new AbortController()
    api<{ requests: SignSummary[] }>(
      `signatures?${kind}=${encodeURIComponent(id)}`,
      undefined,
      'GET',
      controller.signal,
    )
      .then((r) => setRows(r.requests))
      .catch(() => undefined)
    return () => controller.abort()
  }, [kind, id, demo])
  if (!rows.length) return null
  return (
    <section className="contact-activity" aria-label="Documents for signature">
      <h3>Documents for signature</h3>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {rows.map((r) => (
          <li key={r.id}>
            <a className="crm-link" href={'#signatures/' + r.id}>
              <FileSignature size={14} /> {r.title}
            </a>{' '}
            <small>
              {statusLabel[r.status]} · {r.signers.filter((s) => s.signedAt).length} of {r.signers.length}{' '}
              signed
            </small>
          </li>
        ))}
      </ul>
    </section>
  )
}
