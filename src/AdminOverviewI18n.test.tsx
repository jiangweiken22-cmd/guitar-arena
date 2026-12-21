import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminOverviewPage } from './components/admin/AdminOverviewPage'
import i18n from './i18n'
import { adminOverviewChinese, adminOverviewEnglish } from './i18n/adminOverviewResources'
import * as api from './lib/api/admin'

vi.mock('./lib/api/admin', async (original) => ({
  ...await original<typeof import('./lib/api/admin')>(),
  fetchAdminSystemOverview: vi.fn(), fetchAdminTaskTrends: vi.fn(),
}))

function overview(): api.AdminSystemOverview {
  return {
    today: { activeLearners: 17, practiceSessions: 23 }, videos: { pendingReview: 3 },
    aiTasks: { review: { queued: 2, running: 4, failed24h: 1 }, assets: { queued: 5, running: 6, failed: 2 } },
    gifts: { pending: 4 }, kimi: { calls24h: 29, tokens24h: 310, failed24h: 2, monthTokens: 5678, monthlyBudget: 9000 },
    storage: { mediaBytes: 2048, expiredPending: 5 }, backup: { lastAt: '2026-01-02T03:04:05Z', count: 2 },
    ops: { aiPaused: true, maintenance: true },
  }
}
const days: api.AdminTaskTrendDay[] = [
  { date: '2026-10-15', total: 11, succeeded: 8, failed: 3 },
  { date: '2026-10-16', total: 13, succeeded: 9, failed: 4 },
]
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
async function language(locale: 'zh' | 'en') {
  await act(async () => { await i18n.changeLanguage(locale) })
}

