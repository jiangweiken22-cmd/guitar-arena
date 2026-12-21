import React from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, getRecord } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'
import { seedExampleScoreForTest } from './test/seedScore'

describe('练吉他学员主流程', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-18T06:00:00Z'))
    await clearLocalData()
    beginSession('ken')
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
    await seedExampleScoreForTest()
  })

  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('records a timed practice check-in and opens the score timer flow', async () => {
    // 规格 P8:计时打卡是唯一日常达标入口——先种入 30 分钟计时,走练习页打卡
    const endedAt = new Date(Date.now() - 1000).toISOString()
    const startedAt = new Date(Date.parse(endedAt) - 30 * 60_000).toISOString()
    window.localStorage.setItem('tingxian-practice-timer:ken:seeded-example-score-key', JSON.stringify({
      sessionId: 'main-flow-observed', userId: 'ken', scoreKey: 'seeded-example-score-key',
      startedAt, elapsedSeconds: 1800, lastActiveAtMs: Date.parse(endedAt), running: false, paused: true,
      saved: false, activityEvidenceVersion: 1, goalActiveIntervals: [{ startedAt, endedAt }],
    }))
    mockApiFetch(createMockPracticeServer().handler)
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getByRole('button', { name: '今日弹奏' }))
    await user.click(screen.getByRole('button', { name: '继续今日练习' }))
    expect(await screen.findByRole('heading', { name: '看着谱，练起来' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
    await user.click(await screen.findByRole('button', { name: '完成今日打卡' }))

    expect(await screen.findByText(/^已完成今日打卡/, {}, { timeout: 5_000 })).toHaveTextContent('已完成今日打卡')
    expect(screen.getAllByText(/积分/).length).toBeGreaterThan(0)

    // 打卡后计时器重置,可再次开始;全程无麦克风/校准/实时跟弹残留
    expect(screen.getByRole('button', { name: '开始计时' })).toBeInTheDocument()
    expect(screen.queryByText(/麦克风|校准|实时跟弹/)).toBeNull()
  })

  it('shows the bundled example as its self-generated score image without redistributing an external score image or video', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])

    expect(await screen.findByRole('region', { name: '当前曲谱' })).toBeInTheDocument()
    /* 内置示例态(2026-10-02 起):展示 MiniMax 自生成并登记发布白名单的《欢乐颂》谱面图,
       原创素材不涉及外部版权谱图分发;素材加载失败时前端回退已确认草稿的六线谱(见 ui-honesty)。 */
    const exampleArt = screen.getByRole('img', { name: 'Beethoven · 欢乐颂曲谱' })
    expect(exampleArt).toHaveAttribute('src', expect.stringContaining('score-example-ode-joy-20261002.png'))
    expect(screen.queryByRole('table', { name: '六线谱' })).not.toBeInTheDocument()
    await user.click((await screen.findAllByRole('button', { name: /上传新曲谱/ }))[0])
    expect(await screen.findByRole('heading', { name: '拍下你的曲谱' })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /示例六线谱/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '用此曲开始练习' })).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: '首页' })[0])
    await user.click(await screen.findByRole('button', { name: '练习' }))
    await user.click(await screen.findByRole('button', { name: /上传弹奏视频/ }))
    expect(await screen.findByRole('heading', { name: '上传一段弹奏视频，听听看' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '内置标准示范视频' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('选择弹奏视频')).toBeInTheDocument()
  })

  it('saves a manually described score before opening its timer practice', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click((await screen.findAllByRole('button', { name: /上传新曲谱/ }))[0])
    await user.upload(screen.getByLabelText('上传曲谱照片或 PDF'), new File(['png'], 'sunny-day.png', { type: 'image/png' }))
    await user.clear(screen.getByLabelText('曲目名称'))
    await user.type(screen.getByLabelText('曲目名称'), '阳光练习')
    await user.click(screen.getByText('单音音高').closest('label')!)
    await user.click(screen.getByRole('button', { name: '保存曲谱，去练习' }))

    expect(await screen.findByRole('heading', { name: '看着谱，练起来' })).toBeInTheDocument()
    // 当前曲目标题来自 IndexedDB 异步读取，需等待渲染
    expect((await screen.findAllByText('阳光练习')).length).toBeGreaterThan(0)
    await expect.poll(async () => getRecord<{ title: string; detectedTechniqueIds: string[]; verifiableTechniqueIds: string[] }>('scores', 'current')).toMatchObject({
      title: '阳光练习',
      detectedTechniqueIds: ['single-note'],
      verifiableTechniqueIds: [],
    })
  })

  it('keeps a Kimi-recognized score after proofreading, with candidate techniques attached', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click((await screen.findAllByRole('button', { name: /上传新曲谱/ }))[0])
    await user.upload(screen.getByLabelText('上传曲谱照片或 PDF'), new File(['png'], 'strum.png', { type: 'image/png' }))
    await user.click(await screen.findByRole('button', { name: /Kimi 识谱/ }))

    // 服务端识谱草稿进入校对器:needsReview 徽标 + 默认可编辑字段
    const panel = await screen.findByRole('region', { name: '识谱校对' })
    expect(panel).toHaveTextContent('需要确认')
    expect(screen.getByLabelText('和弦进行')).toHaveValue('C、G')
    await user.click(screen.getByRole('button', { name: '确认保存' }))

    expect(await screen.findByRole('heading', { name: '看着谱，练起来' })).toBeInTheDocument()
    // 服务端补丁是离线优先的后台同步，等待同一条曲谱完成确认，避免把合法异步误报为 draft。
    await expect.poll(() => {
      const row = [...server.state.scores.values()].find((entry) => entry.title === 'strum')
      return (row?.draft as { status?: string } | undefined)?.status
    }).toBe('confirmed')
    await expect.poll(async () => getRecord<{ detectedTechniqueIds: string[]; recognition?: { status?: string } }>('scores', 'current')).toMatchObject({
      detectedTechniqueIds: ['single-note'],
      recognition: { status: 'confirmed' },
    })
  })

  it('keeps six primary navigation controls named and secondary destinations reachable', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    for (const name of ['首页', '伙伴', '目标', '奖杯', '技能', '奖励']) {
      expect(screen.getAllByRole('button', { name }).length).toBeGreaterThan(0)
    }
    expect(screen.getAllByRole('button', { name: '设置' }).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '练习' })).toBeInTheDocument()
  })

  it('retires the practice poster entry and redirects #poster and #posterLegacy back to home', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    expect(await screen.findByRole('heading', { name: '看着谱，练起来' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /海报分享|演出海报|海报工作区/ })).toBeNull()

    act(() => {
      window.history.pushState(null, '', '#poster')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#home')
    expect(screen.queryByRole('heading', { name: '海报双卡工作区' })).toBeNull()

    act(() => {
      window.history.pushState(null, '', '#posterLegacy')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#home')
  })
})
