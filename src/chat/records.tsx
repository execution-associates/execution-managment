import { useContext, useEffect, useState, type FormEvent } from 'react'
import { MessagesSquare } from 'lucide-react'
import { newId } from '../model'
import { api, dayKey, Field, FormActions, Modal } from '../ui'
import { decodeMentions, parseRef, splitRefs, type ChatMessage } from '../team-chat'
import { ChatContext, recordIcons } from './context'
import { ConversationView, sharedFrom, ThreadPanel, type Shared } from './Conversation'
import './chat.css'

type Choice = { ref: string; title: string; detail: string; restricted?: boolean }
interface Sharing {
  revision: number
  team: boolean
  people: { id: string; selected: boolean }[]
}
export function RecordPicker({
  people,
  close,
  choose,
}: {
  people: string[]
  close: () => void
  choose: (choice: Choice) => void
}) {
  const [text, setText] = useState('')
  const [records, setRecords] = useState<Choice[]>()
  const [file, setFile] = useState<Choice>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(
      () =>
        void api<{ records: Choice[] }>(
          'chat/records?q=' + encodeURIComponent(text),
          undefined,
          'GET',
          controller.signal,
        )
          .then((r) => setRecords(r.records))
          .catch((e: Error) => !controller.signal.aborted && setError(e.message)),
      200,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [text])
  async function share(choice: Choice) {
    setBusy(true)
    try {
      const path = 'files/' + parseRef(choice.ref)!.id + '/sharing'
      const now = await api<Sharing>(path)
      const ids = now.people.filter((p) => p.selected || people.includes(p.id)).map((p) => p.id)
      await api(path, { revision: now.revision, team: false, ids })
      choose(choice)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal title={file ? 'Share this file?' : 'Link a record'} onClose={close}>
      {file ? (
        <div className="stack">
          <p>
            <b>{file.title}</b> is private. People here will see “You don’t have access” unless you share it.
          </p>
          <div className="actions">
            <button
              className="btn primary"
              disabled={busy || !people.length}
              onClick={() => void share(file)}
            >
              Share with people here now
            </button>
            <button className="btn" disabled={busy} onClick={() => choose(file)}>
              Link without sharing
            </button>
          </div>
          <small>People who join later need access too. Only teammates with Files access can open it.</small>
          {error && <p role="alert">{error}</p>}
        </div>
      ) : (
        <div className="stack">
          <input
            autoFocus
            type="search"
            aria-label="Find a record"
            placeholder="Contact, deal, project or file"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="result-list">
            {records?.map((r) => {
              const Icon = recordIcons[parseRef(r.ref)!.kind]
              return (
                <button key={r.ref} onClick={() => (r.restricted ? setFile(r) : choose(r))}>
                  <Icon size={16} />
                  {r.title}
                  <small>{r.detail}</small>
                </button>
              )
            })}
          </div>
          {records && !records.length && <p>No records found.</p>}
          <small>Teammates see a record’s details only if they can open it themselves.</small>
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </Modal>
  )
}
export function TaskDialog({
  message,
  shared,
  close,
}: {
  message: ChatMessage
  shared: Shared
  close: () => void
}) {
  const { page, names, me, notify } = shared
  const { data } = page
  const [title, setTitle] = useState(() =>
    decodeMentions(splitRefs(message.body).text, (id) => names(id))
      .replace(/\s+/g, ' ')
      .slice(0, 200),
  )
  const [projectId, setProject] = useState(data.projects[0]?.id ?? '')
  const [assigneeId, setAssignee] = useState(me.id)
  const [due, setDue] = useState('')
  const [busy, setBusy] = useState(true)
  // Saving needs the latest workspace, and Chat can stay open for hours.
  useEffect(() => {
    void page.refresh().finally(() => setBusy(false))
  }, [])
  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    const task = {
      id: newId(),
      title: title.trim(),
      projectId,
      assigneeId,
      due,
      done: false,
      milestone: false,
    }
    if (!(await page.save({ tasks: [...data.tasks, task] }, 'Task created'))) {
      setBusy(false)
      return
    }
    close()
    await api('chat/conversations/' + message.conversationId + '/messages', {
      id: crypto.randomUUID(),
      parentId: message.parentId ?? message.id,
      body: 'Created a task <task:' + task.id + '>',
    }).catch(() => notify('Task created. The reply in the thread could not be posted.'))
  }
  return (
    <Modal title="Create task" onClose={close}>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        <Field label="Task">
          <input
            autoFocus
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field label="Project">
          <select value={projectId} onChange={(e) => setProject(e.target.value)}>
            {data.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        {me.role !== 'member' && (
          <Field label="Assigned to">
            <select value={assigneeId} onChange={(e) => setAssignee(e.target.value)}>
              {shared.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Due (optional)">
          <input type="date" min={dayKey(new Date())} value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
        <small>A reply with a link to the task is added to this message’s thread.</small>
        <FormActions close={close} submit="Create task" disabled={busy || !title.trim() || !projectId} />
      </form>
    </Modal>
  )
}

// Place outside any form. The message box is a form of its own.
export default function Discussion({ kind, id }: { kind: 'contact' | 'deal' | 'project'; id: string }) {
  const context = useContext(ChatContext)
  const [conversation, setConversation] = useState('')
  const [thread, setThread] = useState('')
  const [busy, setBusy] = useState(false)
  if (!context?.chat.enabled) return null
  const { chat, page } = context
  const summary = chat.conversations.find((c) => c.record?.kind === kind && c.record.id === id)
  const shared = sharedFrom(chat, page)
  async function open() {
    setBusy(true)
    try {
      setConversation((await api<{ id: string }>('chat/records', { kind, id })).id)
    } catch (e) {
      page.notify((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button type="button" className="btn tc-discuss" disabled={busy} onClick={() => void open()}>
        <MessagesSquare size={15} /> Discussion
        {!!summary?.unread && (
          <span className="unread" aria-label={summary.unread + ' unread'}>
            {summary.unread}
          </span>
        )}
      </button>
      {conversation && (
        <Modal title="Discussion" wide onClose={() => setConversation('')}>
          <div className="tc tc-embed">
            {thread ? (
              <ThreadPanel
                key={thread}
                rootId={thread}
                title="Discussion"
                shared={shared}
                close={() => setThread('')}
              />
            ) : (
              <ConversationView id={conversation} summary={summary} shared={shared} openThread={setThread} />
            )}
          </div>
        </Modal>
      )}
    </>
  )
}
