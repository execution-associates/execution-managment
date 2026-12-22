import { createElement, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Download, MailOpen } from 'lucide-react'
import { attachmentName } from '../mail-attachments'
import { sessionFetch } from '../ui'
import type { Message } from '../model'
import './mail.css'

const allowed = new Set(
  'p div h1 h2 h3 h4 h5 h6 i em strong b s u small sub sup code pre blockquote ul ol li table thead tbody tfoot tr td th caption'.split(
    ' ',
  ),
)
const discard = new Set(
  'script style title noscript template iframe embed object video audio input select textarea button'.split(
    ' ',
  ),
)

// Parse in an inert template. No sender node or attribute is mounted into the app.
// Rebuild only formatting, text and explicit web links. Images never make a request.
function formattedMail(html: string): ReactNode {
  if (html.length > 512 * 1024) return null
  const template = document.createElement('template')
  template.innerHTML = html
  let count = 0
  function walk(parent: Node, depth: number): ReactNode[] {
    if (depth > 48) throw new Error('Deep HTML')
    const children: ReactNode[] = []
    for (const node of parent.childNodes) {
      const key = ++count
      if (key > 10000) throw new Error('Large HTML')
      if (node.nodeType === Node.TEXT_NODE) {
        children.push(node.textContent)
        continue
      }
      if (!(node instanceof Element) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue
      const tag = node.localName
      if (discard.has(tag)) continue
      if (tag === 'img') {
        const alt = node.getAttribute('alt')
        if (alt) children.push('[' + alt + ']')
        continue
      }
      if (tag === 'br' || tag === 'hr') {
        children.push(createElement(tag, { key }))
        continue
      }
      const inner = walk(node, depth + 1)
      if (tag === 'a') {
        const href = node.getAttribute('href') ?? ''
        const url = URL.canParse(href) ? new URL(href) : null
        if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
          children.push(
            <a key={key} href={url.href} target="_blank" rel="noopener noreferrer">
              {inner} <small>({url.host})</small>
            </a>,
          )
          continue
        }
      }
      children.push(allowed.has(tag) ? createElement(tag, { key }, inner) : inner)
    }
    return children
  }
  try {
    return walk(template.content, 0)
  } catch {
    return null
  }
}

async function readEmail(id: string, signal: AbortSignal) {
  const response = await sessionFetch('/api/files/' + encodeURIComponent(id) + '?download=1', { signal })
  if (!response.ok) throw new Error('Original email unavailable.')
  const { default: PostalMime } = await import('postal-mime')
  const parsed = await PostalMime.parse(await response.arrayBuffer(), {
    maxNestingDepth: 20,
    maxPartCount: 200,
    maxHeadersSize: 128 * 1024,
    forceRfc822Attachments: true,
    attachmentEncoding: 'arraybuffer',
  })
  const files = parsed.attachments.map((attachment, i) => {
    if (!(attachment.content instanceof ArrayBuffer)) throw new Error('Unexpected attachment encoding.')
    return new File([attachment.content], attachmentName(attachment.filename || 'attachment-' + (i + 1)), {
      type: 'application/octet-stream',
    })
  })
  return {
    id,
    html: parsed.html,
    text: parsed.text,
    files,
    to: addresses(parsed.to),
    cc: addresses(parsed.cc),
  }
}

type ParsedAddress = { address?: string; group?: ParsedAddress[] }

// Visible recipients of the original, for Reply all and forward quotes. Groups are flattened.
function addresses(list: ParsedAddress[] | undefined, depth = 0): string[] {
  if (!list || depth > 2) return []
  return list
    .flatMap((item) => (item.group ? addresses(item.group, depth + 1) : item.address ? [item.address] : []))
    .filter((item) => item.length <= 254)
    .slice(0, 100)
}

export type OpenEmail = Awaited<ReturnType<typeof readEmail>>

function download(file: File) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(file)
  link.href = url
  link.download = file.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export function MailText({ text }: { text: string }) {
  // Keep interleaved replies and short excerpts visible. Collapse only a
  // trailing reply attribution followed entirely by quoted lines.
  const marker = text.search(/\r?\nOn [^\r\n]{1,500} wrote:\r?\n>/i)
  const quoted =
    marker > 0 &&
    text.slice(0, marker).trim() &&
    text
      .slice(marker)
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .every((line) => !line.trim() || line.startsWith('>'))
  return (
    <>
      <p className="work-inbox-message-body work-prewrap">
        {quoted ? text.slice(0, marker).trimEnd() : text}
      </p>
      {quoted && (
        <details className="mail-quote">
          <summary>Quoted text</summary>
          <p>{text.slice(marker).trim()}</p>
        </details>
      )}
    </>
  )
}

export function MailReader({
  message,
  opened,
  onOpen,
}: {
  message: Message
  opened?: OpenEmail
  onOpen: (mail: OpenEmail) => void
}) {
  const [loading, setLoading] = useState(!opened)
  const [failed, setFailed] = useState(false)
  const [plain, setPlain] = useState(false)
  const formatted = useMemo(() => opened?.html && formattedMail(opened.html), [opened])
  useEffect(() => {
    if (!loading) return
    const controller = new AbortController()
    const { signal } = controller
    void readEmail(message.id, signal)
      .then((mail) => {
        if (!signal.aborted) onOpen(mail)
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true)
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [loading, message.id, onOpen])
  return (
    <>
      {formatted && !plain ? (
        <div className="work-inbox-message-body mail-formatted">{formatted}</div>
      ) : (
        <MailText text={opened?.text?.slice(0, 512 * 1024) || message.body || 'No text body.'} />
      )}
      {(opened?.text?.length ?? 0) > 512 * 1024 && (!formatted || plain) && (
        <span className="work-small work-muted">Text shortened. Download the original for the rest.</span>
      )}
      {loading && (
        <span role="status" className="work-small work-muted">
          Loading email…
        </span>
      )}
      {(failed || formatted || opened?.html) && (
        <div className="work-inline work-inline-wrap">
          {failed && (
            <>
              <span role="alert" className="work-error">
                Showing the preview. The original could not be opened.
              </span>
              <button
                className="work-button"
                onClick={() => {
                  setFailed(false)
                  setLoading(true)
                }}
              >
                <MailOpen size={14} />
                Retry
              </button>
            </>
          )}
          {formatted && (
            <button className="work-button" onClick={() => setPlain(!plain)}>
              {plain ? 'Show HTML' : 'Show plain text'}
            </button>
          )}
          {formatted && !plain && <span className="work-muted work-small">Remote images blocked</span>}
          {opened?.html && !formatted && (
            <span className="work-small work-muted">Complex HTML displayed as text.</span>
          )}
        </div>
      )}
      {!!opened?.files.length && (
        <div className="work-inline work-inline-wrap">
          {opened.files.map((file, index) => (
            <button key={index} className="work-button" onClick={() => download(file)}>
              <Download size={14} /> {file.name} · {Math.ceil(file.size / 1024)} KiB
            </button>
          ))}
        </div>
      )}
    </>
  )
}
