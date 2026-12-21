/**
 * P3 上传页预览:照片选好即出原图预览;PDF 出逐页文档预览。
 * (旧「识谱校对旁的原始乐谱」用例随客户端 OMR 流程退役,由服务端识谱流程覆盖。)
 */

import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { clearLocalData } from './lib/db'
import { mockAuthFetch } from './test/mockAuth'
import { seedCurrentScoreForTest } from './test/seedScore'

describe('import score source preview', () => {
  beforeEach(async () => {
    // 本文件 afterEach 的 unstubAllGlobals 会连带卸掉 setup.ts 全局挂的 fetch 桩,这里每个用例前补回
    vi.stubGlobal('fetch', mockAuthFetch)
    await clearLocalData()
    window.sessionStorage.setItem('tingxian-auth', 'ken')
    window.localStorage.setItem('tingxian-active-account', 'ken')
    await seedCurrentScoreForTest()
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:uploaded-score'),
      revokeObjectURL: vi.fn(),
    })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('shows the uploaded photo as preview right after picking', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByRole('button', { name: '开始计时' })
    await user.click(screen.getAllByRole('button', { name: /上传新曲谱/ })[0])
    await user.upload(screen.getByLabelText('上传曲谱照片或 PDF'), new File(['png'], 'source.png', { type: 'image/png' }))

    expect(await screen.findByRole('img', { name: 'source.png 曲谱照片预览' })).toHaveAttribute('src', 'blob:uploaded-score')
    expect(screen.getByLabelText('曲目名称')).toHaveValue('source')
  })

  it('keeps the built-in example as a compact start card instead of rendering a TAB table', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click(screen.getAllByRole('button', { name: /上传新曲谱/ })[0])

    expect(screen.getByRole('button', { name: '用此曲开始练习' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '六线谱' })).toBeNull()
  })

  it('shows a paged PDF preview and the no-recognition hint for PDF files', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByRole('button', { name: '开始计时' })
    await user.click(screen.getAllByRole('button', { name: /上传新曲谱/ })[0])
    await user.upload(screen.getByLabelText('上传曲谱照片或 PDF'), new File(['%PDF-1.4'], 'book.pdf', { type: 'application/pdf' }))

    expect(await screen.findByTitle('book.pdf PDF 预览')).toHaveAttribute('src', 'blob:uploaded-score#page=1')
    expect(screen.getByText('PDF 暂不支持识谱，可上传清晰照片。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Kimi 识谱/ })).toBeNull()
  })
})
