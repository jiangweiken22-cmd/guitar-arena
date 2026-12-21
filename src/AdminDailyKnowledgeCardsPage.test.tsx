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

describe('后台每日知识卡任务 /admin/daily-knowledge-cards', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })
  afterEach(() => cleanup())

  it('按用户和状态筛选任务并重试失败卡片', async () => {
    const calls: Array<{ path: string; method: string; body: Record<string, unknown> }> = []
    const failedTask = {
      id: 'card-1', userId: 'student-1', username: 'test', date: '2026-10-14', topicId: 'six-strings',
      topic: { id: 'six-strings', title: '为什么吉他有六根弦', category: 'guitar-parts' },
      characters: [{ id: 'pangda', name: '胖哒', role: 'protagonist' }], status: 'failed', retryCount: 1,
      errorCode: 'MINIMAX_RATE_LIMIT', errorMessage: '图片服务繁忙', imageReady: false,
      imageMimeType: null, width: null, height: null, isFavorite: false, modelVersion: null, promptHash: null,
      createdAt: '2026-10-14T02:00:00.000Z', updatedAt: '2026-10-14T02:05:00.000Z',
    }
    const server = createMockPracticeServer()
    mockApiFetch((path, method, body, init) => {
      calls.push({ path, method, body })
      if (path === '/api/v1/admin/daily-knowledge-topics' && method === 'GET') {
        return new Response(JSON.stringify({ topics: [{
          id: 'six-strings', title: '为什么吉他有六根弦', category: '吉他构造', difficulty: '入门',
          verifiedFact: '吉他通常有六根弦。', sourceNote: '测试来源', reviewStatus: 'approved', baseActive: true, active: true,
        }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (path === '/api/v1/admin/daily-knowledge-cards' && method === 'GET') {
        return new Response(JSON.stringify({ tasks: [failedTask], statuses: ['queued', 'generating', 'ready', 'failed'] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (path === '/api/v1/admin/daily-knowledge-cards/card-1/retry' && method === 'POST') {
        const task = { ...failedTask, status: 'generating', retryCount: 2 }
        return new Response(JSON.stringify({ task, card: { id: task.id, status: 'generating' } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return server.handler(path, method, body, init)
    })
    beginSession('admin')
    window.history.pushState(null, '', '/admin/daily-knowledge-cards')
    render(<AdminApp />)

    const user = userEvent.setup()
    await screen.findByRole('heading', { name: '每日知识卡任务' })
    expect(await screen.findByRole('table', { name: '每日知识卡任务列表' })).toBeInTheDocument()
    const status = screen.getByLabelText('按状态筛选每日知识卡任务')
    await user.selectOptions(status, 'failed')
    const filteredCall = calls.filter((call) => call.path.startsWith('/api/v1/admin/daily-knowledge-cards?')).at(-1)
    expect(filteredCall?.path).toContain('status=failed')
    const topic = await screen.findByRole('combobox', { name: '按主题筛选每日知识卡任务' })
    await user.selectOptions(topic, 'six-strings')
    const topicFilteredCall = calls.filter((call) => call.path.startsWith('/api/v1/admin/daily-knowledge-cards?')).at(-1)
    expect(topicFilteredCall?.path).toContain('topicId=six-strings')
    await user.click(within(screen.getByRole('table', { name: '每日知识卡任务列表' })).getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('status')).toHaveTextContent('已重新处理「为什么吉他有六根弦」')
    expect(calls.some((call) => call.path === '/api/v1/admin/daily-knowledge-cards/card-1/retry')).toBe(true)
    expect(await within(screen.getByRole('table', { name: '每日知识卡任务列表' })).findByText('生成中')).toBeInTheDocument()
  })
})
