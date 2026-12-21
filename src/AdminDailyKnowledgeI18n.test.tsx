import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AdminDailyKnowledgeCardsPage } from './components/admin/AdminDailyKnowledgeCardsPage'
import { AdminDailyKnowledgeTopicsPage } from './components/admin/AdminDailyKnowledgeTopicsPage'
import i18n from './i18n'
import { dailyKnowledgeSourceFixture as sourceReference } from './test/dailyKnowledgeSourceFixture'
import {
  fetchAdminDailyKnowledgeCardTasks, fetchAdminDailyKnowledgeTopics, fetchAdminUsers,
  retryAdminDailyKnowledgeCard, toggleAdminDailyKnowledgeTopic,
  type AdminDailyKnowledgeCardTask, type AdminDailyKnowledgeTopic,
} from './lib/api/admin'

vi.mock('./lib/api/admin', () => ({
  fetchAdminDailyKnowledgeCardTasks: vi.fn(), fetchAdminDailyKnowledgeTopics: vi.fn(), fetchAdminUsers: vi.fn(),
  retryAdminDailyKnowledgeCard: vi.fn(), toggleAdminDailyKnowledgeTopic: vi.fn(),
}))

const topic: AdminDailyKnowledgeTopic = {
  id: 'open-strings', title: '空弦音名', category: '吉他构造', difficulty: '入门',
  verifiedFact: '空弦音是 E A D G B E。', sourceNote: '调音教材', reviewStatus: 'approved', baseActive: true, active: true,
}
const task: AdminDailyKnowledgeCardTask = {
  id: 'card-1', userId: 'student-1', username: '学员原名', date: '2026-10-16', topicId: topic.id, topic,
  characters: [], status: 'failed', retryCount: 1, errorCode: 'IMAGE_BUSY', errorMessage: '图片服务繁忙',
  imageReady: false, imageMimeType: null, width: null, height: null, isFavorite: false, modelVersion: null,
  promptHash: null, createdAt: '2026-10-16T01:00:00Z', updatedAt: '2026-10-16T01:00:00Z',
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
async function language(value: 'en' | 'zh') {
  await act(async () => { await i18n.changeLanguage(value) })
}

describe('每日知识卡后台固定 UI 中英文', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    await i18n.changeLanguage('zh')
    vi.mocked(fetchAdminDailyKnowledgeTopics).mockResolvedValue({ topics: [topic] })
    vi.mocked(fetchAdminDailyKnowledgeCardTasks).mockResolvedValue({ tasks: [task], statuses: ['queued', 'generating', 'ready', 'failed'] })
    vi.mocked(fetchAdminUsers).mockResolvedValue([{ id: 'student-1', username: task.username }] as Awaited<ReturnType<typeof fetchAdminUsers>>)
  })
  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('任务切语言保留四项筛选和进行中重试，不重复请求，不翻译返回文本', async () => {
    const pending = deferred<Awaited<ReturnType<typeof retryAdminDailyKnowledgeCard>>>()
    vi.mocked(retryAdminDailyKnowledgeCard).mockReturnValue(pending.promise)
    render(<AdminDailyKnowledgeCardsPage />)
    const user = userEvent.setup()
    await screen.findByRole('table', { name: '每日知识卡任务列表' })
    await user.selectOptions(screen.getByLabelText('按用户筛选每日知识卡任务'), 'student-1')
    await user.selectOptions(screen.getByLabelText('按状态筛选每日知识卡任务'), 'failed')
    await user.selectOptions(screen.getByLabelText('按主题筛选每日知识卡任务'), topic.id)
    fireEvent.change(screen.getByLabelText('按日期筛选每日知识卡任务'), { target: { value: task.date } })
    await waitFor(() => expect(fetchAdminDailyKnowledgeCardTasks).toHaveBeenLastCalledWith({ userId: 'student-1', status: 'failed', topicId: topic.id, date: task.date }))
    await user.click(within(screen.getByRole('table')).getByRole('button', { name: '重试' }))
    const fetchCount = vi.mocked(fetchAdminDailyKnowledgeCardTasks).mock.calls.length

    await language('en')
    expect(screen.getByRole('heading', { name: 'Daily knowledge card tasks' })).toBeInTheDocument()
    expect(screen.getByLabelText('Filter daily knowledge card tasks by user')).toHaveValue('student-1')
    expect(screen.getByLabelText('Filter daily knowledge card tasks by status')).toHaveValue('failed')
    expect(screen.getByLabelText('Filter daily knowledge card tasks by topic')).toHaveValue(topic.id)
    expect(screen.getByLabelText('Filter daily knowledge card tasks by date')).toHaveValue(task.date)
    expect(screen.getByRole('button', { name: 'Processing…' })).toBeDisabled()
    const table = screen.getByRole('table', { name: 'Daily knowledge card task list' })
    expect(table).toHaveTextContent(task.username)
    expect(table).toHaveTextContent(topic.title)
    expect(table).toHaveTextContent('IMAGE_BUSY: 图片服务繁忙')
    expect(within(table).getByText('Failed').closest('td')).toHaveAttribute('data-label', 'Status')
    expect(fetchAdminDailyKnowledgeCardTasks).toHaveBeenCalledTimes(fetchCount)
    expect(retryAdminDailyKnowledgeCard).toHaveBeenCalledTimes(1)
    expect(fetchAdminDailyKnowledgeTopics).toHaveBeenCalledTimes(1)
    expect(fetchAdminUsers).toHaveBeenCalledTimes(1)

    await act(async () => { pending.resolve({ task: { ...task, status: 'generating', retryCount: 2 }, card: {} }) })
    expect(await screen.findByRole('status')).toHaveTextContent(`Reprocessed the daily knowledge card task for “${topic.title}”.`)
    expect(within(table).getByText('Generating')).toBeInTheDocument()
    await language('zh')
    expect(screen.getByRole('status')).toHaveTextContent(`已重新处理「${topic.title}」`)
    expect(screen.getByLabelText('按状态筛选每日知识卡任务')).toHaveValue('failed')
    expect(retryAdminDailyKnowledgeCard).toHaveBeenCalledWith(task.id)
  })

  it('主题切语言保留搜索和进行中停用，成功提示随语言变化，事实与来源保持原文', async () => {
    const pending = deferred<Awaited<ReturnType<typeof toggleAdminDailyKnowledgeTopic>>>()
    vi.mocked(toggleAdminDailyKnowledgeTopic).mockReturnValue(pending.promise)
    render(<AdminDailyKnowledgeTopicsPage />)
    const user = userEvent.setup()
    await screen.findByRole('table')
    await user.type(screen.getByLabelText('搜索每日知识主题'), topic.sourceNote)
    await user.click(screen.getByRole('button', { name: '停用' }))

    await language('en')
    expect(screen.getByLabelText('Search daily knowledge topics')).toHaveValue(topic.sourceNote)
    expect(screen.getByRole('button', { name: 'Disable' })).toBeDisabled()
    const table = screen.getByRole('table', { name: `${topic.category} daily knowledge topic list` })
    expect(within(table).getByRole('columnheader', { name: 'Knowledge fact' })).toBeInTheDocument()
    expect(within(table).getByText(topic.verifiedFact).closest('td')).toHaveAttribute('data-label', 'Knowledge fact')
    expect(table).toHaveTextContent(topic.difficulty)
    expect(table).toHaveTextContent(topic.sourceNote)
    expect(fetchAdminDailyKnowledgeTopics).toHaveBeenCalledTimes(1)
    expect(toggleAdminDailyKnowledgeTopic).toHaveBeenCalledTimes(1)

    await act(async () => { pending.resolve({ topic: { ...topic, active: false } }) })
    expect(await screen.findByRole('status')).toHaveTextContent(`Disabled the daily knowledge topic “${topic.title}”.`)
    expect(screen.getByRole('button', { name: 'Enable' })).toBeEnabled()
    await language('zh')
    expect(screen.getByRole('status')).toHaveTextContent(`已停用每日知识主题「${topic.title}」`)
    expect(screen.getByLabelText('搜索每日知识主题')).toHaveValue(topic.sourceNote)
    expect(toggleAdminDailyKnowledgeTopic).toHaveBeenCalledWith(topic.id, false)
  })

  it('主题和任务显示各自冻结的双语具名来源，切语言不重复读取', async () => {
    const sourced = { ...topic, sourceReferences: [sourceReference], translations: { en: {
      title: 'Reviewed rests', verifiedFact: 'Keep counting through the rest.', sourceNote: 'Music theory',
    } } }
    vi.mocked(fetchAdminDailyKnowledgeTopics).mockResolvedValue({ topics: [sourced] })
    vi.mocked(fetchAdminDailyKnowledgeCardTasks).mockResolvedValue({ tasks: [{ ...task, topic: { ...sourced,
      sourceReferences: [{ ...sourceReference, url: 'https://example.com/frozen-source' }] } }], statuses: ['failed'] })
    const mounted = render(<AdminDailyKnowledgeTopicsPage />)
    expect(await screen.findByRole('link', { name: '休止符时值' })).toHaveAttribute('href', sourceReference.url)
    await language('en')
    expect(screen.getByRole('link', { name: 'Rest Duration' })).toHaveAttribute('href', sourceReference.url)
    expect(screen.getByText('Keep counting through the rest.')).toBeInTheDocument()
    expect(screen.getByText('Evidence record')).toBeInTheDocument()
    expect(fetchAdminDailyKnowledgeTopics).toHaveBeenCalledTimes(1)
    mounted.unmount()
    render(<AdminDailyKnowledgeCardsPage />)
    expect(await screen.findByRole('link', { name: 'Rest Duration' })).toHaveAttribute('href', 'https://example.com/frozen-source')
    await language('zh')
    expect(screen.getByRole('link', { name: '休止符时值' })).toHaveAttribute('href', 'https://example.com/frozen-source')
    expect(fetchAdminDailyKnowledgeCardTasks).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: '生图' })).toBeNull()
  })

  it('任务读取中和空列表可切语言，来源待确认仍禁止重试', async () => {
    const pending = deferred<Awaited<ReturnType<typeof fetchAdminDailyKnowledgeCardTasks>>>()
    vi.mocked(fetchAdminDailyKnowledgeCardTasks).mockReturnValueOnce(pending.promise)
    render(<AdminDailyKnowledgeCardsPage />)
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent('Loading daily knowledge card tasks…')
    expect(screen.getByRole('button', { name: 'Refresh daily knowledge card tasks' })).toBeDisabled()
    await act(async () => { pending.resolve({ tasks: [], statuses: [] }) })
    expect(await screen.findByText('No daily knowledge card tasks match these filters.')).toBeInTheDocument()
    vi.mocked(fetchAdminDailyKnowledgeCardTasks).mockResolvedValueOnce({ tasks: [{ ...task, qualification: { status: 'pending' } }], statuses: ['failed'] })
    await userEvent.click(screen.getByRole('button', { name: 'Refresh daily knowledge card tasks' }))
    expect(await screen.findByText('The original practice source must be verified before regeneration.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    expect(retryAdminDailyKnowledgeCard).not.toHaveBeenCalled()
  })

  it('主题未知异常使用当前语言的本地错误，服务端错误原文不变，查询草稿保留', async () => {
    vi.mocked(toggleAdminDailyKnowledgeTopic).mockRejectedValueOnce({ unavailable: true })
    render(<AdminDailyKnowledgeTopicsPage />)
    await screen.findByRole('table')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '停用' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('操作失败，请稍后再试。')
    await language('en')
    expect(screen.getByRole('alert')).toHaveTextContent('The operation failed. Please try again later.')
    vi.mocked(toggleAdminDailyKnowledgeTopic).mockRejectedValueOnce(new Error('服务端返回：请联系管理员'))
    await user.click(screen.getByRole('button', { name: 'Disable' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('服务端返回：请联系管理员')
    await user.type(screen.getByLabelText('Search daily knowledge topics'), '不存在的主题')
    expect(screen.getByText('No matching topics.')).toBeInTheDocument()
    await language('zh')
    expect(screen.getByLabelText('搜索每日知识主题')).toHaveValue('不存在的主题')
    expect(screen.getByText('没有找到匹配的主题。')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('服务端返回：请联系管理员')
    expect(toggleAdminDailyKnowledgeTopic).toHaveBeenCalledTimes(2)
  })
})
