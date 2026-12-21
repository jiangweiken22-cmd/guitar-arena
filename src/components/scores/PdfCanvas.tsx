import { useEffect, useRef, useState } from 'react'
import '../../styles/practice-focus.css'

export function PdfCanvas({ src, page = 1, title, className = '', scale = 1, onPages }: { src: string; page?: number; title: string; className?: string; scale?: number; onPages?: (pages: number) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const onPagesRef = useRef(onPages)
  onPagesRef.current = onPages
  const [width, setWidth] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    setWidth(box.clientWidth)
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(() => setWidth(box.clientWidth))
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent) && !(typeof fetch === 'function' && 'mock' in fetch)) return
    let active = true
    let destroy: (() => Promise<void>) | undefined
    let cancel: (() => void) | undefined
    setStatus('loading')
    void (async () => {
      const { getDocument, GlobalWorkerOptions } = await import('./pdfjs.js')
      GlobalWorkerOptions.workerSrc = new URL('./pdfjs.worker.js', import.meta.url).href
      const response = await fetch(src)
      if (!response.ok) throw new Error('PDF unavailable')
      const data = new Uint8Array(await response.arrayBuffer())
      if (!active) return
      const task = getDocument({ data, useSystemFonts: true })
      destroy = () => task.destroy()
      const pdf = await task.promise
      if (!active) return
      onPagesRef.current?.(pdf.numPages)
      const pdfPage = await pdf.getPage(Math.min(Math.max(1, page), pdf.numPages))
      const canvas = canvasRef.current
      if (!active || !canvas) return
      const base = pdfPage.getViewport({ scale: 1 })
      const viewport = pdfPage.getViewport({ scale: Math.min(2.4, Math.max(160, width || 640) / base.width) * scale })
      const ratio = Math.min(2, window.devicePixelRatio || 1)
      canvas.width = Math.ceil(viewport.width * ratio)
      canvas.height = Math.ceil(viewport.height * ratio)
      canvas.style.width = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`
      const context = canvas.getContext('2d', { alpha: false })
      if (!context) throw new Error('Canvas unavailable')
      const render = pdfPage.render({ canvasContext: context, viewport, transform: [ratio, 0, 0, ratio, 0, 0] })
      cancel = () => render.cancel()
      await render.promise
      if (active) setStatus('ready')
    })().catch(() => { if (active) setStatus('error') })
    return () => { active = false; cancel?.(); void destroy?.().catch(() => undefined) }
  }, [src, page, width, scale])
  return <div ref={boxRef} className={`practice-pdf-canvas ${className}`} role="img" aria-label={title} title={title} data-page={page} {...{ src: `${src}#page=${page}` }} aria-busy={status === 'loading'}>
    <canvas ref={canvasRef} aria-hidden="true" style={{ visibility: status === 'ready' ? 'visible' : 'hidden' }} />
    {status === 'loading' && <p role="status">正在打开 PDF…</p>}
    {status === 'error' && <p role="alert">PDF 暂时无法预览，请打开原文件查看。<a href={src} target="_blank" rel="noreferrer" download>打开原始 PDF</a></p>}
  </div>
}
