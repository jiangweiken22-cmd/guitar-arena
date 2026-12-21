import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AdminSystemPage } from './components/admin/AdminSystemPage'
import i18n from './i18n'
import { adminSystemChinese, adminSystemEnglish } from './i18n/adminSystemResources'
import * as api from './lib/api/admin'
import { auditActionCategory } from './components/admin/auditLabels'

vi.mock('./lib/api/admin', async (original) => ({
  ...await original<typeof import('./lib/api/admin')>(),
  fetchAdminSystemHealth: vi.fn(), fetchAdminSystemOverview: vi.fn(), fetchAdminSystemDisk: vi.fn(),
  fetchAdminAuditLogs: vi.fn(), fetchAdminKimiCalls: vi.fn(), fetchAdminBackups: vi.fn(),
  previewAdminCleanup: vi.fn(), runAdminCleanup: vi.fn(), createAdminBackup: vi.fn(),
}))

const health: api.AdminSystemHealth = {
  status: 'ok', startedAt: '2026-10-16T00:00:00Z', uptimeSeconds: 3600,
  db: { path: '/data/app.sqlite', bytes: 1024 }, tables: { users: 2 },
  kimi24h: { total: 1, succeeded: 1, failed: 0 }, providers24h: {
    kimi: { total: 1, succeeded: 1, failed: 0 }, minimax: { total: 0, succeeded: 0, failed: 0 },
  },
  ops: { aiPaused: false, maintenance: false },
  env: {
    api: { host: '127.0.0.1', port: 3000 }, paths: { dataDir: '/data', db: '/data/app.sqlite', media: '/media', backups: '/backups' },
    https: { forwardedProto: 'https', secureCookie: true, note: 'HTTPS note from API' },
    upstream: {
      kimiBaseUrlSource: 'default', kimiKeySource: null,
      minimax: { configured: true, keySource: 'env', model: 'image-model-live', modelSource: 'env', baseUrl: 'https://provider.example', baseUrlSource: 'env' },
    },
    secrets: { configMasterKeySource: 'env', configMasterKeyAvailable: true },
  },
}

const overview: api.AdminSystemOverview = {
  today: { activeLearners: 1, practiceSessions: 2 }, videos: { pendingReview: 0 },
  aiTasks: { review: { queued: 1, running: 0, failed24h: 0 }, assets: { queued: 0, running: 1, failed: 0 } },
  gifts: { pending: 0 }, kimi: { calls24h: 1, tokens24h: 2, failed24h: 0, monthTokens: 2, monthlyBudget: 10 },
  storage: { mediaBytes: 4, expiredPending: 0 }, backup: { lastAt: null, count: 0 }, ops: { aiPaused: false, maintenance: false },
}

const disk: api.AdminSystemDisk = {
  data: { path: '/data', bytes: 1024 }, media: { path: '/media', bytes: 2048 }, backups: { path: '/backups', bytes: 512 },
  disk: { totalBytes: 10000, freeBytes: 5000, availableBytes: 5000 },
}

async function language(locale: 'zh' | 'en') {
  await act(async () => { await i18n.changeLanguage(locale) })
}

