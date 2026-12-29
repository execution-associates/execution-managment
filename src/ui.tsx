import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { Section } from './model'

export const sections: Section[] = [
  'Overview',
  'Inbox',
  'Calendar',
  'Pipeline',
  'Contacts',
  'Projects',
  'Files',
  'Social',
  'Workflows',
  'Payments',
  'Team',
  'Settings',
]
export const money = (n: number) =>
  n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: n % 1 === 0 ? 0 : 2,
  })
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((x) => x[0])
    .join('')
    .toUpperCase()
export function Avatar({ name }: { name: string }) {
  return (
    <span className="avatar" aria-label={name} title={name}>
      {initials(name)}
    </span>
  )
}
export function Modal({
  title,
  onClose,
  children,
  wide = false,
  closeLabel = 'Close',
  side = false,
}: {
  closeLabel?: string
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
  side?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      className={side ? 'modal page-assistant' : wide ? 'modal wide' : 'modal'}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dialog.current) onClose()
      }}
    >
      <div className="modal-body">
        <div className="modal-heading">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label={closeLabel} onClick={onClose}>
            <X size={19} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string
  description?: string
  actions?: ReactNode
}) {
  return (
    <header className="page-heading">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  )
}
export function FormActions({
  close,
  submit = 'Save changes',
  disabled = false,
}: {
  close: () => void
  submit?: string
  disabled?: boolean
}) {
  return (
    <div className="modal-actions">
      <button type="button" className="btn" onClick={close}>
        Cancel
      </button>
      <button className="btn primary" disabled={disabled} type="submit">
        {submit}
      </button>
    </div>
  )
}
export function Field({
  label,
  children,
  wide = false,
}: {
  label: string
  children: ReactNode
  wide?: boolean
}) {
  return (
    <label className={'field' + (wide ? ' span-2' : '')}>
      <span>{label}</span>
      {children}
    </label>
  )
}
export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (b: boolean) => void
  label: string
}) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}
export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [result, setResult] = useState('')
  return (
    <button
      type="button"
      className="btn small"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          setResult('Copied')
        } catch {
          setResult('Select and copy manually')
        }
        setTimeout(() => setResult(''), 2500)
      }}
    >
      {result || label}
    </button>
  )
}
export async function sessionFetch(path: string, init: RequestInit) {
  const response = await fetch(path, init)
  if (response.status === 401 && path !== '/api/login') {
    window.dispatchEvent(new Event('workspace-session-expired'))
  }
  return response
}
export async function api<T>(
  url: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
  signal?: AbortSignal,
): Promise<T> {
  const response = await sessionFetch('/api/' + url, {
    method,
    signal,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const result = (await response.json().catch(() => ({}))) as { error?: string }
  if (!response.ok)
    throw new Error(
      typeof result.error === 'string' ? result.error : 'Request failed (' + response.status + ')',
    )
  return result as T
}
export function dayKey(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}
