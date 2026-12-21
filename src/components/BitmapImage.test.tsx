import { useLayoutEffect, useRef, useState } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import BitmapImage from './BitmapImage'
import { applyImageFallback, FALLBACK_IMAGE_URI, installImageFallback } from '../lib/imageFallback'

afterEach(() => cleanup())

describe('BitmapImage 图片回退链', () => {
  it('全局兜底已安装时，候选图逐级失败后仍落到内联占位', () => {
    installImageFallback(document)
    const { container } = render(<BitmapImage srcs={['/primary.png', '/legacy.png']} alt="" data-image-fallback="content" />)
    const image = () => container.querySelector<HTMLImageElement>('img')!

    expect(image()).toHaveAttribute('src', '/primary.png')
    fireEvent.error(image())
    expect(image()).toHaveAttribute('src', '/legacy.png')

    fireEvent.error(image())
    expect(image()).toHaveAttribute('src', FALLBACK_IMAGE_URI)
  })

  it('切换到新回退链后，新的候选图可重新失败并落到占位', () => {
    installImageFallback(document)
    const view = render(<BitmapImage srcs={['/old.png']} alt="" />)
    const image = () => view.container.querySelector<HTMLImageElement>('img')!
    fireEvent.error(image())
    expect(image().src).toBe(FALLBACK_IMAGE_URI)

    view.rerender(<BitmapImage srcs={['/new.png']} alt="" />)
    expect(image()).toHaveAttribute('src', '/new.png')
    fireEvent.error(image())
    expect(image().src).toBe(FALLBACK_IMAGE_URI)
  })

  it('换链首项与旧 src 相同时仍重新加载，并可继续回退到占位', () => {
    installImageFallback(document)
    const view = render(<BitmapImage srcs={['/same.png']} alt="" />)
    const image = () => view.container.querySelector<HTMLImageElement>('img')!
    fireEvent.error(image())
    expect(image().src).toBe(FALLBACK_IMAGE_URI)

    view.rerender(<BitmapImage srcs={['/same.png', '/next.png']} alt="" />)
    expect(image()).toHaveAttribute('src', '/same.png')
    fireEvent.error(image())
    expect(image()).toHaveAttribute('src', '/next.png')
    fireEvent.error(image())
    expect(image().src).toBe(FALLBACK_IMAGE_URI)
  })

  it('旧链已推进时换链仍在当次渲染从新链首项开始', () => {
    installImageFallback(document)
    let firstSourceAfterChainChange: string | null = null

    function Harness() {
      const [srcs, setSrcs] = useState<readonly string[]>(['/old-first.png', '/old-last.png'])
      const containerRef = useRef<HTMLDivElement>(null)
      useLayoutEffect(() => {
        if (srcs[0] !== '/new-first.png') return
        firstSourceAfterChainChange = containerRef.current?.querySelector('img')?.getAttribute('src') ?? null
      }, [srcs])
      return (
        <>
          <button type="button" onClick={() => setSrcs(['/new-first.png', '/new-last.png'])}>换链</button>
          <div ref={containerRef}><BitmapImage srcs={srcs} alt="" /></div>
        </>
      )
    }

    const view = render(<Harness />)
    const image = () => view.container.querySelector<HTMLImageElement>('img')!
    fireEvent.error(image())
    expect(image()).toHaveAttribute('src', '/old-last.png')

    fireEvent.click(view.getByRole('button', { name: '换链' }))
    expect(firstSourceAfterChainChange).toBe('/new-first.png')
    expect(image()).toHaveAttribute('src', '/new-first.png')
    fireEvent.error(image())
    expect(image()).toHaveAttribute('src', '/new-last.png')
    fireEvent.error(image())
    expect(image().src).toBe(FALLBACK_IMAGE_URI)
  })

  it('候选切换在链尾错误前同步清除旧兜底标记', () => {
    installImageFallback(document)
    let candidateAtTail: string | null = null
    let markerAtTail: string | undefined

    function Harness() {
      const [errorCount, setErrorCount] = useState(0)
      const containerRef = useRef<HTMLDivElement>(null)
      useLayoutEffect(() => {
        if (errorCount !== 1) return
        const candidate = containerRef.current?.querySelector<HTMLImageElement>('img')
        candidateAtTail = candidate?.getAttribute('src') ?? null
        markerAtTail = candidate?.dataset.fallbackApplied
        candidate?.dispatchEvent(new Event('error'))
      }, [errorCount])
      return (
        <div ref={containerRef}>
          <BitmapImage srcs={['/first.png', '/last.png']} alt="" onError={() => setErrorCount((count) => count + 1)} />
        </div>
      )
    }

    const view = render(<Harness />)
    const image = () => view.container.querySelector<HTMLImageElement>('img')!
    applyImageFallback(image())
    expect(image().src).toBe(FALLBACK_IMAGE_URI)

    fireEvent.error(image())
    expect(candidateAtTail).toBe('/last.png')
    expect(markerAtTail).toBeUndefined()
    expect(image().src).toBe(FALLBACK_IMAGE_URI)
  })
})
