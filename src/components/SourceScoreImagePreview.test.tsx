import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SourceScoreImagePreview } from './SourceScoreImagePreview'

const createObjectURL = vi.fn<(source: Blob) => string>()
const revokeObjectURL = vi.fn<(url: string) => void>()

beforeEach(() => {
  createObjectURL.mockReset()
  revokeObjectURL.mockReset()
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('SourceScoreImagePreview', () => {
  it('explains when no original score image is available', () => {
    render(<SourceScoreImagePreview />)

    expect(screen.getByRole('status')).toHaveTextContent('尚未提供原始乐谱图片')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('creates and releases a Blob URL as the selected source changes', () => {
    createObjectURL.mockReturnValueOnce('blob:score-one').mockReturnValueOnce('blob:score-two')
    const first = new Blob(['first'], { type: 'image/png' })
    const second = new Blob(['second'], { type: 'image/png' })
    const { rerender, unmount } = render(<SourceScoreImagePreview sourceImage={first} />)

    expect(createObjectURL).toHaveBeenCalledWith(first)
    expect(screen.getByRole('img', { name: '上传的原始乐谱' })).toHaveAttribute('src', 'blob:score-one')

    rerender(<SourceScoreImagePreview sourceImage={second} />)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:score-one')
    expect(createObjectURL).toHaveBeenCalledWith(second)
    expect(screen.getByRole('img', { name: '上传的原始乐谱' })).toHaveAttribute('src', 'blob:score-two')

    unmount()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:score-two')
  })

  it('uses a supplied object URL without taking ownership of it', () => {
    const { unmount } = render(<SourceScoreImagePreview sourceImage="blob:provided-by-parent" alt="用户上传的六线谱" />)

    expect(screen.getByRole('img', { name: '用户上传的六线谱' })).toHaveAttribute('src', 'blob:provided-by-parent')
    expect(createObjectURL).not.toHaveBeenCalled()

    unmount()
    expect(revokeObjectURL).not.toHaveBeenCalled()
  })

  it('keeps score review usable when object URLs are unavailable', () => {
    vi.stubGlobal('URL', {})

    render(<SourceScoreImagePreview sourceImage={new Blob(['score'], { type: 'image/png' })} />)

    expect(screen.getByRole('status')).toHaveTextContent('当前环境无法本地预览原始乐谱')
  })
})
