/**
 * P3 上传新曲谱的本机持久化失败路径:本机写入失败时保留页面与输入,
 * 用儿童向提示解释如何重试,且不污染当前曲谱。
 */

import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  putRecords: vi.fn(),
  realPutRecords: undefined as typeof import('./lib/db').putRecords | undefined,
}))

vi.mock('./lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/db')>()
  mocks.realPutRecords = actual.putRecords
  return { ...actual, putRecords: mocks.putRecords }
})

import App from './App'
import { clearLocalData, getRecord } from './lib/db'
import { seedCurrentScoreForTest } from './test/seedScore'

describe('import score persistence', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.setItem('tingxian-auth', 'ken')
    window.localStorage.setItem('tingxian-active-account', 'ken')
    await seedCurrentScoreForTest({ title: 'Beethoven · 欢乐颂' })
    mocks.putRecords.mockReset()
    mocks.putRecords.mockImplementation((storeName, values) => mocks.realPutRecords!(storeName, values))
  })

  afterEach(() => cleanup())

  it('keeps the upload form and explains how to retry when saving the practice score fails', async () => {
    mocks.putRecords.mockImplementation((storeName, values) => {
      if (storeName === 'scores' && values.length > 1) return Promise.reject(new Error('indexeddb-write-failed'))
      return mocks.realPutRecords!(storeName, values)
    })
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByRole('button', { name: '开始计时' })
    await user.click(screen.getAllByRole('button', { name: /上传新曲谱/ })[0])
    await user.upload(screen.getByLabelText('上传曲谱照片或 PDF'), new File(['png'], 'save-failure.png', { type: 'image/png' }))
    const titleInput = await screen.findByLabelText('曲目名称')
    await user.clear(titleInput)
    await user.type(titleInput, '保存失败练习')

    await user.click(screen.getByRole('button', { name: '保存曲谱，去练习' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('练习曲目未能保存到本机')
    // 表单与输入原样保留,可修正后重试;当前曲谱未被覆盖
    expect(screen.getByLabelText('曲目名称')).toHaveValue('保存失败练习')
    expect(screen.getByRole('button', { name: '保存曲谱，去练习' })).toBeEnabled()
    expect((await getRecord<{ title: string }>('scores', 'current'))?.title).toBe('Beethoven · 欢乐颂')
  })
})
