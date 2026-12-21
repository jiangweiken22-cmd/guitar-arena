import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AdminAssetsPage } from './components/admin/AdminAssetsPage'
import i18n from './i18n'
import { adminAssetsChinese, adminAssetsEnglish } from './i18n/adminAssetsResources'
import * as api from './lib/api/admin'

vi.mock('./lib/api/admin', async (original) => ({
  ...await original<typeof import('./lib/api/admin')>(),
  cancelAdminAssetTask: vi.fn(), fetchAdminAssetTasks: vi.fn(), fetchAdminUsers: vi.fn(),
  fetchGenerationLimits: vi.fn(), putGenerationLimits: vi.fn(), retryAdminAssetTask: vi.fn(),
}))

const task: api.AdminAssetTask = {
  id: 'task-1', userId: 'user-1', username: '学员原名', kind: 'daily-card', variant: 'portrait',
  status: 'failed', retryCount: 2, errorCode: 'UPSTREAM_TIMEOUT', errorMessage: '服务端原文错误',
  provider: 'provider-original', model: 'model-original', promptTokens: 100, completionTokens: 40, tokens: 140,
  startedAt: null, finishedAt: null, durationMs: 1250, createdAt: '2026-10-17T01:02:03Z', updatedAt: '2026-10-17T01:03:04Z',
}

async function language(value: 'zh' | 'en') {
  await act(async () => { await i18n.changeLanguage(value) })
}

function placeholders(value: string) {
  return [...value.matchAll(/{{(\w+)}}/g)].map((match) => match[1]).sort()
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('素材任务后台固定 UI 中英文', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    await i18n.changeLanguage('zh')
    vi.mocked(api.fetchAdminAssetTasks).mockResolvedValue([task])
    vi.mocked(api.fetchAdminUsers).mockResolvedValue([])
    vi.mocked(api.fetchGenerationLimits).mockResolvedValue({ dailyMaxTasks: 10, monthlyTokenBudget: 1000, perTaskMaxTokens: 100, concurrency: 2, maxRetries: 3 })
  })

  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('切换语言重译固定任务 UI，保留任务数据和服务端错误原文且不重新读取', async () => {
    render(<AdminAssetsPage />)
    const user = userEvent.setup()
    await screen.findByRole('table', { name: '素材任务列表' })
    await user.click(screen.getByRole('button', { name: '详情' }))
    const reads = vi.mocked(api.fetchAdminAssetTasks).mock.calls.length

    await language('en')

    expect(screen.getByRole('heading', { name: 'Asset tasks' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Asset task list' })).toHaveTextContent('学员原名')
    expect(screen.getByRole('table', { name: 'Asset task list' })).toHaveTextContent('daily-card')
    expect(screen.getByRole('table', { name: 'Asset task list' })).toHaveTextContent('服务端原文错误')
    expect(screen.getByLabelText('Filter by status')).toHaveTextContent('Pending')
    expect(screen.getByLabelText('Filter by status')).toHaveTextContent('Cancelled')
    expect(screen.getByText('Task details')).toBeInTheDocument()
    expect(screen.getByText('Tokens')).toBeInTheDocument()
    expect(screen.getAllByText('UPSTREAM_TIMEOUT: 服务端原文错误')).toHaveLength(2)
    expect(vi.mocked(api.fetchAdminAssetTasks)).toHaveBeenCalledTimes(reads)
  })

  it('空状态英文不再提及已退役漫画', async () => {
    vi.mocked(api.fetchAdminAssetTasks).mockResolvedValue([])
    render(<AdminAssetsPage />)
    const empty = await screen.findByRole('status', { name: '素材任务空状态' })
    await language('en')
    expect(screen.getByRole('status', { name: 'Asset tasks empty state' })).toBe(empty)
    expect(empty).toHaveTextContent('characters, posters or daily knowledge cards')
    expect(empty).not.toHaveTextContent(/comic/i)
  })

  it('词典键、变量和英文固定文案完整对应', () => {
    expect(Object.keys(adminAssetsChinese).sort()).toEqual(Object.keys(adminAssetsEnglish).sort())
    for (const [key, value] of Object.entries(adminAssetsEnglish)) {
      expect(value.trim(), key).not.toBe('')
      expect(value, key).not.toMatch(/[\p{Script=Han}]/u)
      expect(placeholders(value), key).toEqual(placeholders(key))
    }
  })

  it('retranslates completed notices and retains limit drafts, filters and one pending retry across languages', async () => {
    const user = userEvent.setup()
    const pending = deferred<Awaited<ReturnType<typeof api.retryAdminAssetTask>>>()
    vi.mocked(api.retryAdminAssetTask).mockReturnValue(pending.promise)
    render(<AdminAssetsPage />)
    await screen.findByRole('table', { name: '素材任务列表' })
    await user.selectOptions(screen.getByLabelText('按状态筛选'), 'failed')
    await user.click(screen.getByRole('button', { name: '编辑额度' }))
    fireEvent.change(screen.getByLabelText('每日任务上限'), { target: { value: '27' } })
    await user.click(screen.getByRole('button', { name: '重试', exact: true }))
    const reads = vi.mocked(api.fetchAdminAssetTasks).mock.calls.length
    await language('en')
    expect(screen.getByRole('button', { name: 'Retry', exact: true })).toBeDisabled()
    expect(screen.getByLabelText('Daily task limit')).toHaveValue(27)
    expect(screen.getByLabelText('Filter by status')).toHaveValue('failed')
    expect(api.fetchAdminAssetTasks).toHaveBeenCalledTimes(reads)
    expect(api.retryAdminAssetTask).toHaveBeenCalledExactlyOnceWith(task.id)
    await act(async () => { pending.resolve({ id: task.id, status: 'queued', retryCount: 3 }) })
    expect(screen.getByRole('status')).toHaveTextContent('Queued the task again (daily-card / portrait).')
    await language('zh')
    expect(screen.getByRole('status')).toHaveTextContent('已把任务重新排队（daily-card / portrait）。')
    expect(screen.getByLabelText('每日任务上限')).toHaveValue(27)
    expect(api.retryAdminAssetTask).toHaveBeenCalledTimes(1)
  })

  it('keeps a raw API error literal even when it matches a shared translation key', async () => {
    const user = userEvent.setup()
    vi.mocked(api.retryAdminAssetTask).mockRejectedValue(new Error('操作失败，请稍后再试。'))
    await language('en')
    render(<AdminAssetsPage />)
    const table = await screen.findByRole('table', { name: 'Asset task list' })
    await user.click(within(table).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('操作失败，请稍后再试。')
    await language('zh')
    expect(screen.getByRole('alert')).toHaveTextContent('操作失败，请稍后再试。')
  })
})
