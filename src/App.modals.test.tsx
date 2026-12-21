import React from 'react'
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { beginSession, updateAccount } from './domain/accounts'
import { clearLocalData, putRecord } from './lib/db'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch } from './test/mockAuth'

/* 规格 16.8 / 19 章移动端组:曲谱弹窗与宝箱弹窗都要既能点背景关闭,也有明确关闭按钮。
   P5:打卡不再自动开宝箱——打卡只创建资格,弹窗由「打开宝箱」手动触发(需在线)。 */

const SCORE_KEY = 'modal-score'

async function seedScoreAndTimer() {
  updateAccount('ken', (account) => account.profile ? {
    ...account,
    profile: { ...account.profile, goal: { ...account.profile.goal, dailyMinutes: 30 } },
  } : account)
  await putRecord('scores', {
    id: 'current',
    title: '弹窗练习曲',
    sourceFileName: 'modal.png',
    scoreKey: SCORE_KEY,
    detectedTechniqueIds: ['single-note'],
    verifiableTechniqueIds: [],
    draft: { title: '弹窗练习曲', tuning: 'standard', notation: 'tab', events: [] },
    createdAt: '2026-09-12T00:00:00.000Z',
  })
  const endedMs = Date.parse('2026-10-18T04:00:00Z')
  const startedAt = new Date(endedMs - 30 * 60_000).toISOString()
  window.localStorage.setItem(`tingxian-practice-timer:ken:${SCORE_KEY}`, JSON.stringify({
    sessionId: 'observed:modal-score', userId: 'ken', scoreKey: SCORE_KEY,
    startedAt, elapsedSeconds: 30 * 60, lastActiveAtMs: endedMs,
    running: false, paused: true, saved: false, activityEvidenceVersion: 1,
    goalActiveIntervals: [{ startedAt, endedAt: new Date(endedMs).toISOString() }],
  }))
}

describe('弹窗关闭规则(规格 16.8)', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-18T04:30:00Z'))
    await clearLocalData()
    beginSession('ken')
    await seedScoreAndTimer()
  })

  afterEach(() => { cleanup(); vi.useRealTimers() })

  async function openChest() {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
    await user.click(await screen.findByRole('button', { name: '完成今日打卡' }))
    // 打卡成功只产生宝箱资格;点「打开宝箱」后弹窗出现
    await user.click(await screen.findByRole('button', { name: '打开宝箱' }, { timeout: 5_000 }))
    return user
  }

  it('宝箱弹窗:明确按钮关闭', async () => {
    const user = await openChest()
    const dialog = await screen.findByRole('dialog', { name: '今日惊喜宝箱' })
    await user.click(within(dialog).getByRole('button', { name: '收下啦' }))
    expect(screen.queryByRole('dialog', { name: '今日惊喜宝箱' })).not.toBeInTheDocument()
  })

  it('宝箱弹窗:点背景关闭', async () => {
    await openChest()
    const dialog = await screen.findByRole('dialog', { name: '今日惊喜宝箱' })
    // target = 遮罩本体,模拟点在弹窗卡片之外的暗色区域
    fireEvent.click(dialog)
    expect(screen.queryByRole('dialog', { name: '今日惊喜宝箱' })).not.toBeInTheDocument()
  })

  it('曲谱放大弹窗:明确按钮关闭', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click(await screen.findByRole('button', { name: '放大查看曲谱' }))
    expect(await screen.findByRole('dialog', { name: '曲谱放大查看' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '关闭曲谱放大' }))
    expect(screen.queryByRole('dialog', { name: '曲谱放大查看' })).not.toBeInTheDocument()
  })

  it('曲谱放大弹窗:点背景关闭', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click(await screen.findByRole('button', { name: '放大查看曲谱' }))
    const dialog = await screen.findByRole('dialog', { name: '曲谱放大查看' })

    fireEvent.click(dialog)
    expect(screen.queryByRole('dialog', { name: '曲谱放大查看' })).not.toBeInTheDocument()
  })
})
