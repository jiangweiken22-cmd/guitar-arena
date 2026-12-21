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

describe('后台每日知识主题 /admin/daily-knowledge-topics', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })
  afterEach(() => cleanup())

  function setup(account = 'admin') {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    const topics = [
      { id: 'open-string', title: '空弦音名', category: 'tuning', difficulty: 'beginner', verifiedFact: '空弦音是 E A D G B E。', sourceNote: '调音教材', reviewStatus: 'approved', baseActive: true, active: true },
      { id: 'rhythm', title: '四分音符', category: 'rhythm', difficulty: 'beginner', verifiedFact: '四分音符用于记录时值。', sourceNote: '乐理教材', reviewStatus: 'approved', baseActive: true, active: false },
    ]
    const server = createMockPracticeServer()
    mockApiFetch((path, method, body, init) => {
      if (path === '/api/v1/admin/daily-knowledge-topics' && method === 'GET') {
        calls.push({ path, body })
        return new Response(JSON.stringify({ topics }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const toggle = /^\/api\/v1\/admin\/daily-knowledge-topics\/([^/]+)\/toggle$/.exec(path)
      if (toggle && method === 'POST') {
        calls.push({ path, body })
        const topic = topics.find((item) => item.id === toggle[1])!
        topic.active = body.active as boolean
        return new Response(JSON.stringify({ topic }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return server.handler(path, method, body, init)
    })
    beginSession(account)
    window.history.pushState(null, '', '/admin/daily-knowledge-topics')
    render(<AdminApp />)
    return calls
  }

  it('独立栏目可搜索并切换每日主题,旧漫画入口已退役', async () => {
    const calls = setup()
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: '每日知识主题' })
    expect(screen.getByRole('button', { name: '每日知识主题' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '漫画知识库' })).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('搜索每日知识主题'), '调音教材')
    const table = await screen.findByRole('table', { name: 'tuning每日知识主题列表' })
    expect(screen.queryByRole('table', { name: 'rhythm每日知识主题列表' })).toBeNull()
    await user.click(within(table).getByRole('button', { name: '停用' }))
    expect(await screen.findByRole('status')).toHaveTextContent('已停用每日知识主题「空弦音名」')
    expect(calls.find((call) => call.path.endsWith('/open-string/toggle'))?.body).toEqual({ active: false })
    expect(within(table).getByText('已停用')).toBeInTheDocument()
  })

  it('学员无法进入每日主题后台或请求选题列表', async () => {
    const calls = setup('test')
    expect(await screen.findByRole('heading', { name: '没有管理权限' })).toBeInTheDocument()
    expect(calls).toEqual([])
  })
})
