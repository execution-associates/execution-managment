import { useEffect, useRef, useState, type ReactNode } from 'react'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import PdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker'
import { markPath, type Mark, type PageSize } from './signing'
import './pdf-pages.css'

export type Pdf = pdfjs.PDFDocumentProxy
let worker: pdfjs.PDFWorker | undefined

export async function openPdf(bytes: ArrayBuffer): Promise<Pdf> {
  worker ??= pdfjs.PDFWorker.create({ port: new PdfWorker() })
  const base = new URL('/assets/pdfjs/', location.href).href
  return pdfjs.getDocument({
    data: new Uint8Array(bytes),
    worker,
    cMapUrl: base + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/',
    // The page's security policy blocks WebAssembly. The bundled script versions decode the same images.
    useWasm: false,
    enableXfa: false,
  }).promise
}

function Page({
  pdf,
  index,
  size,
  count,
  onError,
  children,
}: {
  pdf: Pdf
  index: number
  size: PageSize
  count: number
  onError: () => void
  children?: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [near, setNear] = useState(index < 2)
  const [width, setWidth] = useState(0)
  const [text, setText] = useState('')
  const [drawn, setDrawn] = useState(false)
  useEffect(() => {
    const el = box.current!
    // Long contracts would exhaust a phone if every page stayed in memory.
    const seen = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      rootMargin: '1200px 0px',
    })
    let timer = 0
    const sized = new ResizeObserver(([entry]) => {
      const next = Math.round(entry.contentRect.width)
      clearTimeout(timer)
      timer = window.setTimeout(() => setWidth(next), 80)
    })
    setWidth(Math.round(el.clientWidth))
    seen.observe(el)
    sized.observe(el)
    return () => {
      seen.disconnect()
      sized.disconnect()
      clearTimeout(timer)
    }
  }, [])
  useEffect(() => {
    const target = canvas.current
    if (!near || !width || !target) return
    let stopped = false
    let task: pdfjs.RenderTask | undefined
    void (async () => {
      try {
        const page = await pdf.getPage(index + 1)
        if (stopped) return
        const scale = (width / size.w) * Math.min(window.devicePixelRatio || 1, 2)
        const viewport = page.getViewport({ scale })
        target.width = Math.floor(viewport.width)
        target.height = Math.floor(viewport.height)
        task = page.render({ canvas: target, viewport })
        await task.promise
        if (stopped) return
        setDrawn(true)
        const content = await page.getTextContent()
        if (!stopped)
          setText(content.items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join(''))
      } catch (error) {
        if (!stopped && !(error instanceof Error && error.name === 'RenderingCancelledException')) onError()
      }
    })()
    return () => {
      stopped = true
      task?.cancel()
    }
  }, [near, width, pdf, index]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div
      ref={box}
      className="pdf-page"
      data-page={index}
      data-drawn={drawn || undefined}
      style={{ aspectRatio: `${size.w} / ${size.h}` }}
      role="group"
      aria-label={`Page ${index + 1} of ${count}`}
    >
      {near && <canvas ref={canvas} aria-hidden="true" />}
      {text && <div className="pdf-text">{text}</div>}
      {children}
    </div>
  )
}

export default function PdfPages({
  pdf,
  pages,
  overlay,
  onError,
}: {
  pdf: Pdf
  pages: PageSize[]
  overlay?: (page: number) => ReactNode
  onError: () => void
}) {
  return (
    <div className="pdf-pages">
      {pages.map((size, i) => (
        <Page key={i} pdf={pdf} index={i} size={size} count={pages.length} onError={onError}>
          {overlay?.(i)}
        </Page>
      ))}
    </div>
  )
}

let ruler: CanvasRenderingContext2D | null | undefined
function measure(text: string, font: string) {
  ruler ??= document.createElement('canvas').getContext('2d')
  if (!ruler) return 0
  ruler.font = '100px ' + font
  return ruler.measureText(text).width / 100
}
// Draws a value with the same rules the server uses for the final PDF.
export function Ink({ mark, text, w, h }: { mark?: Mark; text?: string; w: number; h: number }) {
  const [, redraw] = useState(0)
  useEffect(() => {
    void document.fonts.load("20px 'Contract Script'").then(() => redraw(1))
    void document.fonts.load("20px 'Contract Sans'").then(() => redraw(2))
  }, [])
  if (mark?.kind === 'drawn') {
    const { path, pen } = markPath(mark.strokes, w, h)
    return (
      <svg className="ink" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Drawn signature">
        <path d={path} strokeWidth={pen} />
      </svg>
    )
  }
  const value = mark ? mark.text : (text ?? '')
  const font = mark ? "'Contract Script', 'Contract Sans'" : "'Contract Sans'"
  let size = mark ? Math.min(h * 0.72, 40) : Math.min(h * 0.68, 11)
  const wide = measure(value, font) * size
  if (wide > w - 4) size *= (w - 4) / wide
  return (
    <svg className="ink" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={value}>
      <text x={2} y={h - Math.max(h * 0.26, 2)} style={{ fontFamily: font, fontSize: size }}>
        {value}
      </text>
    </svg>
  )
}
