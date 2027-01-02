import CampaignButton from '../CampaignButton'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FilePenLine,
  ListFilter,
  Mails,
  Menu,
  Star,
  Trash2,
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
import { api, Modal } from '../ui'
import { names, type Provider } from '../providers'
import { ProviderDialog } from '../ProviderDialog'
import { downloadDemoFile } from './Files'
import { avatarTone, useReadingView } from './MailReadingView'
import { MailReader, MailText, type OpenEmail } from './MailReader'
import { MailAttachments, attachmentError, storeMailFiles, type MailFile } from './MailAttachments'
import { RecipientInput, useContactMatch } from './MailRecipients'
import { SignatureDialog, useSignature } from './MailSignature'
import { MailEditor } from './MailEditor'
import { MailThread, useConversation } from './MailThread'
import {
  bareAddress,
  checkRecipients,
  conversations,
  maxMailRecipients,
  replyAllRecipients,
  signatureBlock,
  signatureDelimiter,
  splitAddresses,
  type MailMessage,
} from '../mail-compose'
import './work.css'
import './inbox.css'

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
  ['cloudflare', 'Send workspace email from a verified domain. Set up Email Routing to receive mail.'],
  ['google', 'Authorize Gmail API for admin emails and workflows. Send-only access, no mailbox import.'],
  ['gmail', 'Use an eligible Gmail app password for admin emails and workflows.'],
  ['resend', 'Send workflow emails from a verified domain.'],
  ['twilio', 'Send workflow texts. Route incoming texts to one member with a signed webhook.'],
  ['textlink', 'Send workflow texts from a connected device.'],
] as const
import { formatMail } from '../mail-format'
import { MailDevice } from './MailDevice'
import { MailSyncButton, mailSyncNames, useMailSync } from './MailSync'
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
  const [scope, setScope] = useState<MailScope>(openId ? 'messages' : 'all')
  const [channel, setChannel] = useState<Channel>('all')
  const [connect, setConnect] = useState<Provider | 'choose'>()
  const [search, setSearch] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [drafts, showDrafts] = useState<ComposeDraft[]>()
  const [preview, showPreview] = useState('')
  const [compose, setCompose] = useState<ComposeDraft | null>(null)
  const [minimized, minimize] = useState(false)
  const [composerSource, setComposerSource] = useState('')
  const [lastReply, setLastReply] = useState('')
  const readingView = useReadingView()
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
  const composeBody = useRef<HTMLTextAreaElement>(null)
  const [identities, setIdentities] = useState<string[]>([])
  useEffect(() => {
    if (!demo)
      void api<{ addresses: string[] }>('mail/identities')
        .then((x) => setIdentities(x.addresses ?? []))
        .catch(() => {})
  }, [demo, me.id])
  const [editSignature, setEditSignature] = useState(false)
  const mailSync = useMailSync(!demo, me.id, notify)
  // Reply all must not copy the member's own synced mailboxes.
  const ownAddresses = [...identities, ...(mailSync.status?.accounts ?? []).map((account) => account.address)]

  async function saveSignature(text: string) {
    const saved = await signature.save(text)
    const field = composeBody.current
    if (!field) return
    // Only replace a matching footer in our own note. Leave forwarded text
    // and any signature the author edited by hand untouched.
    const quote = field.value.indexOf('\n\n---------- Forwarded message ----------')
    const end = quote < 0 ? field.value.length : quote
    const note = field.value.slice(0, end)
    const old = signatureBlock(signature.signature)
    const next = signatureBlock(saved)
    const start = old && note.endsWith(old) ? end - old.length : end
    if (start === end && note.includes('\n' + signatureDelimiter + '\n')) {
      notify('Signature saved. Your edited footer in this draft was kept.')
      return
    }
    if (field.value.length - (end - start) + next.length > maxBodyLength) {
      notify('Signature saved. This message is too long to include it.')
      return
    }
    field.setRangeText(next, start, end, 'preserve')
    showPreview('')
  }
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
    matches.find((item) => item.id === selected) ?? (held && held.id === selected ? held : undefined)
  const conversation = useConversation(message, mailbox, demo, data)
  const currentFolder = message?.mailFolder ?? scope
  const sent = message?.direction === 'sent'
  const sms = message?.channel === 'sms'
  const original = !demo && !sms && message?.fileIds.includes(message.id)
  const full = original && opened?.id === message?.id ? opened : undefined
  const address = sent ? message?.to : message?.from
  const contact = useContactMatch(!sms && address ? bareAddress(address) : undefined, demo, data.contacts)
  const copied = sent ? ((message as MailMessage | undefined)?.cc ?? []) : (full?.cc ?? [])
  const hidden = sent ? ((message as MailMessage | undefined)?.bcc ?? []) : []
  const everyone =
    message && !sms && !message.workflow
      ? replyAllRecipients(message, me.email, full ? [...full.to, ...full.cc] : [], ownAddresses)
      : undefined
  const canReplyAll = Boolean(everyone?.cc.length)
  const syncedFrom = message?.sourceFolders && mailSyncNames[message.provider ?? '']
  const provider = syncedFrom
    ? syncedFrom
    : message?.provider === 'gmail'
      ? 'Gmail'
      : message?.provider && names[message.provider as Provider]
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

  const [folderOpen, setFolderOpen] = useState(false)
  const listRef = useRef<HTMLElement>(null)
  const readerRef = useRef<HTMLElement>(null)
  const lastRow = useRef<HTMLButtonElement | null>(null)
  const openedId = useRef('')
  const [savingId, setSavingId] = useState('')
  const currentIndex = threads.findIndex((thread) => thread.messages.some((item) => item.id === message?.id))
  const writing = !!compose && !minimized
  const inline = !!message && composerSource === message.id
  const viewing = !!message || writing
  function resumeDraft() {
    minimize(false)
    requestAnimationFrame(() => composeBody.current?.focus())
  }

  function choose(item: Message) {
    if (compose) minimize(true)
    hold(item)
    setSelected(item.id)
  }
  function backToList() {
    if (compose) minimize(true)
    hold(undefined)
    setSelected('')
    requestAnimationFrame(() => lastRow.current?.focus({ preventScroll: true }))
  }
  useEffect(() => {
    if (!message) {
      openedId.current = ''
      return
    }
    if (openedId.current === message.id) return
    openedId.current = message.id
    setLastReply('')
    if (readerRef.current) readerRef.current.scrollTop = 0
    readerRef.current?.focus({ preventScroll: true })
    if (!message.read && !sent && !message.workflow) void mark(message, true)
  }, [message?.id])
  useEffect(() => {
    if (!viewing || writing) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) backToList()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [viewing, writing])
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [scope, channel, search, before, sourceLabel])

  async function mark(item: Message, read: boolean) {
    setSavingId(item.id)
    try {
      if (!demo) {
        await api('mail', { id: item.id, read })
        setPage((prev) => ({
          ...prev,
          messages: prev.messages.map((entry) => (entry.id === item.id ? { ...entry, read } : entry)),
        }))
        await refresh()
      } else {
        await save({
          messages: data.messages.map((entry) => (entry.id === item.id ? { ...entry, read } : entry)),
        })
      }
      hold((current) => (current?.id === item.id ? { ...current, read } : current))
      if (!read && openedId.current === item.id) backToList()
    } catch (e) {
      notify((e as Error).message)
    } finally {
      setSavingId((current) => (current === item.id ? '' : current))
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
    if (compose) minimize(true)
    // Never offer actions on the previous folder while the new one loads.
    if (!demo) {
      setPage((prev) => ({ ...prev, messages: [], next: null }))
      load(true)
    }
    cursor([])
    hold(undefined)
    setScope(next)
    setSelected('')
  }

  function openComposer(source?: Message, mode: 'reply' | 'replyAll' | 'forward' = 'reply') {
    if (compose) {
      notify('Finish your open draft or save it before starting another message.')
      resumeDraft()
      return
    }
    setComposerSource(source?.id || '')
    minimize(false)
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
        ? replyAllRecipients(source, me.email, opened ? [...opened.to, ...opened.cc] : [], ownAddresses)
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
    if (compose) {
      notify('Finish your open draft or save it before opening another draft.')
      resumeDraft()
      return
    }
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
    setComposerSource('')
    minimize(false)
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
    if (compose?.reply && inline && openedId.current === composerSource) {
      setLastReply(composerSource)
    } else {
      setChannel('email')
      setSearch('')
      filter('sent')
    }
    notify(demo ? 'Sample message saved in Sent' : 'Cloudflare accepted your message for delivery')
    if (!demo) {
      try {
        await refresh()
      } catch {
        notify('Email sent. Refresh Inbox to see it in Sent.')
      }
    }
  }

  const folderName = {
    all: 'Inbox',
    messages: 'Inbox & sent',
    unread: 'Inbox',
    read: 'Inbox',
    sent: 'Sent',
    flagged: 'Starred',
    archive: 'Archive',
    trash: 'Trash',
    source: sourceLabel,
    drafts: 'Historical drafts',
    junk: 'Junk',
  }[scope]
  const inInbox = ['all', 'unread', 'read'].includes(scope)
  const folders = (
    <div className="mail-folders">
      <button
        className="btn primary mail-compose-button"
        onClick={() => {
          setFolderOpen(false)
          openComposer()
        }}
      >
        <PencilLine size={16} />
        Compose
      </button>
      <CampaignButton me={me} demo={demo} />
      <div className="mail-menu-group" aria-label="Mail folders" role="group">
        {(
          [
            ['all', 'Inbox', InboxIcon],
            ['flagged', 'Starred', Star],
            ['sent', 'Sent', Send],
            ['draft', 'Drafts', FilePenLine],
            ['archive', 'Archive', Archive],
            ['trash', 'Trash', Trash2],
            ['messages', 'Inbox & sent', Mails],
          ] as const
        ).map(([id, label, Icon]) =>
          demo && !['all', 'sent', 'messages'].includes(id) ? null : (
            <button
              key={id}
              aria-label={id === 'all' ? 'Inbox folder' + (unread ? ', ' + unread + ' unread' : '') : label}
              aria-pressed={id === 'all' ? inInbox : id === scope}
              onClick={() => {
                setFolderOpen(false)
                if (id === 'draft') void listDrafts()
                else filter(id)
              }}
            >
              <Icon size={16} />
              {label}
              {id === 'all' && unread > 0 && (
                <span className="mail-unread" title={unread + ' unread'}>
                  {unread}
                </span>
              )}
            </button>
          ),
        )}
      </div>
      {!demo && sourceLabels.length > 0 && (
        <label className="mail-imported">
          Imported mail
          <select
            style={{ minWidth: 0, maxWidth: '100%' }}
            aria-label="Imported mail"
            value={
              scope === 'source' ? 'path:' + sourceLabel : scope === 'drafts' || scope === 'junk' ? scope : ''
            }
            onChange={(event) => {
              setFolderOpen(false)
              const v = event.target.value
              if (v.startsWith('path:')) {
                setSourceLabel(v.slice(5))
                filter('source')
              } else filter(v === 'junk' || v === 'drafts' ? v : 'all')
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

      <div className="mail-menu-group mail-settings">
        {me.role === 'admin' && (
          <button
            onClick={() => {
              setFolderOpen(false)
              setConnect('choose')
            }}
          >
            <Plus size={16} />
            Connect accounts
          </button>
        )}
        {!demo && (
          <MailSyncButton sync={mailSync} admin={me.role === 'admin'} notify={notify} onSynced={refresh} />
        )}
        {!demo && <MailDevice />}
        <button
          disabled={!signature.loaded}
          onClick={() => {
            setFolderOpen(false)
            setEditSignature(true)
          }}
        >
          <Signature size={16} />
          Email signature
        </button>
      </div>
    </div>
  )

  return (
    <div className={'work-page inbox-page' + (viewing ? ' mail-reading' : '')}>
      {compose && minimized && (
        <button type="button" className="btn primary mail-resume" onClick={resumeDraft}>
          <PencilLine size={15} />
          Resume draft
        </button>
      )}
      <aside className="mail-sidebar" aria-label="Mailbox">
        {!folderOpen && folders}
      </aside>
      {folderOpen && (
        <Modal title="Mail folders" onClose={() => setFolderOpen(false)}>
          {folders}
        </Modal>
      )}
      <div className="mail-index">
        <div className="mail-list-head">
          <div className="mail-topline">
            <button
              className="mail-tool mail-folders-button"
              aria-label="Mail folders"
              title="Mail folders"
              onClick={() => setFolderOpen(true)}
            >
              <Menu size={19} />
            </button>
            <h1 className="work-truncate">{folderName}</h1>
            {(scope === 'unread' || scope === 'read') && (
              <button className="mail-filter-label" aria-label="Clear filter" onClick={() => filter('all')}>
                {scope === 'read' ? 'Read' : 'Unread'} ×
              </button>
            )}
            {inInbox && unread > 0 && (
              <span className="mail-unread mail-narrow-count" aria-label={unread + ' unread'}>
                {unread}
              </span>
            )}
            <button
              className="mail-tool"
              aria-label="Refresh"
              title="Refresh"
              disabled={refreshing}
              onClick={() => void reload()}
            >
              <RefreshCw size={16} />
            </button>
            <button
              className="mail-tool mail-write"
              aria-label="Compose"
              title="Compose"
              onClick={() => openComposer()}
            >
              <PencilLine size={18} />
            </button>
          </div>
          <div className="mail-find">
            <label className="work-search">
              <Search size={15} aria-hidden="true" />
              <input
                maxLength={200}
                placeholder="Search messages"
                aria-label="Search messages"
                value={search}
                onChange={(event) => {
                  cursor([])
                  if (compose) minimize(true)
                  setSearch(event.target.value)
                  setSelected('')
                }}
                type="search"
              />
            </label>

            {inInbox && (
              <label className="mail-filter" title="Filter inbox" data-filtered={scope !== 'all'}>
                <ListFilter size={17} />
                <select
                  aria-label="Filter inbox"
                  value={scope}
                  onChange={(e) => filter(e.target.value as MailScope)}
                >
                  <option value="all">All</option>
                  <option value="unread">Unread</option>
                  <option value="read">Read</option>
                </select>
              </label>
            )}
          </div>
          <div className="inbox-channels" role="group" aria-label="Inboxes">
            {channels.map(([value, label, Icon]) => (
              <button
                key={value}
                aria-pressed={channel === value}
                onClick={() => {
                  setChannel(value)
                  filter(scope)
                }}
              >
                <Icon size={14} />
                {label}
              </button>
            ))}
          </div>
        </div>
        {loadError && (
          <p className="work-error" role="alert">
            {loadError}
          </p>
        )}
        <section ref={listRef} className="work-inbox-list" aria-label="Messages" aria-busy={reading}>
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
                  data-unread={thread.unread > 0}
                  onClick={(e) => {
                    lastRow.current = e.currentTarget
                    choose(item)
                  }}
                >
                  <span
                    className="work-inbox-avatar"
                    data-tone={avatarTone(address)}
                    data-channel={item.channel || 'email'}
                    role="img"
                    aria-label={item.channel === 'sms' ? 'Text' : 'Email'}
                  >
                    {item.channel === 'sms' ? <MessageSquare size={15} /> : initials(address)}
                  </span>
                  <span className="work-inbox-summary">
                    <strong className="work-truncate" title={address}>
                      {item.flagged && (
                        <Star size={13} className="mail-row-star" aria-label="Starred" fill="currentColor" />
                      )}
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
                        : 'No ' + (scope === 'flagged' ? 'starred' : scope) + ' messages'}
                </strong>
                <p>
                  {query
                    ? 'Try another address, number, subject, or keyword.'
                    : scope === 'messages' || scope === 'all'
                      ? channel === 'sms'
                        ? receiving
                          ? 'Texts sent to your Twilio number will appear here.'
                          : 'Connect a Twilio number to receive texts here.'
                        : channel === 'email'
                          ? 'Email sent to ' + me.email + ' appears here once mail routing is set up.'
                          : 'Email and texts appear here when routed to your inbox.'
                      : scope === 'sent'
                        ? 'Messages you send from this workspace will appear here.'
                        : 'Select Inbox to see your messages.'}
                </p>
                {!query && (scope === 'messages' || scope === 'all') && me.role === 'admin' && (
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

        {!demo && (before.length > 0 || page.next !== null) && (
          <div className="mail-pages">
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
      </div>
      <section
        ref={readerRef}
        className="work-inbox-message"
        hidden={!viewing}
        aria-label="Message"
        tabIndex={-1}
      >
        {message && (!writing || inline) && (
          <div key={message.id} className="mail-letter">
            <div className="mail-actionbar">
              <button
                className="mail-tool mail-back"
                aria-label="Back to messages"
                title="Back to messages"
                onClick={backToList}
              >
                <ArrowLeft />
              </button>
              {!demo && !message.workflow && (
                <>
                  {currentFolder === 'archive' || currentFolder === 'trash' ? (
                    <button
                      className="mail-tool"
                      title="Restore"
                      aria-label="Restore"
                      onClick={() => void move(message.id, 'inbox')}
                    >
                      <ArchiveRestore />
                    </button>
                  ) : (
                    <button
                      className="mail-tool"
                      title="Archive message"
                      aria-label="Archive message"
                      onClick={() => void move(message.id, 'archive')}
                    >
                      <Archive />
                    </button>
                  )}
                  {currentFolder === 'trash' ? (
                    <button
                      className="mail-tool"
                      title="Delete forever"
                      aria-label="Delete forever"
                      onClick={() => {
                        if (confirm('Permanently delete this message and its original from your mailbox?'))
                          void move(message.id, 'purge')
                      }}
                    >
                      <Trash2 />
                    </button>
                  ) : (
                    <button
                      className="mail-tool"
                      title="Delete message"
                      aria-label="Delete message"
                      onClick={() => void move(message.id, 'trash')}
                    >
                      <Trash2 />
                    </button>
                  )}
                </>
              )}
              {!sent && !message.workflow && (
                <button
                  className="mail-tool"
                  disabled={savingId === message.id}
                  title={message.read ? 'Mark unread' : 'Mark read'}
                  aria-label={message.read ? 'Mark unread' : 'Mark read'}
                  onClick={() => void mark(message, !message.read)}
                >
                  {message.read ? <Mail /> : <MailOpen />}
                </button>
              )}
              <span className="mail-spacer" />
              {!sms && !sent && (
                <button
                  className="mail-tool"
                  title="Reply"
                  aria-label="Reply"
                  onClick={() => openComposer(message)}
                >
                  <Reply />
                  <span>Reply</span>
                </button>
              )}
              {canReplyAll && (
                <button
                  className="mail-tool"
                  title="Reply all"
                  aria-label="Reply all"
                  onClick={() => openComposer(message, 'replyAll')}
                >
                  <ReplyAll />
                  <span>Reply all</span>
                </button>
              )}
              {!sms && (
                <button
                  className="mail-tool"
                  title="Forward"
                  aria-label="Forward"
                  onClick={() => openComposer(message, 'forward')}
                >
                  <Forward />
                  <span>Forward</span>
                </button>
              )}
              {currentIndex >= 0 && threads.length > 1 && (
                <div className="mail-steppers">
                  <button
                    className="mail-tool"
                    title="Previous conversation"
                    aria-label="Previous conversation"
                    disabled={!currentIndex}
                    onClick={() => choose(threads[currentIndex - 1].latest)}
                  >
                    <ChevronLeft />
                  </button>
                  <button
                    className="mail-tool"
                    title="Next conversation"
                    aria-label="Next conversation"
                    disabled={currentIndex === threads.length - 1}
                    onClick={() => choose(threads[currentIndex + 1].latest)}
                  >
                    <ChevronRight />
                  </button>
                </div>
              )}
            </div>
            <div className="mail-content" data-wide={readingView.wide}>
              <div className="mail-subject">
                <h2 title={sms ? undefined : message.subject}>
                  {sms ? 'Text message' : message.subject || '(No subject)'}
                </h2>
                {readingView.controls}
                {!demo && !message.workflow && (
                  <button
                    className="mail-tool mail-star"
                    aria-pressed={!!message.flagged}
                    aria-label={message.flagged ? 'Remove star' : 'Star message'}
                    title={message.flagged ? 'Remove star' : 'Star message'}
                    onClick={async () => {
                      try {
                        await api('mail', { id: message.id, flagged: !message.flagged })
                        hold((current) =>
                          current?.id === message.id ? { ...current, flagged: !message.flagged } : current,
                        )
                        await refresh()
                      } catch (e) {
                        notify((e as Error).message)
                      }
                    }}
                  >
                    <Star fill={message.flagged ? 'currentColor' : 'none'} />
                  </button>
                )}
              </div>
              <section className="mail-reading-card" data-background={readingView.background}>
                <div className="mail-sender">
                  <span className="work-inbox-avatar" data-tone={avatarTone(message.from)} aria-hidden="true">
                    {sms ? <MessageSquare size={15} /> : initials(message.from)}
                  </span>
                  <strong className="work-truncate" title={message.from}>
                    {message.workflow ? (
                      'Workflow · ' + message.workflow
                    ) : full?.senderName &&
                      full.senderAddress?.toLowerCase() === message.from.toLowerCase() ? (
                      <>
                        <bdi>{full.senderName}</bdi> <small>{message.from}</small>
                      </>
                    ) : (
                      message.from
                    )}
                  </strong>
                  <time dateTime={message.createdAt} title={dateLabel(message.createdAt, true)}>
                    {dateLabel(message.createdAt, true)}
                  </time>
                  <details className="mail-addresses">
                    <summary>
                      <span className="work-truncate">To {message.to}</span>
                      <ChevronDown size={14} />
                    </summary>
                    <div>
                      {!sms && message.subject && <p>Subject {message.subject}</p>}
                      <p>From {message.from}</p>
                      {message.replyTo && <p>Reply to {message.replyTo}</p>}
                      <p>To {full?.to.length ? full.to.join(', ') : message.to}</p>
                      {copied.length > 0 && <p>Cc {copied.join(', ')}</p>}
                      {hidden.length > 0 && <p>Bcc {hidden.join(', ')} · Only you can see Bcc recipients.</p>}
                      <p>
                        {sent ? 'Sent' : 'Received'} {dateLabel(message.createdAt, true)}
                        {provider ? ' · ' + provider : ''}
                      </p>
                      {contact && (
                        <button className="work-text-button" onClick={() => go('Contacts', contact.id)}>
                          View {contact.name} in Contacts
                        </button>
                      )}
                    </div>
                  </details>
                </div>
                {message.sourceRole === 'drafts' && (
                  <p className="work-small work-muted">Historical draft · Never sent</p>
                )}
                {(message as MailMessage).formatted ? (
                  <div
                    className="mail-formatted"
                    dangerouslySetInnerHTML={{ __html: formatMail(message.body) }}
                  />
                ) : original ? (
                  <MailReader key={message.id} message={message} opened={full} onOpen={setOpened} />
                ) : (
                  <MailText text={message.body || 'This message has no plain-text preview.'} />
                )}
              </section>
              {message.fileIds.length > 0 && (
                <div className="work-inline work-inline-wrap">
                  {message.fileIds.some((id) => id !== message.id) && (
                    <Paperclip size={15} aria-label="Attachments" />
                  )}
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
                        className={id === message.id ? 'mail-original' : 'work-button'}
                        href={'/api/files/' + encodeURIComponent(id) + '?download=1'}
                        download={file?.name || ''}
                      >
                        <Download size={14} /> {label}
                      </a>
                    )
                  })}
                </div>
              )}

              {message.sourceFolders && (
                <p className="work-small work-muted">
                  {syncedFrom ? 'Synced' : 'Imported'} · {message.sourceFolders.join(' · ')}
                </p>
              )}
              <MailThread
                key={lastReply}
                expanded={lastReply === message.id}
                messages={conversation}
                current={message.id}
                onSelect={(id) => {
                  const item = conversation.find((item) => item.id === id)
                  if (item) choose(item)
                }}
              />
            </div>
          </div>
        )}
        {compose && (
          <MailEditor
            minimized={minimized}
            onMinimize={() => minimize(true)}
            inline={inline}
            title={compose.forward ? 'Forward email' : compose.reply ? 'Reply to message' : 'Compose email'}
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
              {!gmail && compose.reply && syncedFrom && inline && (
                <p className="work-small" role="note">
                  This goes from {compose.from || me.email}, not from your {syncedFrom} account.
                </p>
              )}
              {!gmail && sendingNotice && (
                <p className="work-small work-muted" role="status">
                  {sendingNotice}
                </p>
              )}
              <details
                className={
                  compose.reply ? 'mail-editor-addresses mail-reply-addresses' : 'mail-editor-addresses'
                }
                open={!compose.reply || compose.copies}
                onToggle={(e) => {
                  if (e.currentTarget.open || !compose.reply) return
                  const form = e.currentTarget.closest('form')
                  if (!form) return
                  const fields = new FormData(form)
                  setCompose(
                    (current) =>
                      current && {
                        ...current,
                        to: String(fields.get('to') || ''),
                        cc: String(fields.get('cc') || ''),
                        bcc: String(fields.get('bcc') || ''),
                      },
                  )
                }}
                onInvalidCapture={(e) => {
                  e.currentTarget.open = true
                }}
              >
                <summary>
                  <span>
                    To {compose.to}
                    {compose.cc && ' · Cc ' + compose.cc}
                    {compose.bcc && ' · Bcc ' + compose.bcc}
                  </span>
                  <ChevronDown size={15} />
                </summary>
                <div className="mail-address-fields">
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
                </div>
              </details>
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
              <div className="field">
                <div className="mail-body-label">
                  <label htmlFor="mail-compose-body">Message</label>
                  <button
                    type="button"
                    className="mail-tool"
                    disabled={sending || !signature.loaded}
                    onClick={() => setEditSignature(true)}
                  >
                    <Signature size={15} />
                    {signature.signature ? 'Edit signature' : 'Add signature'}
                  </button>
                </div>
                <textarea
                  id="mail-compose-body"
                  ref={composeBody}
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
              </div>
              {canAttach ? (
                <MailAttachments
                  files={data.files.filter((file) => file.shared || file.ownerId === me.id)}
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
          </MailEditor>
        )}
      </section>
      {!viewing && (
        <section className="mail-idle">
          <MailOpen size={31} strokeWidth={1.35} />
          <h2>Select a conversation</h2>
          <p>{me.email}</p>
        </section>
      )}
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
          onSave={saveSignature}
          onClose={() => setEditSignature(false)}
        />
      )}
    </div>
  )
}
