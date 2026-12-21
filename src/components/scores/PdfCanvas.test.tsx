import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PdfCanvas } from './PdfCanvas'

const pdf = vi.hoisted(() => ({ getDocument: vi.fn(), getPage: vi.fn(), render: vi.fn(), destroy: vi.fn(async () => undefined), cancel: vi.fn() }))
vi.mock('./pdfjs.js', () => ({ GlobalWorkerOptions: {}, getDocument: pdf.getDocument }))
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('local PDF canvas', () => {
  it('discovers actual pages, renders requested page at device resolution and destroys resources', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) })))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
    pdf.render.mockReturnValue({ promise: Promise.resolve(), cancel: pdf.cancel })
    pdf.getPage.mockResolvedValue({ getViewport: ({ scale }: { scale: number }) => ({ width: 300 * scale, height: 400 * scale }), render: pdf.render })
    pdf.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 3, getPage: pdf.getPage }), destroy: pdf.destroy })
    const onPages = vi.fn()
    const { unmount } = render(<PdfCanvas src="blob:book" page={2} title="练习册第 2 页" onPages={onPages} />)
    await waitFor(() => expect(screen.getByRole('img')).toHaveAttribute('aria-busy', 'false'))
    expect(onPages).toHaveBeenCalledWith(3)
    expect(pdf.getPage).toHaveBeenCalledWith(2)
    expect(pdf.render).toHaveBeenCalled()
    expect(screen.getByRole('img').querySelector('canvas')?.width).toBeGreaterThan(0)
    unmount()
    expect(pdf.cancel).toHaveBeenCalled()
    expect(pdf.destroy).toHaveBeenCalled()
  })
  it('offers the original file instead of a broken iframe on failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })))
    render(<PdfCanvas src="blob:broken" title="不可读 PDF" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('PDF 暂时无法预览')
    expect(screen.getByRole('link', { name: '打开原始 PDF' })).toHaveAttribute('href', 'blob:broken')
    expect(document.querySelector('iframe')).toBeNull()
  })
})