describe('后台概览中英文与真实数据保留', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    await i18n.changeLanguage('zh')
    vi.mocked(api.fetchAdminSystemOverview).mockResolvedValue(overview())
    vi.mocked(api.fetchAdminTaskTrends).mockResolvedValue(days)
  })
  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('切换语言保留 14 天请求、计数和 SVG 数据，不重新请求；姓名保持原文且导航不变', async () => {
    const navigate = vi.fn()
    const { container } = render(<AdminOverviewPage onNavigate={navigate} userName="老师原名 {{count}}" />)
    const metric = await screen.findByRole('button', { name: /今日活跃学员/ })
    expect(metric).toHaveTextContent('17今日练习 23 次')
    const chart = await screen.findByRole('img', { name: '近 2 天任务趋势折线图' })
    const geometry = [...chart.querySelectorAll('polyline')].map((line) => line.getAttribute('points'))
    const ticks = [...chart.querySelectorAll('.admin-trend-tick')].map((tick) => tick.textContent)
    await language('en')
    expect(screen.getByRole('heading', { name: 'System overview and to-dos' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Active learners today/ })).toBe(metric)
    expect(metric).toHaveTextContent('17Practice sessions today: 23')
    expect(screen.getByRole('button', { name: /Failed AI tasks \(24h\)/ })).toHaveTextContent('3Reviews 1 · Assets 2')
    expect(screen.getByRole('button', { name: /Running AI tasks/ })).toHaveTextContent('10')
    expect(screen.getByRole('button', { name: /Queued AI tasks/ })).toHaveTextContent('7')
    expect(screen.getByRole('button', { name: /Kimi usage this month/ })).toHaveTextContent('5678Budget 9000 · Calls in 24h: 29 (failed 2)')
    expect(screen.getByRole('button', { name: /Disk \/ cleanup alerts/ })).toHaveTextContent('2.0 KBExpired media awaiting cleanup: 5')
    expect(screen.getByRole('button', { name: /Backups/ })).toHaveTextContent('Latest 2026-01-02 03:04:05')
    expect(screen.getByText('To-dos remaining: 15')).toBeInTheDocument()
    expect(container.querySelector('.admin-overview-greeting')).toHaveTextContent('老师原名 {{count}}')
    expect(container.textContent?.replace('老师原名 {{count}}', '')).not.toMatch(/[\p{Script=Han}]/u)
    expect(screen.getByRole('img', { name: 'Task trend line chart for the last 2 days' })).toBe(chart)
    expect([...chart.querySelectorAll('polyline')].map((line) => line.getAttribute('points'))).toEqual(geometry)
    expect([...chart.querySelectorAll('.admin-trend-tick')].map((tick) => tick.textContent)).toEqual(ticks)
    expect(within(chart).getByText('2026-10-16: Total 13 · Succeeded 9 · Failed 4')).toBeInTheDocument()
    expect(screen.getByText('Last 14 days')).toBeInTheDocument()
    await language('zh')
    expect(screen.getByRole('button', { name: /今日活跃学员/ })).toBe(metric)
    expect(within(chart).getByText('2026-10-16：总数 13 · 成功 9 · 失败 4')).toBeInTheDocument()
    await language('en')
    await userEvent.setup().click(metric)
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/admin/users')
    expect(api.fetchAdminSystemOverview).toHaveBeenCalledTimes(1)
    expect(api.fetchAdminTaskTrends).toHaveBeenCalledExactlyOnceWith(14)
  })

  it('读取中切换语言不会重启请求，返回后按当前语言显示，趋势加载状态也跟随切换', async () => {
    const pendingOverview = deferred<api.AdminSystemOverview>()
    const pendingTrends = deferred<api.AdminTaskTrendDay[]>()
    vi.mocked(api.fetchAdminSystemOverview).mockReturnValue(pendingOverview.promise)
    vi.mocked(api.fetchAdminTaskTrends).mockReturnValue(pendingTrends.promise)
    render(<AdminOverviewPage onNavigate={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent('正在读取概览数据…')
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent('Loading overview data…')
    await act(async () => { pendingOverview.resolve(overview()) })
    expect(screen.getByText('Loading task trends…')).toBeInTheDocument()
    await language('zh')
    expect(screen.getByText('正在读取任务趋势…')).toBeInTheDocument()
    await language('en')
    await act(async () => { pendingTrends.resolve(days) })
    expect(screen.getByRole('img', { name: 'Task trend line chart for the last 2 days' })).toBeInTheDocument()
    expect(api.fetchAdminSystemOverview).toHaveBeenCalledTimes(1)
    expect(api.fetchAdminTaskTrends).toHaveBeenCalledExactlyOnceWith(14)
  })

  it('概览失败在两种语言中诚实报错，不出现健康或成功横幅且不随语言重试', async () => {
    vi.mocked(api.fetchAdminSystemOverview).mockRejectedValue(new Error('server failure'))
    render(<AdminOverviewPage onNavigate={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('概览数据读取失败,请稍后刷新重试。')
    await language('en')
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load overview data. Please refresh and try again later.')
    expect(screen.queryByText('Healthy')).not.toBeInTheDocument()
    expect(screen.queryByText('Everything is running smoothly')).not.toBeInTheDocument()
    expect(api.fetchAdminSystemOverview).toHaveBeenCalledTimes(1)
  })

  it('趋势失败只影响趋势卡，两种语言保留原计数和请求数', async () => {
    vi.mocked(api.fetchAdminTaskTrends).mockRejectedValue(new Error('trend failure'))
    render(<AdminOverviewPage onNavigate={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('任务趋势读取失败，请刷新重试。')
    await language('en')
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load task trends. Please refresh and try again.')
    expect(screen.getByRole('button', { name: /Gifts to fulfill/ })).toHaveTextContent('4')
    expect(api.fetchAdminSystemOverview).toHaveBeenCalledTimes(1)
    expect(api.fetchAdminTaskTrends).toHaveBeenCalledExactlyOnceWith(14)
  })

  it('空趋势呈现双语空态，不尝试绘制不存在的数据点', async () => {
    vi.mocked(api.fetchAdminTaskTrends).mockResolvedValue([])
    render(<AdminOverviewPage onNavigate={vi.fn()} />)
    expect(await screen.findByText('暂无任务趋势数据。')).toBeInTheDocument()
    await language('en')
    expect(screen.getByText('No task trend data yet.')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Active learners today/ })).toHaveTextContent('17')
    expect(api.fetchAdminTaskTrends).toHaveBeenCalledExactlyOnceWith(14)
  })

  it('未知用量/存储、无备份、运维开关和清零横幅使用真实条件及双语文案', async () => {
    const data = overview()
    data.kimi.monthlyBudget = null
    data.kimi.failed24h = 0
    data.storage.mediaBytes = null
    data.storage.expiredPending = 0
    data.backup = { lastAt: null, count: 0 }
    data.videos.pendingReview = 0
    data.aiTasks.review.failed24h = 0
    data.aiTasks.assets.failed = 0
    data.gifts.pending = 0
    data.ops = { aiPaused: false, maintenance: false }
    vi.mocked(api.fetchAdminSystemOverview).mockResolvedValue(data)
    render(<AdminOverviewPage onNavigate={vi.fn()} />)
    await screen.findByText('一切都在有序运行中')
    await language('en')
    expect(screen.getByRole('button', { name: /Kimi usage this month/ })).toHaveTextContent('Budget Unknown')
    expect(screen.getByRole('button', { name: /Disk \/ cleanup alerts/ })).toHaveTextContent('Unknown')
    expect(screen.getByRole('button', { name: /Backups/ })).toHaveTextContent('0No backups yet. Create one now.')
    expect(screen.getByText('No backups yet')).toBeInTheDocument()
    expect(screen.getByText('AI processing active · Serving normally')).toBeInTheDocument()
    expect(screen.getByText('Everything is running smoothly')).toBeInTheDocument()
    expect(screen.queryByText(/To-dos remaining:/)).not.toBeInTheDocument()
    expect(api.fetchAdminSystemOverview).toHaveBeenCalledTimes(1)
  })

  it('词典中英键完全对应，所有固定文案都有非空英文值', () => {
    expect(Object.keys(adminOverviewChinese)).toEqual(Object.keys(adminOverviewEnglish))
    for (const [key, value] of Object.entries(adminOverviewEnglish)) {
      expect(value.trim(), key).not.toBe('')
      expect(value, key).not.toMatch(/[\p{Script=Han}]/u)
      const placeholders = (copy: string) => [...copy.matchAll(/{{(\w+)}}/g)].map((match) => match[1]).sort()
      expect(placeholders(value), key).toEqual(placeholders(key))
    }
  })
})
