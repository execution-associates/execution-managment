import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, ExternalLink, Link as LinkIcon, RotateCcw } from 'lucide-react'
import type { FileEntry } from '../model'
import { Modal, sessionFetch } from '../ui'
import './file-preview.css'

// The types worker/files.ts serves inline. Anything else, HTML and SVG included, stays a download.
const kinds: Record<string, 'image' | 'audio' | 'video' | 'pdf'> = {
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/gif': 'image',
  'image/webp': 'image',
  'image/avif': 'image',
  'audio/mpeg': 'audio',
  'audio/mp4': 'audio',
  'audio/ogg': 'audio',
  'audio/wav': 'audio',
  'audio/x-wav': 'audio',
  'audio/x-m4a': 'audio',
  'video/mp4': 'video',
  'video/webm': 'video',
  'application/pdf': 'pdf',
}

const kindOf = (file: FileEntry) => (Object.hasOwn(kinds, file.type) ? kinds[file.type] : undefined)

export function canPreview(file: FileEntry): boolean {
  return kindOf(file) !== undefined
}

// Media elements and frames hide why a request failed, so ask for a single byte.
async function accessProblem(url: string) {
  try {
    const response = await sessionFetch(url, { headers: { Range: 'bytes=0-0' } })
    await response.body?.cancel()
    if (response.ok) return ''
    if (response.status === 401) return 'Your session ended. Sign in again to open this file.'
    if (response.status === 403 || response.status === 404)
      return 'This file was removed or is no longer shared with you.'
    if (response.status === 409) return 'This file changed. Close the preview and refresh Files.'
    return 'This file could not be loaded. Try again in a moment.'
  } catch {
    return 'This file could not be loaded. Check your connection and try again.'
  }
}

function Media({ file, onRetry }: { file: FileEntry; onRetry: () => void }) {
  const kind = kindOf(file)
  const [source, setSource] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const recovered = useRef(false)
  const resume = useRef(0)
  const compactPdf =
    kind === 'pdf' && (window.matchMedia('(max-width: 700px)').matches || navigator.maxTouchPoints > 1)
  const path = '/api/files/' + encodeURIComponent(file.id) + (kind === 'pdf' ? '?preview=1' : '')

  useEffect(() => {
    if (!kind) return setError('This file type cannot be previewed. Download it to open it.')
    if (!file.size) return setError('This file is empty.')
    if (kind === 'pdf') {
      // Phones without a built-in viewer would show a blank frame or start a download.
      if (!navigator.pdfViewerEnabled)
        return setError('This browser cannot show PDFs here. Download it to open it.')
      let active = true
      void accessProblem(path).then((problem) => {
        if (!active) return
        if (problem) setError(problem)
        else setSource(path)
      })
      return () => {
        active = false
      }
    }
    setSource(path)
  }, [kind, file.size, path])

  // Removing a playing element does not stop its download. Clearing the source does.
  const player = useCallback(
    (element: HTMLMediaElement | null) => {
      if (!element) return
      element.src = source
      return () => {
        element.pause()
        element.removeAttribute('src')
        element.load()
      }
    },
    [source],
  )

  async function failed(element?: HTMLMediaElement) {
    const network = element?.error?.code === MediaError.MEDIA_ERR_NETWORK
    const position = element?.currentTime || 0
    const problem = await accessProblem(path)
    if (element && !element.isConnected) return
    if (network && !problem && element && !recovered.current) {
      recovered.current = true
      resume.current = position
      setLoading(true)
      element.load()
      return
    }
    setError(
      problem ||
        (network ? 'Playback was interrupted. Check your connection and try again.' : '') ||
        (kind === 'image'
          ? 'This image is damaged or in a format this browser cannot show. Download it to open it.'
          : 'This browser cannot play this file. Download it to play it in another app.'),
    )
  }

  if (error)
    return (
      <div className="file-preview-stage">
        <div className="file-preview-error" role="alert">
          <p>{error}</p>
          {kind && file.size > 0 && (
            <button type="button" className="btn small" onClick={onRetry}>
              <RotateCcw size={15} /> Try again
            </button>
          )}
        </div>
      </div>
    )
  const ready = () => setLoading(false)
  function mediaReady(element: HTMLMediaElement) {
    if (resume.current) {
      element.currentTime = resume.current
      resume.current = 0
    }
    ready()
  }
  if (compactPdf && source)
    return (
      <div className="file-preview-stage">
        <a className="file-preview-tab btn" href={source} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={14} /> Open PDF in a new tab
        </a>
      </div>
    )
  return (
    <>
      <div className="file-preview-stage" data-kind={kind} aria-busy={loading}>
        {loading && (
          <p className="file-preview-loading" role="status">
            Loading preview…
          </p>
        )}
        {source && kind === 'video' && (
          <video
            ref={player}
            controls
            autoPlay
            playsInline
            preload="metadata"
            aria-label={file.name}
            onLoadedMetadata={(e) => mediaReady(e.currentTarget)}
            onError={(e) => void failed(e.currentTarget)}
          />
        )}
        {source && kind === 'audio' && (
          <audio
            ref={player}
            controls
            autoPlay
            preload="metadata"
            aria-label={file.name}
            onLoadedMetadata={(e) => mediaReady(e.currentTarget)}
            onError={(e) => void failed(e.currentTarget)}
          />
        )}
        {source && kind === 'image' && (
          <img src={source} alt={file.name} onLoad={ready} onError={() => void failed()} />
        )}
        {/* A sandbox attribute disables Chrome's viewer. The response carries its own sandbox policy. */}
        {source && kind === 'pdf' && <iframe src={source} title={file.name} onLoad={ready} />}
      </div>
      {source && kind === 'pdf' && (
        <a className="file-preview-tab" href={source} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={14} /> Open in a new tab
        </a>
      )}
    </>
  )
}

export default function FilePreview({
  file,
  onClose,
  onDownload,
  onCopyLink,
}: {
  file: FileEntry
  onClose: () => void
  onDownload: () => void
  onCopyLink?: () => void
}) {
  const [attempt, setAttempt] = useState(0)
  return (
    <Modal title={file.name} onClose={onClose} closeLabel="Close preview" wide>
      <div className="file-preview">
        <Media key={file.id + ':' + attempt} file={file} onRetry={() => setAttempt((n) => n + 1)} />
        <div className="file-preview-actions">
          {onCopyLink && (
            <button type="button" className="btn" onClick={onCopyLink}>
              <LinkIcon size={17} /> Copy link
            </button>
          )}
          <button type="button" className="btn primary" onClick={onDownload}>
            <Download size={17} /> Download
          </button>
        </div>
      </div>
    </Modal>
  )
}