describe('后台系统页中英文', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh')
    vi.clearAllMocks()
    vi.mocked(api.fetchAdminSystemHealth).mockResolvedValue(health)
    vi.mocked(api.fetchAdminSystemOverview).mockResolvedValue(overview)
    vi.mocked(api.fetchAdminSystemDisk).mockResolvedValue(disk)
    vi.mocked(api.fetchAdminBackups).mockResolvedValue([])
    vi.mocked(api.fetchAdminKimiCalls).mockResolvedValue([{
      id: 'call-1', userId: 'user-1', username: '动态用户名', assetId: null, provider: 'kimi', model: 'model-live', modelVersion: null,
      promptTokens: 1, completionTokens: 1, totalTokens: 2, costEstimate: null, status: 'failed', errorCode: 'UPSTREAM_ERROR', errorMessage: '动态错误详情', createdAt: '2026-10-16T01:02:03Z',
    }])
    vi.mocked(api.fetchAdminAuditLogs).mockResolvedValue({
      logs: [{ id: 'log-1', action: 'admin.cleanup', targetUserId: 'target-live', payloadJson: '{"path":"/dynamic"}', createdAt: '2026-10-16T01:02:03Z', actorUsername: '动态操作者', actorDisplayName: '动态显示名', result: 'succeeded' }],
      total: 1, page: 1, pageSize: 20, actors: [],
    })
  })

  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('切换语言只重译固定界面，保留 API 值且不重复请求', async () => {
    render(<AdminSystemPage />)
    expect(await screen.findByRole('heading', { name: '审计和系统' })).toBeInTheDocument()
    expect(screen.getByText('动态用户名')).toBeInTheDocument()
    expect(screen.getByText('动态显示名')).toBeInTheDocument()
    const calls = screen.getByRole('table', { name: 'Kimi 调用记录' })
    expect(calls).toHaveTextContent('动态错误详情')
    await language('en')
    expect(screen.getByRole('heading', { name: 'Audit and system' })).toBeInTheDocument()
    expect(screen.getByText('Operational controls')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Kimi call records' })).toBe(calls)
    expect(screen.getByText('动态用户名')).toBeInTheDocument()
    expect(calls).toHaveTextContent('动态错误详情')
    expect(screen.queryByText('Dynamic display name')).not.toBeInTheDocument()
    expect(api.fetchAdminSystemHealth).toHaveBeenCalledTimes(1)
    expect(api.fetchAdminSystemOverview).toHaveBeenCalledTimes(1)
    expect(api.fetchAdminSystemDisk).toHaveBeenCalledTimes(1)
    expect(api.fetchAdminKimiCalls).toHaveBeenCalledTimes(1)
    expect(api.fetchAdminAuditLogs).toHaveBeenCalledTimes(1)
  })

  it('keeps daily knowledge audit filters and their pending request while translating options, chips and applied summaries', async () => {
    const user = userEvent.setup()
    const base = {
      id: 'daily-log', action: 'admin.daily-knowledge-topic-toggle', targetUserId: null, payloadJson: '{"title":"主题原名"}',
      createdAt: '2026-10-18T01:02:03Z', actorUsername: '动态操作者', result: 'succeeded' as const,
    }
    const response = { logs: [base], total: 1, page: 1, pageSize: 20, actors: [] }
    let resolve!: (value: typeof response) => void
    const pending = new Promise<typeof response>((done) => { resolve = done })
    vi.mocked(api.fetchAdminAuditLogs).mockResolvedValueOnce(response).mockReturnValueOnce(pending)
    render(<AdminSystemPage section="audit" />)
    await screen.findByRole('table', { name: '审计日志' })
    await user.selectOptions(screen.getByLabelText('按操作类型筛选审计日志'), base.action)
    await user.click(screen.getByRole('button', { name: '筛选', exact: true }))
    await language('en')
    const actionSelect = screen.getByLabelText('Filter by action typeAudit log')
    expect(actionSelect).toHaveValue(base.action)
    expect(within(actionSelect).getByRole('option', { name: 'Toggle daily knowledge topic availability' })).toBeInTheDocument()
    expect(within(actionSelect).getByRole('option', { name: 'Retry daily knowledge card generation' })).toBeInTheDocument()
    expect(screen.getByText('Page 1 · 1 records (Filters: Toggle daily knowledge topic availability)')).toBeInTheDocument()
    expect(api.fetchAdminAuditLogs).toHaveBeenCalledTimes(2)
    expect(api.fetchAdminAuditLogs).toHaveBeenLastCalledWith(expect.objectContaining({ action: base.action }))
    await act(async () => { resolve(response) })
    expect(within(screen.getByRole('table', { name: 'Audit log' })).getByText('Toggle daily knowledge topic availability')).toHaveClass('admin-chip-content')
    expect(screen.getByText('动态操作者')).toBeInTheDocument()
    expect(screen.getByText(/主题原名/)).toBeInTheDocument()
    const retry = 'admin.daily-knowledge-card-retry'
    vi.mocked(api.fetchAdminAuditLogs).mockResolvedValue({ ...response, logs: [{ ...base, action: retry }] })
    await user.selectOptions(actionSelect, retry)
    await user.click(screen.getByRole('button', { name: 'Filter', exact: true }))
    expect(await within(screen.getByRole('table', { name: 'Audit log' })).findByText('Retry daily knowledge card generation')).toHaveClass('admin-chip-content')
    expect(screen.getByText('Page 1 · 1 records (Filters: Retry daily knowledge card generation)')).toBeInTheDocument()
    await language('zh')
    expect(screen.getByLabelText('按操作类型筛选审计日志')).toHaveValue(retry)
    expect(screen.getByText('第 1 页 · 共 1 条（筛选：重试每日知识卡生成）')).toBeInTheDocument()
    expect(api.fetchAdminAuditLogs).toHaveBeenCalledTimes(3)
    expect(auditActionCategory(base.action)).toBe('content')
    expect(auditActionCategory(retry)).toBe('content')
    expect(auditActionCategory('admin.daily-unregistered-action')).toBe('other')
  })

  it('词典键完全对应且英文固定文案不含中文', () => {
    expect(Object.keys(adminSystemChinese).sort()).toEqual(Object.keys(adminSystemEnglish).sort())
    for (const [key, value] of Object.entries(adminSystemEnglish)) {
      expect(value.trim(), key).not.toBe('')
      expect(value, key).not.toMatch(/[\p{Script=Han}]/u)
      const placeholders = (copy: string) => [...copy.matchAll(/{{(\w+)}}/g)].map((match) => match[1]).sort()
      expect(placeholders(value), key).toEqual(placeholders(key))
    }
  })

  it('retranslates interpolated cleanup notices and their nested failure suffix, retaining one pending request', async () => {
    const user = userEvent.setup()
    const preview: api.AdminCleanupResult = { rowsCleared: 2, orphansRemoved: 1, bytes: 3072, cleanErrors: 0, dryRun: true }
    vi.mocked(api.previewAdminCleanup).mockResolvedValue(preview)
    let resolve!: (value: api.AdminCleanupResult) => void
    vi.mocked(api.runAdminCleanup).mockReturnValue(new Promise((done) => { resolve = done }))
    render(<AdminSystemPage section="system" />)
    await screen.findByText('运行正常')
    await user.click(screen.getByRole('button', { name: '预览清理' }))
    expect(await screen.findByText('预览完成：可清理 3 项，约 3.0 KB。')).toBeInTheDocument()
    await language('en')
    expect(screen.getByText('Preview complete: 3 items can be cleaned up, about 3.0 KB.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Run cleanup…' }))
    const dialog = screen.getByRole('alertdialog')
    await user.type(within(dialog).getByRole('textbox'), 'CLEAN')
    await user.click(within(dialog).getByRole('button', { name: 'Confirm cleanup' }))
    await language('zh')
    expect(within(screen.getByRole('alertdialog')).getByRole('button', { name: '处理中…' })).toBeDisabled()
    expect(api.runAdminCleanup).toHaveBeenCalledTimes(1)
    await act(async () => { resolve({ ...preview, cleanErrors: 1 }) })
    expect(screen.getByRole('status')).toHaveTextContent('清理完成：删除 2 条过期记录、1 个孤儿文件，释放 3.0 KB；1 项删除失败，将在下轮重试。')
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent('Cleanup complete: deleted 2 expired records and 1 orphan files, freeing 3.0 KB; 1 deletions failed and will be retried next round.')
    expect(api.previewAdminCleanup).toHaveBeenCalledTimes(1)
    expect(api.runAdminCleanup).toHaveBeenCalledTimes(1)
  })
})
