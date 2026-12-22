import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  CheckCircle2,
  Clock3,
  Download,
  Forward,
  Inbox as InboxIcon,
  Mail,
  MailOpen,
  MessageSquare,
  Plus,
  Paperclip,
  PencilLine,
  RefreshCw,
  Reply,
  ReplyAll,
  Search,
  Send,
  Signature,
} from 'lucide-react'
import { newId, type Message, type PageProps } from '../model'
import { api, Modal, PageHeader } from '../ui'
import { names, type Provider } from '../providers'
import { ProviderDialog } from '../ProviderDialog'
import { downloadDemoFile } from './Files'
import { MailReader, type OpenEmail } from './MailReader'
import { MailAttachments, attachmentError, storeMailFiles, type MailFile } from './MailAttachments'
import { RecipientInput, useContactMatch } from './MailRecipients'
import { SignatureDialog, useSignature } from './MailSignature'
import { MailThread, useConversation } from './MailThread'
import {
  bareAddress,
  checkRecipients,
  conversations,
  maxMailRecipients,
  replyAllRecipients,
  signatureBlock,
  splitAddresses,
  type MailMessage,
} from '../mail-compose'
import './work.css'

const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const shortTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const maxSubjectLength = 200
const maxBodyLength = 10_000

type MailScope =
  | 'messages'
  | 'all'
  | 'unread'
  | 'read'
  | 'sent'
  | 'archive'
  | 'trash'
  | 'source'
  | 'flagged'
  | 'drafts'
  | 'junk'
const channels = [
  ['all', 'All messages', InboxIcon],
  ['email', 'Email', Mail],
  ['sms', 'Texts', MessageSquare],
] as const
type Channel = (typeof channels)[number][0]
const connections = [
  ['cloudflare', 'Send workspace email from a verified domain. Incoming mail needs Email Routing.'],
  ['google', 'Authorize Gmail API for admin emails and workflows. Send-only access, no mailbox import.'],
  ['gmail', 'Use an eligible Gmail app password for admin emails and workflows.'],
  ['resend', 'Send workflow emails from a verified domain.'],
  ['twilio', 'Send workflow texts. Route incoming texts to one member with a signed webhook.'],
  ['textlink', 'Send workflow texts from a connected device.'],
] as const
import { formatMail } from '../mail-format'
import { MailDevice } from './MailDevice'
type ComposeDraft = {
  from?: string
  draftId?: string
  formatted?: boolean
  gmail?: boolean
  to: string
  cc: string
  bcc: string
  copies: boolean
  subject: string
  body: string
  reply: boolean
  /** A received message in this mailbox. The server threads the reply from its headers. */
  replyToId?: string
  forward?: { files: File[]; shortened: boolean; unopened: boolean }
}
type SendingStatus = 'checking' | 'ready' | 'disabled' | 'unavailable'

async function getSendingStatus(): Promise<{ email: SendingStatus; receiving: boolean; gmail?: boolean }> {
  try {
    const status = await api<{
      inboxSending: boolean
      inboxSmsReceiving: boolean
      configured?: { gmail: boolean }
    }>('integrations')
    return {
      email: status.inboxSending ? 'ready' : 'disabled',
      receiving: status.inboxSmsReceiving,
      gmail: status.configured?.gmail,
    }
  } catch {
    return { email: 'unavailable', receiving: false }
  }
}

function dateLabel(value: string, detailed = false) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Date unavailable'
  if (detailed) return fullDate.format(date)
  return (date.toDateString() === new Date().toDateString() ? shortTime : shortDate).format(date)
}

function initials(sender: string) {
  const name = sender.split('<')[0].trim().replace(/^"|"$/g, '').split('@')[0]
  return (
    name
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => word[0])
      .join('')
      .toUpperCase() || '•'
  )
}

