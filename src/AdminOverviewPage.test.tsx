import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'

/* P5c 概览页(规格 §3.3 概览):全部数字来自 /admin/system/overview 实测;
   端点失败显示错误而不是伪造「正常」;卡片可跳转。 */
describe('P5c 后台概览 /admin/overview', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  async function enterOverview() {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '系统概览与待处理事项' })
    return server
  }

  it('实测数字渲染:今日活跃/练习、待点评、AI 任务三态、待发礼品、Kimi、清理与备份', async () => {
    const server = await enterOverview()
    server.seedTeacherStudent('test')
    server.seedTeacherSession('test', { seconds: 600 })
    server.seedTeacherSession('test', { seconds: 300 })
    server.seedTeacherCheckin('test', new Date().toISOString().slice(0, 10))
    /* 待点评 1:视频档案 + 一版无老师评语的点评 */
    server.setAutoVideoReview({ kind: 'succeed', review: { summary: '不错', strengths: [], improvements: [] } })
    const create = await fetch('/api/v1/videos', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'ov-aaaaaaaa' },
      body: JSON.stringify({ clientUploadId: 'ov-aaaaaaaa', title: '练习' }),
    })
    const { video } = await create.json() as { video: { id: string } }
    await fetch(`/api/v1/videos/${video.id}/media`, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: new Blob(['x'.repeat(64)], { type: 'video/mp4' }) })
    const jobRes = await fetch(`/api/v1/videos/${video.id}/reviews`, { method: 'POST', headers: { 'idempotency-key': 'ov-job-aaa1' } })
    const { job } = await jobRes.json() as { job: { id: string } }
    await fetch(`/api/v1/video-review-jobs/${job.id}`)
    /* 排队任务 1、待发礼品 1、Kimi 调用、素材失败任务 */
    server.setAutoVideoReview(null)
    await fetch(`/api/v1/videos/${video.id}/reviews`, { method: 'POST', headers: { 'idempotency-key': 'ov-job-bbb2' } })
    server.seedAdminRedemption('test', { itemId: 'gift-special-score', points: 300, status: 'pending' })
    server.seedAdminKimiCall({ username: 'test', status: 'succeeded', totalTokens: 200 })
    server.seedAdminKimiCall({ status: 'failed' })
    server.seedAdminAssetTask({ username: 'test', status: 'failed' })

    /* 重新进入让概览重新拉取 */
    cleanup()
    beginSession('admin')
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '系统概览与待处理事项' })

    expect((await screen.findByRole('button', { name: /今日活跃学员/ })).textContent).toContain('1')
    expect(screen.getByRole('button', { name: /今日活跃学员/ }).textContent).toContain('今日练习 2 次')
    expect(screen.getByRole('button', { name: /待点评视频/ }).textContent).toContain('1')
    expect(screen.getByRole('button', { name: /排队中 AI 任务/ }).textContent).toContain('1')
    expect(screen.getByRole('button', { name: /失败的 AI 任务/ }).textContent).toContain('1')
    expect(screen.getByRole('button', { name: /待发礼品/ }).textContent).toContain('1')
    const kimi = screen.getByRole('button', { name: /Kimi 本月用量/ })
    expect(kimi.textContent).toContain('230')
    expect(kimi.textContent).toContain('预算 100000')
    expect(screen.getByRole('button', { name: /备份/ }).textContent).toContain('还没有备份')
  })

  it('端点失败:显示错误提示,不伪造一切正常', async () => {
    const server = createMockPracticeServer()
    let failed = true
    mockApiFetch((path, method, body, init) => {
      if (failed && path.startsWith('/api/v1/admin/system/overview')) return new Response('boom', { status: 500 })
      return server.handler(path, method, body, init)
    })
    beginSession('admin')
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    expect(await screen.findByRole('alert')).toHaveTextContent('概览数据读取失败')
    expect(screen.queryByText('未知')).toBeNull()
    failed = false
    await userEvent.setup().click(screen.getByRole('button', { name: '重新读取概览' }))
    expect(await screen.findByRole('button', { name: /待发礼品/ })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('卡片点击跳到对应过滤列表', async () => {
    await enterOverview()
    const user = userEvent.setup()
    await screen.findByRole('button', { name: /待发礼品/ })
    await user.click(screen.getByRole('button', { name: /待发礼品/ }))
    expect(window.location.pathname).toBe('/admin/rewards')
  })

  /* 原型(练吉他-管理概览-桌面)左下「任务趋势」:近 14 天三线折线(总数/成功/失败),纯 SVG */
  it('任务趋势折线图:近 14 天数据来自 task-trends 端点聚合', async () => {
    const server = await enterOverview()
    server.seedAdminKimiCall({ username: 'test', status: 'succeeded', totalTokens: 100 })
    server.seedAdminKimiCall({ status: 'failed' })
    /* 重新进入让趋势重新拉取 */
    cleanup()
    beginSession('admin')
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '系统概览与待处理事项' })

    const trendCard = (await screen.findByRole('heading', { name: /任务趋势/ })).closest('.admin-trend-card')!
    expect(within(trendCard as HTMLElement).getByRole('img', { name: '近 14 天任务趋势折线图' })).toBeInTheDocument()
    expect(within(trendCard as HTMLElement).getByText('AI 任务总数')).toBeInTheDocument()
    expect(within(trendCard as HTMLElement).getByText('成功')).toBeInTheDocument()
    expect(within(trendCard as HTMLElement).getByText('失败')).toBeInTheDocument()
    /* 14 个数据点;今日点悬停详情为实测聚合(2 次调用:1 成 1 败) */
    expect((trendCard as HTMLElement).querySelectorAll('.admin-trend-point')).toHaveLength(14)
    const today = new Date().toISOString().slice(0, 10)
    const titles = [...(trendCard as HTMLElement).querySelectorAll('.admin-trend-point title')].map((node) => node.textContent)
    expect(titles).toContain(`${today}：总数 2 · 成功 1 · 失败 1`)
  })

  it('任务趋势端点失败:趋势卡如实提示,概览其它模块不受影响', async () => {
    const server = createMockPracticeServer()
    let failed = true
    mockApiFetch((path, method, body, init) => {
      if (failed && path.startsWith('/api/v1/admin/system/task-trends')) return new Response('boom', { status: 500 })
      return server.handler(path, method, body, init)
    })
    beginSession('admin')
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '系统概览与待处理事项' })
    expect(await screen.findByText('任务趋势读取失败，请刷新重试。')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /待发礼品/ })).toBeInTheDocument()
    failed = false
    await userEvent.setup().click(screen.getByRole('button', { name: '重新读取任务趋势' }))
    expect(await screen.findByRole('img', { name: '近 14 天任务趋势折线图' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
