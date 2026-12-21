import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { beginSession } from './domain/accounts'
import { API_BASE } from './lib/api/client'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'

/* P5 后台「视频与点评」页(规格 §3.3 + §5.2):
   全部记录(过滤/详情/隐藏错误点评/重新点评) + 重复记录检查(候选人工确认关联/撤销,绝不物理删除)。 */
describe('P5 后台视频与点评页 /admin/videos', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  type MockServer = ReturnType<typeof createMockPracticeServer>

  /** 直接走 mock 建一份视频档案;给 summary 时顺带完成一版 AI 点评。 */
  async function seedArchive(server: MockServer, input: { uploadId: string; title: string; summary?: string; withMedia?: boolean }) {
    const create = await fetch(`${API_BASE}/videos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': `seed-${input.uploadId}` },
      body: JSON.stringify({ clientUploadId: input.uploadId, title: input.title }),
    })
    expect(create.status).toBe(201)
    const { video } = await create.json() as { video: { id: string } }
    if (input.withMedia !== false) {
      const put = await fetch(`${API_BASE}/videos/${video.id}/media`, {
        method: 'PUT',
        headers: { 'content-type': 'video/mp4' },
        body: new Blob(['x'.repeat(128)], { type: 'video/mp4' }),
      })
      expect(put.status).toBe(201)
    }
    if (input.summary) {
      server.setAutoVideoReview({ kind: 'succeed', review: { summary: input.summary, strengths: [], improvements: [] } })
      const jobRes = await fetch(`${API_BASE}/videos/${video.id}/reviews`, {
        method: 'POST', headers: { 'idempotency-key': `job-${input.uploadId}` },
      })
      expect(jobRes.status).toBe(202)
      const { job } = await jobRes.json() as { job: { id: string } }
      await fetch(`${API_BASE}/video-review-jobs/${job.id}`) /* 轮询触发自动结算 */
    }
    return video.id
  }

  async function enterVideos() {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    window.history.pushState(null, '', '/admin/videos')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '视频与点评' })
    return server
  }

  /** 学员端「我的视频」列表(校验折叠与隐藏对学员侧的影响)。 */
  async function learnerCards() {
    const res = await fetch(`${API_BASE}/videos`)
    const { videos } = await res.json() as { videos: Array<{ title: string; aiComment: string | null; reviewCount: number; linkedDuplicateCount?: number }> }
    return videos
  }

  it('全部记录:列表渲染 + 媒体状态过滤;详情弹窗隐藏/恢复点评,学员端同步不可见', async () => {
    const server = await enterVideos()
    const user = userEvent.setup()
    await seedArchive(server, { uploadId: 'upload-aaa1', title: '欢乐颂 周一', summary: '整体很认真，节奏稳。' })
    await seedArchive(server, { uploadId: 'upload-bbb2', title: '小星星 周二' })
    await seedArchive(server, { uploadId: 'upload-ccc3', title: '未传文件的视频', withMedia: false })

    await user.click(screen.getByRole('button', { name: '查询' }))
    const table = await screen.findByRole('table', { name: '视频记录' })
    expect(within(table).getByText('欢乐颂 周一')).toBeInTheDocument()
    expect(within(table).getByText('小星星 周二')).toBeInTheDocument()
    expect(within(table).getByText('未传文件的视频')).toBeInTheDocument()
    expect(within(table).getAllByText('可播放')).toHaveLength(2)
    expect(within(table).getByText('未上传')).toBeInTheDocument()
    expect(within(table).getAllByText('已完成')).toHaveLength(1)

    /* 媒体状态过滤:只看「可播放」→ 未上传那行消失 */
    await user.selectOptions(screen.getByLabelText('媒体状态'), 'available')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await screen.findByRole('table', { name: '视频记录' })
    expect(within(screen.getByRole('table', { name: '视频记录' })).queryByText('未传文件的视频')).toBeNull()
    expect(within(screen.getByRole('table', { name: '视频记录' })).getByText('欢乐颂 周一')).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('媒体状态'), '')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await screen.findByRole('table', { name: '视频记录' })

    /* 详情 → 隐藏此版 → 学员端该卡 aiComment 变 null、reviewCount 变 0 */
    const row = within(screen.getByRole('table', { name: '视频记录' })).getByText('欢乐颂 周一').closest('tr')!
    await user.click(within(row).getByRole('button', { name: '详情' }))
    const dialog = await screen.findByRole('dialog', { name: '视频详情:欢乐颂 周一' })
    expect(within(dialog).getByText('点评版本(1)')).toBeInTheDocument()
    expect(within(dialog).getByText('整体很认真，节奏稳。')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '隐藏此版' }))
    expect(await within(dialog).findByText('已隐藏(学员不可见)')).toBeInTheDocument()
    expect(await screen.findByText(/已隐藏该版点评,学员端不再显示/)).toBeInTheDocument()
    let cards = await learnerCards()
    const hidden = cards.find((card) => card.title === '欢乐颂 周一')!
    expect(hidden.aiComment).toBeNull()
    expect(hidden.reviewCount).toBe(0)

    /* 恢复显示 → 学员端重新可见 */
    await user.click(within(dialog).getByRole('button', { name: '恢复显示' }))
    expect(await screen.findByText(/已恢复该版点评,学员端重新可见/)).toBeInTheDocument()
    cards = await learnerCards()
    expect(cards.find((card) => card.title === '欢乐颂 周一')!.aiComment).toBe('整体很认真，节奏稳。')
  })

  it('重复记录检查:同名同摘要出候选 → 人工确认关联 → 学员端折叠一张卡;撤销后恢复', async () => {
    const server = await enterVideos()
    const user = userEvent.setup()
    await seedArchive(server, { uploadId: 'upload-dup1', title: '欢乐颂', summary: '节奏稳定，按弦干净。' })
    await seedArchive(server, { uploadId: 'upload-dup2', title: '欢乐颂', summary: '节奏稳定，按弦干净。' })
    await seedArchive(server, { uploadId: 'upload-oth3', title: '欢乐颂', summary: '这次抢拍了，注意四分音符。' })
    expect((await learnerCards()).filter((card) => card.title === '欢乐颂')).toHaveLength(3)

    await user.click(screen.getByRole('tab', { name: '重复记录检查' }))
    const candidates = await screen.findByText('候选(须人工确认,不会自动合并)')
    expect(candidates).toBeInTheDocument()
    /* 同名但摘要不同的第三份不出候选 */
    expect(screen.queryByText('这次抢拍了，注意四分音符。')).toBeNull()
    expect(screen.getByText('同名 + 时间接近 + 摘要一致')).toBeInTheDocument()

    /* 确认关联 → 已确认关联表一行;学员端 3 张折成 2 张,主卡带合并计数 */
    await user.click(screen.getByRole('button', { name: /确认关联/ }))
    expect(await screen.findByText(/已建立关联/)).toBeInTheDocument()
    const linksTable = await screen.findByRole('table', { name: '已确认关联' })
    expect(within(linksTable).getAllByRole('row')).toHaveLength(2)
    let cards = await learnerCards()
    expect(cards.filter((card) => card.title === '欢乐颂')).toHaveLength(2)
    expect(cards.find((card) => card.linkedDuplicateCount === 1)).toBeDefined()

    /* 全部记录页主卡显示合并徽标 */
    await user.click(screen.getByRole('tab', { name: '全部记录' }))
    await user.click(screen.getByRole('button', { name: '查询' }))
    const table = await screen.findByRole('table', { name: '视频记录' })
    expect(within(table).getByText('已合并 1 份重复')).toBeInTheDocument()
    expect(within(table).getAllByText('欢乐颂')).toHaveLength(2)

    /* 撤销关联 → 学员端恢复 3 张 */
    await user.click(screen.getByRole('tab', { name: '重复记录检查' }))
    await user.click(await screen.findByRole('button', { name: '撤销关联' }))
    expect(await screen.findByText(/已撤销关联,两份记录恢复独立显示/)).toBeInTheDocument()
    cards = await learnerCards()
    expect(cards.filter((card) => card.title === '欢乐颂')).toHaveLength(3)
    expect(cards.every((card) => !card.linkedDuplicateCount)).toBe(true)
  })

  it('详情弹窗「重新点评」:创建新任务并落新版本点评,任务表可见', async () => {
    const server = await enterVideos()
    const user = userEvent.setup()
    await seedArchive(server, { uploadId: 'upload-rrr1', title: '欢乐颂 重评', summary: '第一版点评。' })

    await user.click(screen.getByRole('button', { name: '查询' }))
    const table = await screen.findByRole('table', { name: '视频记录' })
    await user.click(within(within(table).getByText('欢乐颂 重评').closest('tr')!).getByRole('button', { name: '详情' }))
    const dialog = await screen.findByRole('dialog', { name: '视频详情:欢乐颂 重评' })
    expect(within(dialog).getByText('点评版本(1)')).toBeInTheDocument()

    server.setAutoVideoReview({ kind: 'succeed', review: { summary: '第二版点评：这次更好了。', strengths: [], improvements: [] } })
    await user.click(within(dialog).getByRole('button', { name: '重新点评' }))
    expect(await screen.findByText(/已创建重新点评任务/)).toBeInTheDocument()
    expect(await within(dialog).findByText('点评版本(2)')).toBeInTheDocument()
    expect(within(dialog).getByText('第二版点评：这次更好了。')).toBeInTheDocument()
    const jobsTable = within(dialog).getByRole('table', { name: 'AI 任务' })
    expect(within(jobsTable).getByText('v2')).toBeInTheDocument()
    expect(within(jobsTable).getAllByText('已完成').length).toBeGreaterThan(0)

    /* 学员端最新一版自动可见 */
    const cards = await learnerCards()
    expect(cards.find((card) => card.title === '欢乐颂 重评')!.aiComment).toBe('第二版点评：这次更好了。')
  })
})
