import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import { ArrowUp, FileText, Link2, Paperclip, RotateCcw, X } from 'lucide-react'
import { Avatar } from '../ui'
import { encodeMentions, joinRefs, limits, type ChatFile } from '../team-chat'
import { EmojiButton, sizeOf } from './parts'
import { RecordPicker } from './records'

export type Person = { id: string; name: string }
export type Outgoing = { body: string; files: ChatFile[]; inChannel: boolean }
type Upload = {
  key: string
  source: File
  preview?: string
  progress: number
  file?: ChatFile
  error?: string
  request?: XMLHttpRequest
}
const touch = matchMedia('(hover: none) and (pointer: coarse)')

function transfer(conversationId: string, source: File, progress: (n: number) => void) {
  const request = new XMLHttpRequest()
  const done = new Promise<ChatFile>((resolve, reject) => {
    request.open('POST', '/api/chat/conversations/' + conversationId + '/files')
    request.responseType = 'json'
    request.upload.onprogress = (e) => progress(e.lengthComputable ? e.loaded / e.total : 0)
    request.onload = () => {
      if (request.status === 201) return resolve(request.response.file)
      if (request.status === 401) window.dispatchEvent(new Event('workspace-session-expired'))
      reject(Error(request.response?.error || 'Upload failed.'))
    }
    request.onerror = () => reject(Error('Connection lost.'))
    request.onabort = () => reject(Error('Cancelled.'))
    const form = new FormData()
    form.append('file', source)
    request.send(form)
  })
  return { request, done }
}
function stored(key: string) {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}
export default function Composer({
  conversationId,
  draftKey,
  placeholder,
  people,
  members,
  send,
  shareLabel,
  dropped,
  autoFocus,
}: {
  conversationId: string
  draftKey: string
  placeholder: string
  people: Person[]
  members: string[]
  send: (message: Outgoing) => void
  shareLabel?: string
  dropped?: { files: File[]; at: number }
  autoFocus?: boolean
}) {
  const [text, setText] = useState(() => stored(draftKey))
  const [uploads, setUploads] = useState<Upload[]>([])
  const [share, setShare] = useState(false)
  const [records, setRecords] = useState<{ ref: string; title: string }[]>([])
  const [picking, pick] = useState(false)
  const [problem, setProblem] = useState('')
  const [caret, setCaret] = useState(0)
  const [choice, setChoice] = useState(0)
  const [dismissed, dismiss] = useState(-1)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const placed = useRef<number>(undefined)
  const current = useRef(uploads)
  current.current = uploads

  // Runs before the next keystroke, so fast typing after a mention stays in order.
  useLayoutEffect(() => {
    if (placed.current === undefined) return
    area.current!.focus()
    area.current!.setSelectionRange(placed.current, placed.current)
    placed.current = undefined
  }, [text])
  useLayoutEffect(() => {
    const el = area.current!
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight + 2, 260) + 'px'
  }, [text])
  useEffect(() => {
    if (autoFocus && !touch.matches) area.current?.focus()
  }, [autoFocus])
  useEffect(
    () => () => {
      for (const u of current.current) {
        u.request?.abort()
        if (u.preview) URL.revokeObjectURL(u.preview)
        if (u.file) void fetch('/api/chat/files/' + u.file.id, { method: 'DELETE' }).catch(() => {})
      }
    },
    [],
  )
  function change(value: string) {
    setText(value)
    try {
      if (value) localStorage.setItem(draftKey, value)
      else localStorage.removeItem(draftKey)
    } catch {}
  }
  const patch = (key: string, value: Partial<Upload>) =>
    setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...value } : u)))
  function start(upload: Upload) {
    const { request, done } = transfer(conversationId, upload.source, (progress) =>
      patch(upload.key, { progress }),
    )
    patch(upload.key, { request, progress: 0, error: undefined })
    done.then(
      (file) => patch(upload.key, { file, progress: 1, request: undefined }),
      (e: Error) => patch(upload.key, { error: e.message, request: undefined }),
    )
  }
  function add(files: File[]) {
    setProblem('')
    const room = limits.files - current.current.length
    if (files.length > room) setProblem('A message can have up to ' + limits.files + ' files.')
    const accepted = files.slice(0, Math.max(0, room)).filter((file) => {
      if (file.size > limits.fileBytes) {
        setProblem(file.name + ' is over 20 MB. Add it in Files instead.')
        return false
      }
      return true
    })
    const next = accepted.map((source): Upload => ({
      key: crypto.randomUUID(),
      source,
      progress: 0,
      ...(source.type.startsWith('image/') ? { preview: URL.createObjectURL(source) } : {}),
    }))
    setUploads((list) => [...list, ...next])
    next.forEach(start)
  }
  useEffect(() => {
    if (dropped) add(dropped.files)
  }, [dropped])
  function remove(upload: Upload) {
    upload.request?.abort()
    if (upload.preview) URL.revokeObjectURL(upload.preview)
    if (upload.file) void fetch('/api/chat/files/' + upload.file.id, { method: 'DELETE' }).catch(() => {})
    setUploads((list) => list.filter((u) => u.key !== upload.key))
    area.current?.focus()
  }
  function paste(e: ClipboardEvent) {
    const files = [...e.clipboardData.files]
    // Office apps copy a picture beside the text. Keep the text in that case.
    if (!files.length || e.clipboardData.getData('text/plain')) return
    e.preventDefault()
    const now = new Date()
    const stamp = now.toLocaleDateString('en-CA') + ' ' + now.toTimeString().slice(0, 8).replaceAll(':', '.')
    add(
      files.map((file) =>
        /^image\.\w+$/.test(file.name)
          ? new File([file], 'Screenshot ' + stamp + file.name.slice(5), { type: file.type })
          : file,
      ),
    )
  }

  const query = /(?:^|[\s(])@([^\s@][^@\n]{0,40}|)$/.exec(text.slice(0, caret))
  const at = query ? caret - query[1].length - 1 : -1
  // A name typed in full needs no suggestion, so Enter sends.
  const complete = !!query && people.some((p) => p.name.toLowerCase() === query[1].trim().toLowerCase())
  const options =
    query && !complete && at !== dismissed
      ? [...people, { id: '*', name: 'channel' }]
          .filter((p) => (' ' + p.name.toLowerCase()).includes(' ' + query[1].toLowerCase()))
          .slice(0, 6)
      : []
  const selected = Math.min(choice, options.length - 1)
  function insert(value: string, begin = area.current!.selectionStart, end = area.current!.selectionEnd) {
    change(text.slice(0, begin) + value + text.slice(end))
    const position = begin + value.length
    placed.current = position
    setCaret(position)
  }
  const mention = (person: Person) => insert('@' + person.name + ' ', at, caret)

  const busy = uploads.some((u) => !u.file)
  const files = uploads.flatMap((u) => u.file ?? [])
  const ready = !busy && (!!text.trim() || files.length > 0 || records.length > 0)
  function submit() {
    if (!ready) {
      if (busy)
        setProblem(
          uploads.some((u) => u.error)
            ? 'Retry or remove the failed file first.'
            : 'Wait for the upload to finish.',
        )
      return
    }
    const body = joinRefs(
      encodeMentions(text.trim(), people),
      records.map((r) => r.ref),
    )
    if (body.length > limits.body) {
      setProblem('Messages can have up to 12,000 characters.')
      return
    }
    send({ body, files, inChannel: share })
    for (const u of uploads) if (u.preview) URL.revokeObjectURL(u.preview)
    setUploads([])
    current.current = []
    setProblem('')
    setShare(false)
    setRecords([])
    change('')
  }
  function keys(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return
    if (options.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setChoice((selected + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        mention(options[selected])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        dismiss(at)
        return
      }
    }
    if (e.key === '/' && !text) {
      e.preventDefault()
      pick(true)
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !touch.matches) {
      e.preventDefault()
      submit()
    }
  }
  const listId = 'people-' + draftKey
  return (
    <>
      <form
        className="tc-composer"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {options.length > 0 && (
          <div className="tc-suggest" id={listId} role="listbox" aria-label="People to mention">
            {options.map((p, i) => (
              <button
                type="button"
                role="option"
                id={listId + i}
                key={p.id}
                aria-selected={i === selected}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => mention(p)}
              >
                {p.id === '*' ? <b>@channel</b> : <Avatar name={p.name} />}
                {p.id === '*' ? <small>Everyone here</small> : p.name}
              </button>
            ))}
          </div>
        )}
        {uploads.length > 0 && (
          <ul className="tc-uploads" aria-label="Attached files">
            {uploads.map((u) => (
              <li key={u.key} className={u.error ? 'failed' : ''}>
                {u.preview ? <img src={u.preview} alt="" /> : <FileText size={22} aria-hidden="true" />}
                <span>
                  <b>{u.source.name}</b>
                  <small role={u.error ? 'alert' : undefined}>
                    {u.error ??
                      (u.file ? sizeOf(u.source.size) : 'Uploading ' + Math.round(u.progress * 100) + '%')}
                  </small>
                  {!u.file && !u.error && (
                    <progress max={1} value={u.progress} aria-label={'Uploading ' + u.source.name} />
                  )}
                </span>
                {u.error && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={'Retry ' + u.source.name}
                    title="Retry"
                    onClick={() => start(u)}
                  >
                    <RotateCcw size={15} />
                  </button>
                )}
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={'Remove ' + u.source.name}
                  title="Remove"
                  onClick={() => remove(u)}
                >
                  <X size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {records.length > 0 && (
          <ul className="tc-uploads" aria-label="Linked records">
            {records.map((r) => (
              <li key={r.ref}>
                <b>{r.title}</b>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={'Remove link to ' + r.title}
                  onClick={() => setRecords(records.filter((x) => x.ref !== r.ref))}
                >
                  <X size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={area}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          aria-autocomplete="list"
          aria-controls={options.length ? listId : undefined}
          aria-activedescendant={options.length ? listId + selected : undefined}
          onChange={(e) => {
            change(e.target.value)
            setCaret(e.target.selectionStart)
            setChoice(0)
            dismiss(-1)
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={keys}
          onPaste={paste}
        />
        <div className="tc-composer-bar">
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            aria-label="Choose files to attach"
            onChange={(e) => {
              add([...(e.target.files ?? [])])
              e.target.value = ''
            }}
          />
          <button
            type="button"
            className="icon-btn"
            aria-label="Attach files"
            title="Attach files"
            onClick={() => picker.current?.click()}
          >
            <Paperclip size={17} />
          </button>
          <EmojiButton label="Add emoji" pick={(emoji) => insert(emoji)} />
          <button
            type="button"
            className="icon-btn"
            aria-label="Link a record"
            title="Link a contact, deal, project or file"
            onClick={() => pick(true)}
          >
            <Link2 size={17} />
          </button>
          {shareLabel && (
            <label className="tc-share">
              <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
              {shareLabel}
            </label>
          )}
          {problem && (
            <small className="tc-problem" role="alert">
              {problem}
            </small>
          )}
          <button className="tc-send" aria-label="Send message" title="Send" disabled={!ready}>
            <ArrowUp size={18} />
          </button>
        </div>
      </form>
      {picking && (
        <RecordPicker
          people={members}
          close={() => pick(false)}
          choose={(r) => {
            setRecords((list) => (list.some((x) => x.ref === r.ref) || list.length > 9 ? list : [...list, r]))
            pick(false)
            requestAnimationFrame(() => area.current?.focus())
          }}
        />
      )}
    </>
  )
}
