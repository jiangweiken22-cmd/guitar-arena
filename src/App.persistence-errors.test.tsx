import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const databaseMock = vi.hoisted(() => ({ getRecord: vi.fn(), putRecord: vi.fn() }))

vi.mock('./lib/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/db')>(),
  getRecord: databaseMock.getRecord,
  putRecord: databaseMock.putRecord,
}))

import App from './App'
import { clearLocalData } from './lib/db'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch } from './test/mockAuth'

describe('本地记录失败提示', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-18T04:30:00Z'))
    await clearLocalData()
    window.sessionStorage.setItem('tingxian-auth', 'ken')
    window.localStorage.setItem('tingxian-active-account', 'ken')
    databaseMock.getRecord.mockResolvedValue(undefined)
    databaseMock.putRecord.mockReset()
    databaseMock.putRecord.mockImplementation((await vi.importActual<typeof import('./lib/db')>('./lib/db')).putRecord)
  })

  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('surfaces a recoverable progress-save error after a check-in', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: '先用《欢乐颂》示例谱开始' }))
    // 规格 P8:计时打卡是唯一日常达标入口;getRecord 被 mock 为空,piece 为空,计时器落在 unselected 键
    const endedMs = Date.parse('2026-10-18T04:00:00Z')
    const startedAt = new Date(endedMs - 30 * 60_000).toISOString()
    window.localStorage.setItem('tingxian-practice-timer:ken:unselected', JSON.stringify({ sessionId: 'observed:quota', userId: 'ken', scoreKey: 'unselected',
      startedAt, elapsedSeconds: 1800, lastActiveAtMs: endedMs, running: false, paused: true, saved: false, activityEvidenceVersion: 1,
      goalActiveIntervals: [{ startedAt, endedAt: new Date(endedMs).toISOString() }] }))
    // 只让 progress 落盘失败：计时器/outbox 仍可持久化并取得服务端确认。
    const actualDb = await vi.importActual<typeof import('./lib/db')>('./lib/db')
    databaseMock.putRecord.mockImplementation((store, value) => store === 'progress' ? Promise.reject(new Error('quota')) : actualDb.putRecord(store, value))
    await user.click((await screen.findAllByRole('button', { name: '练习' }))[0])
    await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
    await user.click(await screen.findByRole('button', { name: '完成今日打卡' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('成长记录暂未保存到本机')
    expect(server.totalPoints()).toBe(20)
  })

  it('keeps the skills page usable when its saved score cannot be read', async () => {
    databaseMock.getRecord.mockImplementation((storeName: string) => storeName === 'scores' ? Promise.reject(new Error('read')) : Promise.resolve(undefined))
    const user = userEvent.setup()
    render(<App />)
    await user.click((await screen.findAllByRole('button', { name: '技能' }))[0])
    expect(await screen.findByRole('heading', { name: '我的在练技能' })).toBeInTheDocument()
    expect(await screen.findByText('暂时无法读取已确认乐谱；技能树仍可查看。')).toHaveAttribute('role', 'status')
  })

  it('keeps practice and video review usable when saved history records cannot be read', async () => {
    databaseMock.getRecord.mockImplementation((storeName: string) => storeName === 'sessions' || storeName === 'posters' ? Promise.reject(new Error('read')) : Promise.resolve(undefined))
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: '先用《欢乐颂》示例谱开始' }))
    await user.click((await screen.findAllByRole('button', { name: '练习' }))[0])
    expect(await screen.findByRole('heading', { name: '看着谱，练起来' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '开始计时' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /海报分享/ })).toBeNull()

    await user.click(await screen.findByRole('button', { name: /上传弹奏视频/ }))
    expect(await screen.findByRole('heading', { name: '上传一段弹奏视频，听听看' })).toBeInTheDocument()
    expect(screen.getByLabelText('选择弹奏视频')).toBeEnabled()
  })
})
