import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CutoutImage } from './CutoutImage'
import { FALLBACK_CHARACTER_IMAGE_URI, installImageFallback } from '../lib/imageFallback'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('CutoutImage 预处理失败恢复', () => {
  it('强制抠图的主图网络请求失败后显示透明占位，不永久停留在隐藏状态', async () => {
    vi.stubGlobal('Image', class {
      crossOrigin = ''
      onerror: ((event: Event) => void) | null = null
      onload: (() => void) | null = null
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.(new Event('error')))
      }
    })
    const view = render(<CutoutImage src="./assets/generated/avatar-default-pangda-20260918-transparent.png" forceCutout fallbackKind="character" alt="胖哒" />)
    const image = view.container.querySelector('img')!
    await waitFor(() => expect(image).toHaveAttribute('src', FALLBACK_CHARACTER_IMAGE_URI))
    expect(image).not.toHaveAttribute('data-cutout-pending')
  })

  it('全局捕获先于组件处理时，pending 像素失败仍保持等待且不改判源失败', () => {
    vi.stubGlobal('Image', class {
      crossOrigin = ''
      onerror: ((event: Event) => void) | null = null
      onload: (() => void) | null = null
      set src(_value: string) {}
    })
    installImageFallback(document)
    const view = render(<CutoutImage src="/avatar-default-pending-transparent.png" forceCutout fallbackKind="character" alt="" />)
    const image = view.container.querySelector('img')!
    const pendingSrc = image.getAttribute('src')!
    expect(pendingSrc).toMatch(/^data:image\/gif;base64,/)
    expect(image).toHaveAttribute('data-cutout-pending', 'true')

    fireEvent.error(image)

    expect(image).toHaveAttribute('src', pendingSrc)
    expect(image).toHaveAttribute('data-cutout-pending', 'true')
    expect(image).not.toHaveAttribute('data-fallback-applied')
  })

  it('onError 直接写入恢复 URL 时保留该 URL，不再覆盖为兜底图', () => {
    installImageFallback(document)
    const recoveredSrc = '/recovered-character.webp'
    const view = render(<CutoutImage
      src="/broken-character.webp"
      fallbackKind="character"
      alt=""
      onError={(event) => { event.currentTarget.src = recoveredSrc }}
    />)
    const image = view.container.querySelector('img')!

    fireEvent.error(image)

    expect(image).toHaveAttribute('src', recoveredSrc)
  })

  it('真实源失败且回调未恢复时仍由组件显示透明角色占位', () => {
    installImageFallback(document)
    const view = render(<CutoutImage src="/broken-character.webp" fallbackKind="character" alt="" />)
    const image = view.container.querySelector('img')!

    fireEvent.error(image)

    expect(image).toHaveAttribute('src', FALLBACK_CHARACTER_IMAGE_URI)
  })
})
