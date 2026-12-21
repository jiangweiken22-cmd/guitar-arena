import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const databaseMock = vi.hoisted(() => ({ putRecord: vi.fn() }))

vi.mock('./lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/db')>(),
  putRecord: databaseMock.putRecord,
}))

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, putRecords } from './lib/db'

const SCORE_KEY = 'save-failure-score'

describe('计时打卡保存恢复', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('ken')
    databaseMock.putRecord.mockReset()
    databaseMock.putRecord.mockResolvedValue(undefined)
    await putRecords('scores', [{
      id: 'current',
      title: '保存失败练习',
      sourceFileName: 'save-failure.png',
      scoreKey: SCORE_KEY,
      detectedTechniqueIds: [],
      verifiableTechniqueIds: [],
      draft: { title: '保存失败练习', tuning: 'standard', notation: 'tab', events: [] },
      createdAt: '2026-09-12T00:00:00.000Z',
    }])
    window.localStorage.setItem(`tingxian-practice-timer:ken:${SCORE_KEY}`, JSON.stringify({
      startedAt: null,
      accumulatedMs: 30 * 60_000,
      running: false,
    }))
  })

  afterEach(() => cleanup())

  it('retains the timer and leaves rewards unawarded if the durable queue fails', async () => {
    databaseMock.putRecord.mockRejectedValue(new Error('indexeddb-write-failed'))
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
    await user.click(await screen.findByRole('button', { name: '完成今日打卡' }))

    expect(await screen.findByRole('status')).toHaveTextContent('保存失败，计时已保留')
    expect(screen.getByText('保存失败练习')).toBeInTheDocument()
    // 规格 P8:保存失败回滚本次操作——打卡状态撤回,计时器可重新计时后再打卡
    expect(screen.queryByText(/今日已打卡/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /继续计时|继续/  })).toBeEnabled()
    expect(window.localStorage.getItem(`tingxian-practice-timer:ken:${SCORE_KEY}`)).not.toBeNull()
  })
})
