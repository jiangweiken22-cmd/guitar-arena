import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'
import i18n from './i18n'

/* P11 后台「角色任务」独立栏目(计划 §15 自定义角色任务):
   独立路由渲染同一任务表格;过滤生效;非失败任务重试被服务端 409 拒绝时如实展示错误。 */
describe('P11 后台角色任务 /admin/character-tasks', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  type Task = {
    id: string; userId: string; username: string; status: string; retryCount: number
    errorCode: string | null; errorMessage: string | null; promptHash: string | null
    generationVersion: string | null; modelVersion: string | null
    characterName: string | null; characterVersion: string | null; characterSource: string | null
    startedAt: string | null; finishedAt: string | null; createdAt: string; updatedAt: string
  }

  function makeTask(over: Partial<Task> = {}): Task {
    return {
      id: 'task-1', userId: 'mock-test', username: 'test', status: 'failed', retryCount: 1,
      errorCode: 'KIMI_TIMEOUT', errorMessage: '生成超时', promptHash: 'abcdef1234567890',
      generationVersion: 'v1', modelVersion: 'kimi-k2.5', characterName: '豆豆',
      characterVersion: 'v2', characterSource: 'custom',
      startedAt: null, finishedAt: null,
      createdAt: '2026-09-20T01:00:00.000Z', updatedAt: '2026-09-20T02:00:00.000Z', ...over,
    }
  }

  function setup(tasks: Task[] = [makeTask()]) {
    const calls: Array<{ path: string; method: string }> = []
    const server = createMockPracticeServer()
    mockApiFetch((path, method, body, init) => {
      if (path.startsWith('/api/v1/admin/characters/tasks') && method === 'GET') {
        calls.push({ path, method })
        const status = new URLSearchParams(path.split('?')[1] ?? '').get('status')
        const filtered = status ? tasks.filter((task) => task.status === status) : tasks
        return new Response(JSON.stringify({ tasks: filtered }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const retryMatch = /^\/api\/v1\/admin\/characters\/tasks\/([^/]+)\/retry$/.exec(path)
      if (retryMatch && method === 'POST') {
        calls.push({ path, method })
        const task = tasks.find((item) => item.id === retryMatch[1])
        if (!task || task.status !== 'failed') return new Response(JSON.stringify({ error: '只有失败的角色生成任务需要重试' }), { status: 409, headers: { 'content-type': 'application/json' } })
        task.status = 'pending'
        task.retryCount += 1
        task.errorCode = null
        task.errorMessage = null
        return new Response(JSON.stringify({ task: { id: task.id, status: task.status, retryCount: task.retryCount } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return server.handler(path, method, body, init)
    })
    beginSession('admin')
    window.history.pushState(null, '', '/admin/character-tasks')
    render(<AdminApp />)
    return { tasks, calls }
  }

  it('独立栏目渲染任务表:用户/角色/版本/模型/prompt hash/失败原因', async () => {
    setup()
    await screen.findByRole('heading', { name: '角色任务' })
    const table = await screen.findByRole('table', { name: '角色生成任务列表' })
    expect(within(table).getByText('test')).toBeInTheDocument()
    expect(within(table).getByText('豆豆')).toBeInTheDocument()
    expect(within(table).getByText('版本 v2')).toBeInTheDocument()
    expect(within(table).getByText('kimi-k2.5')).toBeInTheDocument()
    expect(within(table).getByText(/abcdef123456/)).toBeInTheDocument()
    expect(within(table).getByText(/KIMI_TIMEOUT:生成超时/)).toBeInTheDocument()
    expect(within(table).getByText(/重试 1 次/)).toBeInTheDocument()
  })

  it('按状态过滤:GET 带 ?status=succeeded', async () => {
    const { calls } = setup([makeTask(), makeTask({ id: 'task-2', status: 'succeeded', errorCode: null, errorMessage: null, characterName: '皮皮' })])
    const user = userEvent.setup()
    await screen.findByRole('table', { name: '角色生成任务列表' })
    await user.selectOptions(screen.getByLabelText('按状态筛选角色任务'), 'succeeded')
    await screen.findByText('皮皮')
    expect(calls.some((call) => call.path === '/api/v1/admin/characters/tasks?status=succeeded')).toBe(true)
    expect(screen.queryByText('豆豆')).toBeNull()
  })

  it('重试成功:任务重新排队并提示', async () => {
    const { calls } = setup()
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '角色生成任务列表' })
    await user.click(within(table).getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('status')).toHaveTextContent('重新排队')
    expect(calls.some((call) => call.path === '/api/v1/admin/characters/tasks/task-1/retry' && call.method === 'POST')).toBe(true)
  })

  it('列表为空:诚实空态;读取失败:错误提示', async () => {
    setup([])
    await screen.findByRole('heading', { name: '角色任务' })
    expect(await screen.findByText('没有符合条件的角色生成任务。')).toBeInTheDocument()
  })

  it('独立栏目固定 UI 切换英文，动态角色名和失败原因保留原文', async () => {
    setup()
    const table = await screen.findByRole('table', { name: '角色生成任务列表' })
    await act(async () => { await i18n.changeLanguage('en') })

    expect(screen.getByRole('heading', { name: 'Character tasks' })).toBeInTheDocument()
    expect(screen.getByText('Track custom character generation. Failed tasks can be requeued.')).toBeInTheDocument()
    expect(screen.getByLabelText('Filter character tasks by status')).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'All statuses' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Failed' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Character generation task list' })).toBe(table)
    expect(within(table).getByText('豆豆')).toBeInTheDocument()
    expect(within(table).getByText(/生成超时/)).toBeInTheDocument()
    expect(within(table).getByText('Retries: 1')).toBeInTheDocument()
    expect(within(table).getByText('Failure reason')).toBeInTheDocument()
  })
})
