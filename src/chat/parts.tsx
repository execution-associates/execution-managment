import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { Download, FileText, FolderPlus, SmilePlus } from 'lucide-react'
import type { Member } from '../model'
import { Modal, sessionFetch } from '../ui'
import { RecordChip } from './context'
import { parseBody, quickEmoji, type ChatFile, type Conversation, type Inline } from '../team-chat'

export type Names = (id: string, fallback?: string) => string
export function namesFor(members: Member[]): Names {
  const map = new Map(members.map((m) => [m.id, m.name]))
  return (id, fallback) => map.get(id) ?? fallback ?? 'Former teammate'
}
export function conversationTitle(
  c: Pick<Conversation, 'kind' | 'name' | 'members'>,
  me: string,
  names: Names,
) {
  if (c.kind !== 'dm') return c.name
  const others = c.members.filter((id) => id !== me)
  return others.length ? others.map((id) => names(id)).join(', ') : names(me) + ' (you)'
}
export const timeOf = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
export function dayOf(at: number) {
  const day = new Date(at)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (day.toDateString() === today.toDateString()) return 'Today'
  if (day.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return day.toLocaleDateString([], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(day.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
  })
}
export const sizeOf = (bytes: number) =>
  bytes < 1024
    ? bytes + ' B'
    : bytes < 1024 ** 2
      ? Math.round(bytes / 1024) + ' KB'
      : (bytes / 1024 ** 2).toFixed(1) + ' MB'

function Text({ parts, me, names }: { parts: Inline[]; me: string; names: Names }) {
  return parts.map((part, i) => {
    switch (part.type) {
      case 'text':
        return <Fragment key={i}>{part.text}</Fragment>
      case 'code':
        return <code key={i}>{part.text}</code>
      case 'bold':
        return <strong key={i}>{part.text}</strong>
      case 'italic':
        return <em key={i}>{part.text}</em>
      case 'strike':
        return <s key={i}>{part.text}</s>
      case 'link':
        return (
          <a key={i} href={part.href} target="_blank" rel="noopener noreferrer">
            {part.text}
          </a>
        )
      case 'mention':
        return (
          <span key={i} className={'tc-mention' + (part.id === me ? ' me' : '')}>
            @{names(part.id)}
          </span>
        )
      case 'record':
        return <RecordChip key={i} reference={part.ref} />
      case 'everyone':
        return (
          <span key={i} className="tc-mention me">
            @channel
          </span>
        )
    }
  })
}
export function Body({ body, me, names }: { body: string; me: string; names: Names }) {
  const line = (parts: Inline[], i: number) => (
    <Fragment key={i}>
      {i > 0 && <br />}
      <Text parts={parts} me={me} names={names} />
    </Fragment>
  )
  return parseBody(body).map((block, i): ReactNode => {
    if (block.type === 'code')
      return (
        <pre key={i} tabIndex={0}>
          <code>{block.text}</code>
        </pre>
      )
    if (block.type === 'list') {
      const items = block.items.map((item, n) => (
        <li key={n}>
          <Text parts={item} me={me} names={names} />
        </li>
      ))
      return block.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>
    }
    return block.type === 'quote' ? (
      <blockquote key={i}>{block.lines.map(line)}</blockquote>
    ) : (
      <p key={i}>{block.lines.map(line)}</p>
    )
  })
}

const isImage = (type: string) => /^image\/(png|jpeg|gif|webp|avif)$/.test(type)
export function Attachments({
  files,
  canSave,
  notify,
}: {
  files: ChatFile[]
  canSave: boolean
  notify: (message: string) => void
}) {
  const [open, show] = useState<ChatFile>()
  const [saving, setSaving] = useState('')
  async function saveToDrive(file: ChatFile) {
    setSaving(file.id)
    try {
      const source = await sessionFetch('/api/chat/files/' + file.id, {})
      if (!source.ok) throw Error('This file is no longer available.')
      const form = new FormData()
      form.append('file', new File([await source.blob()], file.name, { type: file.type }))
      const saved = await sessionFetch('/api/files', { method: 'POST', body: form })
      if (!saved.ok)
        throw Error(((await saved.json()) as { error?: string }).error || 'Could not save the file.')
      notify('Saved to your Files')
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setSaving('')
    }
  }
  const actions = (file: ChatFile) => (
    <>
      <a
        className="icon-btn"
        href={'/api/chat/files/' + file.id + '?download'}
        aria-label={'Download ' + file.name}
        title="Download"
      >
        <Download size={16} />
      </a>
      {canSave && (
        <button
          className="icon-btn"
          disabled={saving === file.id}
          onClick={() => void saveToDrive(file)}
          aria-label={'Save ' + file.name + ' to Files'}
          title="Save to Files"
        >
          <FolderPlus size={16} />
        </button>
      )}
    </>
  )
  return (
    <div className="tc-files">
      {files.map((file) =>
        isImage(file.type) ? (
          <button
            key={file.id}
            className="tc-image"
            onClick={() => show(file)}
            aria-label={'Open image ' + file.name}
          >
            <img src={'/api/chat/files/' + file.id} alt={file.name} loading="lazy" />
          </button>
        ) : (
          <div key={file.id} className="tc-file">
            <FileText size={20} aria-hidden="true" />
            <span>
              <b>{file.name}</b>
              <small>{sizeOf(file.size)}</small>
            </span>
            {actions(file)}
          </div>
        ),
      )}
      {open && (
        <Modal title={open.name} wide onClose={() => show(undefined)}>
          <img className="tc-full" src={'/api/chat/files/' + open.id} alt={open.name} />
          <div className="tc-full-actions">{actions(open)}</div>
        </Modal>
      )}
    </div>
  )
}
export function EmojiButton({ pick, label }: { pick: (emoji: string) => void; label: string }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [open])
  function choose(emoji: string) {
    pick(emoji)
    setOpen(false)
  }
  return (
    <span
      className="tc-emoji"
      ref={box}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation()
          setOpen(false)
        }
      }}
    >
      <button
        type="button"
        className="icon-btn"
        aria-label={label}
        title={label}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <SmilePlus size={17} />
      </button>
      {open && (
        <span className="tc-emoji-menu" role="group" aria-label="Emoji">
          {quickEmoji.map((emoji) => (
            <button type="button" key={emoji} onClick={() => choose(emoji)} aria-label={emoji}>
              {emoji}
            </button>
          ))}
          <input
            aria-label="Any other emoji"
            placeholder="Any emoji"
            onChange={(e) => {
              const [first] = new Intl.Segmenter().segment(e.target.value.trim())
              if (first && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(first.segment))
                choose(first.segment)
            }}
          />
        </span>
      )}
    </span>
  )
}