export default function Inbox({
  data,
  me,
  save,
  refresh,
  go,
  notify,
  demo,
  openId,
}: PageProps & { openId?: string }) {
  const [selected, setSelected] = useState(openId ?? '')
  const [sourceLabel, setSourceLabel] = useState('')
  const [sourceLabels, setSourceLabels] = useState<string[]>([])
  useEffect(() => {
    if (demo) return
    let active = true
    api<{ folders: string[] }>('mail?folders')
      .then((r) => {
        if (active) setSourceLabels(r.folders ?? [])
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [demo, me.id])
  const [scope, setScope] = useState<MailScope>('messages')
  const [channel, setChannel] = useState<Channel>('all')
  const [connect, setConnect] = useState<Provider | 'choose'>()
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [drafts, showDrafts] = useState<ComposeDraft[]>()
  const [preview, showPreview] = useState('')
  const [compose, setCompose] = useState<ComposeDraft | null>(null)
  const [opened, setOpened] = useState<OpenEmail>()
  const [chosen, setChosen] = useState<MailFile[]>([])
  const uploaded = useRef(new WeakMap<File, string>())
  const canAttach = me.role === 'admin' || me.access.includes('Files')
  const [sending, setSending] = useState(false)
  const [{ email: sendingStatus, receiving, gmail: hasGmail }, setSendingStatus] = useState<
    Awaited<ReturnType<typeof getSendingStatus>>
  >({ email: 'checking', receiving: false })
  const [sendError, setSendError] = useState('')
  const sendPending = useRef(false)
  const attempts = useRef(new Map<string, string>())
  const signature = useSignature(demo, me.id)
  const [identities, setIdentities] = useState<string[]>([])
  useEffect(() => {
    if (!demo)
      void api<{ addresses: string[] }>('mail/identities')
        .then((x) => setIdentities(x.addresses ?? []))
        .catch(() => {})
  }, [demo, me.id])
  const [editSignature, setEditSignature] = useState(false)
  // A message opened from its conversation that is on another page of the list.
  const [held, hold] = useState<Message>()

  useEffect(() => {
    if (demo) return
    let current = true
    void getSendingStatus().then((status) => {
      if (current) setSendingStatus(status)
    })
    return () => {
      current = false
    }
  }, [demo, me.id, me.email])

  const [page, setPage] = useState<{ messages: Message[]; next: string | null; unread: number }>({
    messages: [],
    next: null,
    unread: 0,
  })
  const [before, cursor] = useState<string[]>([])
  const [reading, load] = useState(false)
  const [loadError, failed] = useState('')
  useEffect(() => {
    if (demo) return
    const params = new URLSearchParams({ folder: scope, channel, search })
    if (scope === 'source') params.set('label', sourceLabel)
    const position = before.at(-1)
    if (position) params.set('before', String(position))
    load(true)
    let active = true
    const timer = setTimeout(
      () => {
        api<typeof page>('mail?' + params)
          .then((r) => {
            if (active) {
              setPage(r)
              failed('')
            }
          })
          .catch((e) => {
            if (active) failed(e.message)
          })
          .finally(() => {
            if (active) load(false)
          })
      },
      search ? 230 : 0,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [data, scope, channel, search, before, demo, sourceLabel])
  const mailbox = (demo ? data.messages : page.messages).filter(
    (message) =>
      message.memberId === me.id && (channel === 'all' || (message.channel ?? 'email') === channel),
  )
  const unread = !demo
    ? page.unread
    : mailbox.filter((message) => message.direction !== 'sent' && !message.read).length
  const query = search.trim().toLowerCase()
  const folder = !demo
    ? mailbox
    : mailbox.filter(
        (message) =>
          scope === 'archive' ||
          scope === 'trash' ||
          scope === 'messages' ||
          (message.direction === 'sent') === (scope === 'sent'),
      )
  const matches = folder
    .filter(
      (message) =>
        !demo ||
        scope === 'archive' ||
        scope === 'trash' ||
        scope === 'messages' ||
        scope === 'all' ||
        scope === 'sent' ||
        (scope === 'read' ? message.read : !message.read),
    )
    .filter((message) =>
      [
        message.from,
        message.to,
        message.subject,
        message.body,
        ...((message as MailMessage).cc ?? []),
        ...((message as MailMessage).bcc ?? []),
      ].some((field) => field.toLowerCase().includes(query)),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const threads = conversations(matches)
  const message =
    matches.find((item) => item.id === selected) ??
    (held && held.id === selected ? held : undefined) ??
    threads[0]?.latest
  const conversation = useConversation(message, mailbox, demo, data)
  const currentFolder = message?.mailFolder ?? scope
  const sent = message?.direction === 'sent'
  const sms = message?.channel === 'sms'
  const original = !demo && !sms && message?.fileIds.includes(message.id)
  const full = original && opened?.id === message.id ? opened : undefined
  const address = sent ? message?.to : message?.from
  const contact = useContactMatch(!sms && address ? bareAddress(address) : undefined, demo, data.contacts)
  const copied = sent ? ((message as MailMessage | undefined)?.cc ?? []) : (full?.cc ?? [])
  const hidden = sent ? ((message as MailMessage | undefined)?.bcc ?? []) : []
  const everyone =
    message && !sms && !message.workflow
      ? replyAllRecipients(message, me.email, full ? [...full.to, ...full.cc] : [], identities)
      : undefined
  const canReplyAll = Boolean(everyone?.cc.length)
  const provider =
    message?.provider === 'gmail' ? 'Gmail' : message?.provider && names[message.provider as Provider]
  const gmailAvailable = !demo && me.role === 'admin' && hasGmail && !compose?.reply && !compose?.forward
  const gmail = !!(gmailAvailable && compose?.gmail)
  const canSend = gmail || demo || sendingStatus === 'ready'
  const sendingNotice = demo
    ? 'This message will be saved in the sample workspace.'
    : sendingStatus === 'checking'
      ? 'Checking sending availability.'
      : sendingStatus === 'unavailable'
        ? 'Sending availability could not be checked. Close this window and refresh Inbox to retry.'
        : sendingStatus === 'disabled'
          ? 'Ask an administrator to configure Cloudflare Email Sending and set INBOX_SEND_DOMAIN to the domain of your work email.'
          : ''

  async function mark(item: Message, read: boolean) {
    if (saving) return
    setSaving(true)
    try {
      if (!demo) {
        await api('mail', { id: item.id, read })
        await refresh()
        return
      }
      await save({
        messages: data.messages.map((message) => (message.id === item.id ? { ...message, read } : message)),
      })
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  async function reload() {
    if (refreshing) return
    setRefreshing(true)
    try {
      if (demo) await refresh()
      else await Promise.all([refresh(), getSendingStatus().then(setSendingStatus)])
    } finally {
      setRefreshing(false)
    }
  }

  function filter(next: typeof scope) {
    cursor([])
    setScope(next)
    setSelected('')
  }

  function openComposer(source?: Message, mode: 'reply' | 'replyAll' | 'forward' = 'reply') {
    setSendError('')
    setChosen([])
    attempts.current.clear()
    const sig = signatureBlock(signature.signature)
    const subject = source?.subject.trim() || '(No subject)'
    const received = Boolean(source && source.direction !== 'sent' && !source.workflow)
    const opened = received && full?.id === source?.id ? full : undefined
    const blank = {
      from: source && identities.includes(source.to) ? source.to : me.email,
      cc: '',
      bcc: '',
      copies: false,
    }
    if (mode === 'forward' && source) {
      // Bcc is never quoted. Only the recipients everyone on the original could see.
      const cc = [...((source as MailMessage).cc ?? []), ...(opened?.cc ?? [])]
      const quote = [
        '',
        '',
        '---------- Forwarded message ----------',
        'From: ' + source.from,
        'Date: ' + dateLabel(source.createdAt, true),
        'Subject: ' + subject,
        'To: ' + (opened?.to.length ? opened.to.join(', ') : source.to),
        ...(cc.length ? ['Cc: ' + cc.join(', ')] : []),
        '',
        opened?.text || source.body,
      ].join('\n')
      const room = maxBodyLength - 500 - sig.length
      setCompose({
        ...blank,
        to: '',
        reply: false,
        subject: (/^fwd?:/i.test(subject) ? subject : 'Fwd: ' + subject).slice(0, maxSubjectLength),
        body: sig + quote.slice(0, room),
        forward: {
          shortened: quote.length > room,
          files: opened?.files || [],
          unopened: Boolean(original && !opened),
        },
      })
      return
    }
    if (!source) {
      setCompose({ ...blank, to: '', subject: '', body: sig, reply: false })
      return
    }
    const recipients =
      mode === 'replyAll'
        ? replyAllRecipients(source, me.email, opened ? [...opened.to, ...opened.cc] : [], identities)
        : { to: bareAddress(source.replyTo ?? source.from), cc: [] }
    setCompose({
      ...blank,
      to: recipients.to,
      cc: recipients.cc.join(', '),
      copies: recipients.cc.length > 0,
      subject: (/^re:/i.test(subject) ? subject : 'Re: ' + subject).slice(0, maxSubjectLength),
      body: sig,
      reply: true,
      // Following up on your own reply continues the same thread.
      replyToId: received ? source.id : (source as MailMessage).replyToId,
    })
  }

  async function move(id: string, move: string) {
    try {
      await api('mail', { id, move })
      hold(undefined)
      filter(scope)
      await refresh()
      notify(
        move === 'purge'
          ? 'Message permanently deleted'
          : move === 'inbox'
            ? 'Message restored'
            : move === 'archive'
              ? 'Message archived'
              : 'Moved to Trash',
      )
    } catch (e) {
      notify((e as Error).message)
    }
  }
  async function listDrafts() {
    try {
      showDrafts((await api<{ drafts: ComposeDraft[] }>('mail/drafts')).drafts)
    } catch (e) {
      notify((e as Error).message)
    }
  }
  async function saveDraft(form: HTMLFormElement) {
    if (!compose || sending) return
    if (chosen.length) {
      setSendError('Drafts save text only. Remove attachments before saving and reattach before sending.')
      return
    }
    setSending(true)
    try {
      const fields = new FormData(form)
      await api('mail/drafts', {
        ...compose,
        forward: undefined,
        id: compose.draftId || newId(),
        ...Object.fromEntries(['to', 'cc', 'bcc', 'body', 'subject'].map((k) => [k, fields.get(k) || ''])),
      })
      closeComposer()
      notify('Draft saved')
    } catch (e) {
      setSendError((e as Error).message)
    } finally {
      setSending(false)
    }
  }
  function closeComposer() {
    if (sendPending.current) return
    attempts.current.clear()
    showPreview('')
    setCompose(null)
    setChosen([])
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sendPending.current || !canSend || attachmentError(chosen)) return
    const fields = new FormData(event.currentTarget)
    const typedTo = String(fields.get('to') ?? '').trim()
    const subject = String(fields.get('subject') ?? '').trim()
    const body = String(fields.get('body') ?? '')
    setSendError('')
    if (!typedTo || !subject || !body.trim()) {
      setSendError('Enter a recipient, subject, and message.')
      return
    }
    // Every address is checked here and again by the server. None is ever dropped.
    const recipients = checkRecipients(
      typedTo,
      splitAddresses(String(fields.get('cc') ?? '')),
      splitAddresses(String(fields.get('bcc') ?? '')),
    )
    if (!recipients.ok) {
      setSendError(recipients.error)
      return
    }
    const { to, cc, bcc } = recipients
    if (gmail && (cc.length || bcc.length || chosen.length)) {
      setSendError(
        'Gmail supports one recipient and no attachments here. Remove copies and files or choose Cloudflare.',
      )
      return
    }
    const replyToId = compose?.replyToId
    const copies = {
      ...(gmail ? { provider: 'gmail' } : {}),
      ...(cc.length ? { cc } : {}),
      ...(bcc.length ? { bcc } : {}),
      ...(replyToId ? { replyToId } : {}),
    }

    sendPending.current = true
    setSending(true)
    try {
      const fileIds = await storeMailFiles(chosen, uploaded.current)
      const fingerprint = JSON.stringify([
        compose?.formatted,
        compose?.from,
        to,
        subject,
        body,
        ...fileIds,
        copies,
      ])
      const requestId = attempts.current.get(fingerprint) ?? newId()
      attempts.current.set(fingerprint, requestId)
      if (demo) {
        const delivery: MailMessage = {
          id: requestId,
          memberId: me.id,
          from: me.email,
          to,
          ...copies,
          subject,
          body,
          createdAt: new Date().toISOString(),
          read: true,
          fileIds,
          direction: 'sent',
        }
        if (!(await save({ messages: [...data.messages, delivery] }))) {
          setSendError('The sample message could not be saved. Try again.')
          return
        }
      } else {
        const result = await api<{ ok: boolean }>('mail/send', {
          from: gmail ? undefined : compose?.from,
          formatted: !gmail && compose?.formatted,
          to,
          subject,
          body,
          requestId,
          fileIds,
          ...copies,
        })
        if (!result.ok)
          throw new Error('The send could not be confirmed. Retry this message to check its status.')
      }
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'Unable to send the message. Try again.')
      if (!demo && chosen.length) await refresh()
      return
    } finally {
      sendPending.current = false
      setSending(false)
    }

    if (compose?.draftId)
      await api('mail/drafts', { id: compose.draftId, remove: true }).catch(() =>
        notify('Sent. Remove the saved draft manually.'),
      )
    closeComposer()
    setChannel('email')
    setSearch('')
    filter('sent')
    notify(demo ? 'Sample message saved in Sent' : 'Cloudflare accepted your message for delivery')
    if (!demo) {
      try {
        await refresh()
      } catch {
        notify('Email sent. Refresh Inbox to see it in Sent.')
      }
    }
  }

  return (
    <div className="work-page inbox-page">
      <PageHeader
        title="Inbox"
        description={
          me.role === 'admin'
            ? 'Your messages and sent workspace automations.'
            : 'Your incoming and sent messages.'
        }
        actions={
          <>
            {me.role === 'admin' && (
              <button className="btn" onClick={() => setConnect('choose')}>
                <Plus size={15} /> Connect accounts
              </button>
            )}
            {!demo && <MailDevice />}
            <button className="btn" onClick={() => setEditSignature(true)}>
              <Signature size={15} /> Signature
            </button>
            <button className="btn" disabled={refreshing} onClick={() => void reload()}>
              <RefreshCw size={15} /> {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
            <button className="btn primary" onClick={() => openComposer()}>
              <PencilLine size={15} /> {channel === 'sms' ? 'Compose email' : 'Compose'}
            </button>
          </>
        }
      />

      <div className="inbox-channels" role="group" aria-label="Inboxes">
        {channels.map(([value, label, Icon]) => (
          <button
            key={value}
            aria-pressed={channel === value}
            onClick={() => {
              setChannel(value)
              filter('messages')
            }}
          >
            <Icon size={16} />
            {label}
          </button>
        ))}
      </div>
      <div className="work-toolbar">
        <div className="work-tabs" role="group" aria-label="Message status">
          <button aria-pressed={scope === 'messages'} onClick={() => filter('messages')}>
            All
          </button>
          <button aria-pressed={scope === 'all'} onClick={() => filter('all')}>
            Incoming
          </button>
          <button aria-pressed={scope === 'unread'} onClick={() => filter('unread')}>
            Unread{unread > 0 ? ' (' + unread + ')' : ''}
          </button>
          <button aria-pressed={scope === 'read'} onClick={() => filter('read')}>
            Read
          </button>
          <button aria-pressed={scope === 'sent'} onClick={() => filter('sent')}>
            Sent
          </button>
          {!demo && (
            <>
              <button aria-pressed={scope === 'archive'} onClick={() => filter('archive')}>
                Archive
              </button>
              <button aria-pressed={scope === 'trash'} onClick={() => filter('trash')}>
                Trash
              </button>
              <button onClick={() => void listDrafts()}>Drafts</button>
              <button aria-pressed={scope === 'flagged'} onClick={() => filter('flagged')}>
                Flagged
              </button>
            </>
          )}
        </div>
        {!demo && sourceLabels.length > 0 && (
          <label className="work-inline">
            Imported mail
            <select
              style={{ minWidth: 0, maxWidth: '100%' }}
              aria-label="Imported mail"
              value={
                scope === 'source'
                  ? 'path:' + sourceLabel
                  : scope === 'drafts' || scope === 'junk'
                    ? scope
                    : ''
              }
              onChange={(event) => {
                const v = event.target.value
                if (v.startsWith('path:')) {
                  setSourceLabel(v.slice(5))
                  filter('source')
                } else filter(v === 'junk' || v === 'drafts' ? v : 'messages')
              }}
            >
              <option value="">Choose an original folder</option>
              <option value="drafts">Historical drafts</option>
              <option value="junk">Junk</option>
              <optgroup label="Original folders">
                {sourceLabels.map((label) => (
                  <option key={label} value={'path:' + label}>
                    {label}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
        )}
        <label className="work-search">
          <Search size={15} aria-hidden="true" />
          <input
            maxLength={200}
            placeholder="Search messages"
            aria-label="Search messages"
            value={search}
            onChange={(event) => {
              cursor([])
              setSearch(event.target.value)
              setSelected('')
            }}
            type="search"
          />
        </label>
      </div>

      {loadError && <p role="alert">{loadError}</p>}
      {!demo && (before.length > 0 || page.next !== null) && (
        <div className="actions">
          <button
            className="btn small"
            disabled={reading || !before.length}
            onClick={() => {
              cursor(before.slice(0, -1))
              setSelected('')
            }}
          >
            Newer
          </button>
          <span>Page {before.length + 1}</span>
          <button
            className="btn small"
            disabled={reading || !page.next}
            onClick={() => {
              cursor([...before, page.next!])
              setSelected('')
            }}
          >
            Older
          </button>
        </div>
      )}
      <div className={'work-inbox-layout' + (selected && message ? ' mail-reading' : '')} aria-busy={reading}>
        <section
          className="work-panel work-inbox-list"
          aria-label={
            scope === 'messages' ? 'Messages' : scope === 'sent' ? 'Sent messages' : 'Incoming messages'
          }
        >
          {threads.length ? (
            threads.map((thread) => {
              const item = thread.latest
              const recipient = item.direction === 'sent'
              const address = recipient ? item.to : item.from
              const count = thread.messages.length
              return (
                <button
                  key={thread.key}
                  className="work-inbox-row"
                  aria-pressed={thread.messages.some((entry) => entry.id === message?.id)}
                  aria-label={count > 1 ? `${address}, ${count} messages` : undefined}
                  onClick={() => {
                    setSelected(item.id)
                    if (matchMedia('(max-width:740px)').matches) window.scrollTo(0, 0)
                  }}
                >
                  <span
                    className="work-inbox-avatar"
                    data-channel={item.channel || 'email'}
                    role="img"
                    aria-label={item.channel === 'sms' ? 'Text' : 'Email'}
                  >
                    {item.channel === 'sms' ? <MessageSquare size={15} /> : <Mail size={15} />}
                  </span>
                  <span className="work-inbox-summary">
                    <strong className="work-truncate" title={address}>
                      {item.flagged && <span aria-label="Flagged">⚑ </span>}
                      {item.sourceRole === 'drafts' ? 'Draft · ' : recipient ? 'To ' : ''}
                      {address}
                    </strong>
                    <span className="work-truncate">
                      {item.channel === 'sms' ? 'Text message' : item.subject || '(No subject)'}
                      {count > 1 && (
                        <span className="mail-count" aria-hidden="true">
                          {count}
                        </span>
                      )}
                    </span>
                    {item.body && (
                      <span className="work-truncate">{item.body.trim().replace(/\s+/g, ' ')}</span>
                    )}
                  </span>
                  <span className="work-muted work-micro">
                    {dateLabel(item.createdAt)}
                    {thread.unread > 0 && <span className="work-inbox-dot" role="img" aria-label="Unread" />}
                  </span>
                </button>
              )
            })
          ) : reading ? (
            <div className="work-empty">Loading messages…</div>
          ) : (
            !loadError && (
              <div className="work-empty">
                {scope === 'sent' ? <Send size={22} /> : <InboxIcon size={22} />}
                <strong>
                  {query
                    ? 'No matching messages'
                    : scope === 'messages' || scope === 'all'
                      ? channel === 'sms'
                        ? 'No texts yet'
                        : channel === 'email'
                          ? 'No email yet'
                          : 'Inbox is empty'
                      : scope === 'sent'
                        ? 'No sent messages'
                        : 'No ' + scope + ' messages'}
                </strong>
                <p>
                  {query
                    ? 'Try another address, number, subject, or keyword.'
                    : scope === 'messages' || scope === 'all'
                      ? channel === 'sms'
                        ? receiving
                          ? 'Incoming Twilio texts for this address will appear here.'
                          : 'Incoming texts require a Twilio number routed to your inbox.'
                        : channel === 'email'
                          ? 'Email sent to ' + me.email + ' appears here once mail routing is set up.'
                          : 'Email and texts appear here when routed to your inbox.'
                      : scope === 'sent'
                        ? 'Messages you send from this workspace will appear here.'
                        : 'Select All to see the rest of this inbox.'}
                </p>
                {!query && scope === 'messages' && me.role === 'admin' && (
                  <button
                    className="btn small"
                    onClick={() =>
                      setConnect(channel === 'sms' ? 'twilio' : channel === 'email' ? 'cloudflare' : 'choose')
                    }
                  >
                    {channel === 'sms'
                      ? 'Set up Twilio'
                      : channel === 'email'
                        ? 'Set up email'
                        : 'Set up an inbox'}
                  </button>
                )}
              </div>
            )
          )}
        </section>

        {message ? (
          <section className="work-panel work-inbox-message" aria-label="Message">
            <button className="btn mail-back" onClick={() => setSelected('')}>
              ← Back to messages
            </button>
            <div className="work-toolbar">
              <div className="work-inline work-inline-wrap">
                <span className="work-badge" data-tone={sms ? 'blue' : undefined}>
                  {sms ? <MessageSquare size={13} /> : <Mail size={13} />}
                  {sms ? 'Text' : 'Email'}
                  {provider ? ' · ' + provider : ''}
                </span>
                <span className="work-badge" data-tone={sent ? 'green' : message.read ? undefined : 'brass'}>
                  {sent ? <Send size={13} /> : message.read ? <MailOpen size={13} /> : <Mail size={13} />}
                  {sent ? 'Sent' : message.read ? 'Read' : 'Unread'}
                </span>
              </div>
              {(!sent || !sms) && (
                <div className="work-inline work-inline-wrap">
                  {!sms && !sent && (
                    <button className="work-button" onClick={() => openComposer(message)}>
                      <Reply size={14} /> Reply
                    </button>
                  )}
                  {canReplyAll && (
                    <button className="work-button" onClick={() => openComposer(message, 'replyAll')}>
                      <ReplyAll size={14} /> Reply all
                    </button>
                  )}
                  {!sms && (
                    <button className="work-button" onClick={() => openComposer(message, 'forward')}>
                      <Forward size={14} /> Forward
                    </button>
                  )}
                  {!sent && (
                    <button
                      className="work-button"
                      disabled={saving}
                      onClick={() => {
                        setSelected(message.id)
                        void mark(message, !message.read)
                      }}
                    >
                      {message.read ? <Mail size={14} /> : <MailOpen size={14} />}
                      {message.read ? 'Mark unread' : 'Mark read'}
                    </button>
                  )}
                </div>
              )}
            </div>
            {!demo && !message.workflow && (
              <div className="actions">
                <button
                  className="btn small"
                  aria-pressed={!!message.flagged}
                  onClick={async () => {
                    try {
                      await api('mail', { id: message.id, flagged: !message.flagged })
                      hold(undefined)
                      await refresh()
                    } catch (e) {
                      notify((e as Error).message)
                    }
                  }}
                >
                  {message.flagged ? 'Remove flag' : 'Flag message'}
                </button>
                {currentFolder === 'archive' || currentFolder === 'trash' ? (
                  <button className="btn small" onClick={() => void move(message.id, 'inbox')}>
                    Restore
                  </button>
                ) : (
                  <button className="btn small" onClick={() => void move(message.id, 'archive')}>
                    Archive message
                  </button>
                )}
                {currentFolder === 'trash' && (
                  <button
                    className="btn small"
                    onClick={() => {
                      if (confirm('Permanently delete this message and its original from your mailbox?'))
                        void move(message.id, 'purge')
                    }}
                  >
                    Delete forever
                  </button>
                )}
                {currentFolder !== 'trash' && (
                  <button className="btn small" onClick={() => void move(message.id, 'trash')}>
                    Delete message
                  </button>
                )}
              </div>
            )}
            {message.sourceFolders && (
              <div className="work-small" style={{ overflowWrap: 'anywhere' }}>
                {message.sourceRole === 'drafts' ? 'Historical draft · Never sent' : 'Imported'} ·{' '}
                {message.sourceFolders.join(' · ')}
              </div>
            )}
            <h2>{sms ? 'Text message' : message.subject || '(No subject)'}</h2>
            <div className="work-inline">
              <span className="work-inbox-avatar" aria-hidden="true">
                {sms ? <MessageSquare size={15} /> : initials(message.from)}
              </span>
              <div className="work-small work-prewrap">
                <strong>{message.workflow ? 'Workflow · ' + message.workflow : message.from}</strong>
                {message.replyTo && <p className="work-muted">Reply to {message.replyTo}</p>}
                <p className="work-muted">To {message.to}</p>
                {copied.length > 0 && <p className="work-muted">Cc {copied.join(', ')}</p>}
                {hidden.length > 0 && (
                  <p className="work-muted">Bcc {hidden.join(', ')} · Only you can see Bcc recipients.</p>
                )}
                {contact && (
                  <button className="work-text-button" onClick={() => go('Contacts', contact.id)}>
                    View {contact.name} in Contacts
                  </button>
                )}
              </div>
            </div>
            <MailThread
              messages={conversation}
              current={message.id}
              onSelect={(id) => {
                hold(conversation.find((item) => item.id === id))
                setSelected(id)
              }}
            />
            {(message as MailMessage).formatted ? (
              <div
                className="mail-formatted"
                dangerouslySetInnerHTML={{ __html: formatMail(message.body) }}
              />
            ) : original ? (
              <MailReader key={message.id} message={message} opened={full} onOpen={setOpened} />
            ) : (
              <p className="work-inbox-message-body work-prewrap">
                {message.body || 'This message has no plain-text preview.'}
              </p>
            )}
            {message.fileIds.length > 0 && (
              <div className="work-inline work-inline-wrap">
                <Paperclip size={15} aria-label="Attachments" />
                {message.fileIds.map((id, index) => {
                  const file = data.files.find((item) => item.id === id)
                  if (sent && !file && !original)
                    return (
                      <span className="work-small work-muted" key={id}>
                        Attachment unavailable in Files
                      </span>
                    )
                  const label =
                    file?.name ||
                    (message.fileIds.length === 1 ? 'Original email' : 'Attachment ' + (index + 1))
                  return demo ? (
                    <button
                      key={id}
                      className="work-button"
                      onClick={() => {
                        if (!downloadDemoFile(id)) notify('This attachment is unavailable in the demo.')
                      }}
                    >
                      <Download size={14} /> {label}
                    </button>
                  ) : (
                    <a
                      key={id}
                      className="work-button"
                      href={'/api/files/' + encodeURIComponent(id) + '?download=1'}
                      download={file?.name || ''}
                    >
                      <Download size={14} /> {label}
                    </a>
                  )
                })}
              </div>
            )}
            <div className="work-inbox-timeline" aria-label="Message activity">
              <div className="work-inbox-event">
                <Clock3 size={14} aria-hidden="true" />
                <span>{sent ? 'Sent' : 'Received'}</span>
                <time className="work-muted" dateTime={message.createdAt}>
                  {dateLabel(message.createdAt, true)}
                </time>
              </div>
              {!sent && (
                <div className="work-inbox-event">
                  {message.read ? (
                    <CheckCircle2 size={14} aria-hidden="true" />
                  ) : (
                    <Mail size={14} aria-hidden="true" />
                  )}
                  <span>Current status</span>
                  <span className="work-muted">{message.read ? 'Read' : 'Unread'}</span>
                </div>
              )}
            </div>
          </section>
        ) : null}
      </div>
      {connect === 'choose' && (
        <Modal title="Connect accounts" onClose={() => setConnect(undefined)}>
          <div className="inbox-providers">
            {connections.map(([key, description]) => (
              <button key={key} onClick={() => setConnect(key)}>
                {key !== 'twilio' && key !== 'textlink' ? <Mail size={18} /> : <MessageSquare size={18} />}
                <span>
                  <strong>{names[key]}</strong>
                  <small>{description}</small>
                </span>
                <Plus size={16} />
              </button>
            ))}
          </div>
        </Modal>
      )}
      {connect && connect !== 'choose' && (
        <ProviderDialog
          provider={connect}
          me={me}
          demo={demo}
          notify={notify}
          onClose={() => setConnect(undefined)}
          onSaved={() => void reload()}
        />
      )}
      {drafts && (
        <Modal title="Saved drafts" onClose={() => showDrafts(undefined)}>
          <div className="stack">
            {!drafts.length && <p>No saved drafts.</p>}
            {drafts.map((d) => (
              <div className="actions" key={d.draftId}>
                <button
                  className="btn"
                  onClick={() => {
                    showDrafts(undefined)
                    setSendError('')
                    setChosen([])
                    setCompose(d)
                  }}
                >
                  {d.subject || 'Untitled'} · {d.to || 'No recipient'}
                </button>
                <button
                  className="btn small"
                  onClick={async () => {
                    try {
                      await api('mail/drafts', { id: d.draftId, remove: true })
                      await listDrafts()
                    } catch (e) {
                      notify((e as Error).message)
                    }
                  }}
                >
                  Discard
                </button>
              </div>
            ))}
          </div>
        </Modal>
      )}
      {editSignature && (
        <SignatureDialog
          signature={signature.signature}
          available={signature.available}
          demo={demo}
          onSave={signature.save}
          onClose={() => setEditSignature(false)}
        />
      )}
      {compose && (
        <Modal
          title={compose.forward ? 'Forward email' : compose.reply ? 'Reply to message' : 'Compose email'}
          onClose={closeComposer}
        >
          <form className="work-inbox-compose" onSubmit={(event) => void send(event)} aria-busy={sending}>
            {gmailAvailable && (
              <label className="field">
                Send with
                <select
                  aria-label="Send with"
                  disabled={sending}
                  value={gmail ? 'gmail' : 'cloudflare'}
                  onChange={(e) => setCompose({ ...compose, gmail: e.target.value === 'gmail' })}
                >
                  <option value="cloudflare">Cloudflare · my work address</option>
                  <option value="gmail">Gmail · connected workspace account</option>
                </select>
              </label>
            )}
            {gmail && (
              <p className="work-small">
                Sending as the workspace Gmail account. One recipient, plain text only. Replies go to Gmail.
              </p>
            )}
            {!gmail && identities.length > 1 && (
              <label className="field">
                From
                <select
                  disabled={sending}
                  value={compose.from || me.email}
                  onChange={(e) => setCompose({ ...compose, from: e.target.value })}
                >
                  {identities.map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
              </label>
            )}
            {me.email && !gmail && identities.length <= 1 && (
              <p className="work-small">
                <span className="work-muted">From</span> {me.email}
              </p>
            )}
            {!gmail && sendingNotice && (
              <p className="work-small work-muted" role="status">
                {sendingNotice}
              </p>
            )}
            <RecipientInput
              label="To"
              name="to"
              defaultValue={compose.to}
              required
              autoFocus={!compose.reply}
              disabled={sending}
              demo={demo}
              contacts={data.contacts}
            />
            {compose.copies ? (
              <>
                <RecipientInput
                  label="Cc"
                  name="cc"
                  defaultValue={compose.cc}
                  multiple
                  disabled={sending}
                  demo={demo}
                  contacts={data.contacts}
                  hint="Separate addresses with commas. Everyone on the email can see Cc."
                />
                <RecipientInput
                  label="Bcc"
                  name="bcc"
                  defaultValue={compose.bcc}
                  multiple
                  disabled={sending}
                  demo={demo}
                  contacts={data.contacts}
                  hint={`Bcc recipients are hidden from everyone else. Only your Sent copy lists them. Up to ${maxMailRecipients} people per email in total.`}
                />
              </>
            ) : (
              <button
                type="button"
                className="work-text-button mail-copies-toggle"
                disabled={sending}
                onClick={() => setCompose({ ...compose, copies: true })}
              >
                Add Cc or Bcc
              </button>
            )}
            <label className="field">
              <span>Subject</span>
              <input
                name="subject"
                defaultValue={compose.subject}
                maxLength={maxSubjectLength}
                required
                readOnly={sending}
              />
            </label>
            {!gmail && !demo && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={!!compose.formatted}
                    onChange={(e) => {
                      showPreview('')
                      setCompose({ ...compose, formatted: e.target.checked })
                    }}
                  />{' '}
                  Format as HTML
                </label>
                {compose.formatted && (
                  <>
                    <small>
                      Use **bold**, __italic__, # heading or - bullet. A text version is included.
                    </small>
                    <div className="actions">
                      {[
                        ['Bold', '**'],
                        ['Italic', '__'],
                        ['Heading', '# '],
                        ['Bullet', '- '],
                      ].map(([label, mark]) => (
                        <button
                          type="button"
                          key={label}
                          className="btn small"
                          onClick={(e) => {
                            const area = e.currentTarget.form!.elements.namedItem(
                              'body',
                            ) as HTMLTextAreaElement
                            const selection = area.value.slice(area.selectionStart, area.selectionEnd)
                            area.setRangeText(
                              mark + (selection || label) + (mark.endsWith(' ') ? '' : mark),
                              area.selectionStart,
                              area.selectionEnd,
                              'select',
                            )
                            area.focus()
                            showPreview('')
                          }}
                        >
                          {label}
                        </button>
                      ))}
                      <button
                        className="btn small"
                        type="button"
                        onClick={(e) =>
                          showPreview(
                            formatMail(String(new FormData(e.currentTarget.form!).get('body') || '')),
                          )
                        }
                      >
                        Preview HTML
                      </button>
                    </div>
                    {!!preview && (
                      <div
                        className="card inset mail-formatted"
                        dangerouslySetInnerHTML={{ __html: preview }}
                      />
                    )}
                  </>
                )}
              </>
            )}
            {compose.forward && (
              <p className="work-small work-muted">
                {compose.forward.unopened
                  ? 'Forwarding the text preview. Open the full email first to include attachments.'
                  : 'Review the quoted text. Add any attachments you want to share.'}
                {compose.forward.shortened &&
                  ' The quoted message was shortened to leave room for your note.'}
              </p>
            )}
            <label className="field">
              <span>Message</span>
              <textarea
                name="body"
                onInput={() => showPreview('')}
                defaultValue={compose.body}
                rows={7}
                maxLength={maxBodyLength}
                required
                autoFocus={compose.reply}
                readOnly={sending}
                // Start typing above the signature and any quoted message.
                onFocus={(event) => {
                  const field = event.currentTarget
                  if (field.dataset.placed || !compose.body.startsWith('\n')) return
                  field.dataset.placed = '1'
                  field.setSelectionRange(0, 0)
                  field.scrollTop = 0
                }}
              />
            </label>
            {canAttach ? (
              <MailAttachments
                files={data.files}
                originals={compose.forward?.files ?? []}
                chosen={chosen}
                disabled={sending}
                demo={demo}
                onChange={(next) => {
                  const error = attachmentError(next)
                  setSendError(error)
                  setChosen(next)
                }}
              />
            ) : (
              <p className="work-small work-muted">Ask an admin for Files access to send attachments.</p>
            )}
            {sendError && (
              <p className="work-error" role="alert">
                {sendError}
              </p>
            )}
            <div className="modal-actions">
              {!demo && (
                <button
                  type="button"
                  className="btn"
                  disabled={sending}
                  onClick={(e) => void saveDraft(e.currentTarget.form!)}
                >
                  Save draft
                </button>
              )}
              <button className="btn" type="button" disabled={sending} onClick={closeComposer}>
                Cancel
              </button>
              <button
                className="btn primary"
                type="submit"
                disabled={sending || !canSend || !!attachmentError(chosen)}
              >
                <Send size={15} /> {sending ? 'Sending…' : demo ? 'Save sample message' : 'Send email'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
