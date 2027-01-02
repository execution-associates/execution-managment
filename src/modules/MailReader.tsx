import { createElement, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Download, MailOpen } from 'lucide-react'
import { htmlText } from '../mail-plain-text'
import { attachmentName } from '../mail-attachments'
import { sessionFetch } from '../ui'
import type { Message } from '../model'
import './mail.css'

const allowed = new Set(
  'p div span section article h1 h2 h3 h4 h5 h6 i em strong b s u small sub sup code pre blockquote ul ol li table thead tbody tfoot tr td th caption'.split(
    ' ',
  ),
)
const discard = new Set(
  'script style title noscript template iframe embed object video audio input select textarea button'.split(
    ' ',
  ),
)

// Parse in an inert template. No sender node or attribute is mounted into the app.
// Only local raster attachments can supply images. Never load a sender URL.
function formattedMail(html: string, images: OpenEmail['images']) {
  if (html.length > 512 * 1024) return null
  const template = document.createElement('template')
  template.innerHTML = html
  let count = 0
  let remote = false
  const used = new Set<Blob>()
  const inline = new Map(images.flatMap((image) => (image?.cid ? [[image.cid, image.blob] as const] : [])))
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
        const src = node.getAttribute('src') || ''
        const blob = /^cid:/i.test(src) && inline.get(src.slice(4))
        if (blob) {
          used.add(blob)
          children.push(<LocalImage key={key} blob={blob} alt={alt || 'Embedded image'} />)
        } else {
          if (/^(https?:)?\/\//i.test(src)) remote = true
          if (alt) children.push('[' + alt + ']')
        }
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
            <a key={key} href={url.href} title={url.host} target="_blank" rel="noopener noreferrer">
              {inner}
              {/(https?:\/\/|www\.|\w+\.\w{2,})/i.test(node.textContent?.slice(0, 512) || '') && (
                <small> ({url.host})</small>
              )}
            </a>,
          )
          continue
        }
      }
      // Only fold a trailing quoted reply, never an interleaved response.
      if (
        ((tag === 'blockquote' && node.getAttribute('type') === 'cite') ||
          node.classList.contains('gmail_quote') ||
          node.classList.contains('yahoo_quoted')) &&
        !node.parentElement?.closest('blockquote,.gmail_quote,.yahoo_quoted') &&
        !node.nextElementSibling &&
        !node.nextSibling?.textContent?.trim() &&
        children.length &&
        (node.parentNode?.textContent?.trim().length || 0) > (node.textContent?.trim().length || 0)
      ) {
        children.push(
          <details key={key} data-history="">
            <summary>Earlier messages</summary>
            <blockquote>{inner}</blockquote>
          </details>,
        )
        continue
      }
      if (tag === 'table' && node.getAttribute('role') === 'presentation') {
        children.push(
          <table key={key} role="presentation">
            {inner}
          </table>,
        )
        continue
      }
      children.push(allowed.has(tag) ? createElement(tag, { key }, inner) : inner)
    }
    return children
  }
  try {
    const body = walk(template.content, 0)
    return body.length ? { body, remote, used } : null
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
  const images = parsed.attachments.map((attachment) => {
    const type = attachment.mimeType.toLowerCase()
    if (!(attachment.content instanceof ArrayBuffer) || !/^image\/(png|jpeg|gif|webp)$/.test(type))
      return null
    return {
      cid: attachment.contentId?.replace(/^<|>$/g, ''),
      blob: new Blob([attachment.content], { type }),
    }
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
    senderName: parsed.from?.name?.trim().slice(0, 100),
    senderAddress: parsed.from?.address,
    text: parsed.text?.trim() ? parsed.text : parsed.html ? htmlText(parsed.html) : undefined,
    files,
    images,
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

function LocalImage({ blob, alt }: { blob: Blob; alt: string }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    const src = URL.createObjectURL(blob)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [blob])
  return <img src={url} alt={alt} loading="lazy" decoding="async" />
}

function linkify(text: string) {
  if (text.length > 128 * 1024) return text
  return text.split(/(https?:\/\/[^\s<>"']+)/gi).map((part, i) => {
    if (i % 2 === 0 || part.length > 4096) return part
    const href = part.replace(/[.,!?:;]+$/, '').replace(/\)$/, (match) => (part.includes('(') ? match : ''))
    const url = URL.canParse(href) ? new URL(href) : null
    if (!url || url.username || url.password) return part
    return (
      <span key={i}>
        <a href={url.href} target="_blank" rel="noopener noreferrer">
          {href}
        </a>
        {part.slice(href.length)}
      </span>
    )
  })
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
        {linkify(quoted ? text.slice(0, marker).trimEnd() : text)}
      </p>
      {quoted && (
        <details className="mail-quote">
          <summary>Quoted text</summary>
          <p>{linkify(text.slice(marker).trim())}</p>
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
  const formatted = useMemo(() => (opened?.html ? formattedMail(opened.html, opened.images) : null), [opened])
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
        <div className="work-inbox-message-body mail-formatted">{formatted.body}</div>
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
          {formatted?.remote && !plain && (
            <span className="work-muted work-small">Remote images blocked</span>
          )}
          {opened?.html && !formatted && (
            <span className="work-small work-muted">Complex HTML displayed as text.</span>
          )}
        </div>
      )}
      {!!opened?.files.length && (
        <div className="work-inline work-inline-wrap">
          {opened.files.map((file, index) => {
            const image = opened.images[index]
            return (
              <div key={index} className="mail-file">
                <button className="work-button" onClick={() => download(file)}>
                  <Download size={14} /> {file.name} · {Math.ceil(file.size / 1024)} KiB
                </button>
                {image && (plain || !formatted?.used.has(image.blob)) && (
                  <details>
                    <summary>Preview {file.name}</summary>
                    <LocalImage blob={image.blob} alt={file.name} />
                  </details>
                )}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
