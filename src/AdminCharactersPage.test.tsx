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

/* P11 后台「角色库」栏目(计划 §15 默认角色库 + 自定义角色任务子区):
   六默认角色渲染、启用/停用 toggle(幂等)、Kimi 提示词预览弹层;
   tasks 子区状态过滤(服务端 ?status=)、失败原因展示、失败任务重试。 */
describe('P11 后台角色库 /admin/characters', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  type Template = {
    templateId: string; name: string; personality: string; speciesOrType: string
    clothing: string; colorPalette: string; favoriteElements: string[]; prompt: string
    assetVersion: string; isProtagonistDefault: boolean; enabled: boolean
  }
  type Task = {
    id: string; userId: string; username: string; status: string; retryCount: number
    errorCode: string | null; errorMessage: string | null; promptHash: string | null
    generationVersion: string | null; modelVersion: string | null
    characterName: string | null; characterVersion: string | null; characterSource: string | null
    startedAt: string | null; finishedAt: string | null; createdAt: string; updatedAt: string
  }

  function makeTemplate(over: Partial<Template> = {}): Template {
    return {
      templateId: 'tpl-panda', name: '胖哒', personality: '温柔可靠', speciesOrType: '熊猫',
      clothing: '黄色连帽卫衣', colorPalette: '暖黄', favoriteElements: ['星星'],
      prompt: '生成原创吉他学习陪练角色「胖哒」…', assetVersion: 'v1',
      isProtagonistDefault: true, enabled: true, ...over,
    }
  }

  function makeTask(over: Partial<Task> = {}): Task {
    return {
      id: 'task-1', userId: 'mock-test', username: 'test', status: 'failed', retryCount: 0,
      errorCode: 'KIMI_TIMEOUT', errorMessage: '生成超时', promptHash: 'abcdef1234567890',
      generationVersion: 'v1', modelVersion: 'kimi-k2.5', characterName: '豆豆',
      characterVersion: 'v2', characterSource: 'custom',
      startedAt: null, finishedAt: null,
      createdAt: '2026-09-20T01:00:00.000Z', updatedAt: '2026-09-20T02:00:00.000Z', ...over,
    }
  }

  function setup(options: { templates?: Template[]; tasks?: Task[] } = {}) {
    const templates = options.templates ?? [
      makeTemplate(),
      makeTemplate({ templateId: 'tpl-qiqi', name: '奇奇', personality: '活泼好奇', speciesOrType: '小狐狸', isProtagonistDefault: false }),
    ]
    const tasks = options.tasks ?? [makeTask()]
    const calls: Array<{ path: string; method: string; body: Record<string, unknown> }> = []
    const server = createMockPracticeServer()
    mockApiFetch((path, method, body, init) => {
      if (path === '/api/v1/admin/characters/defaults' && method === 'GET') {
        return new Response(JSON.stringify({ templates }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const toggleMatch = /^\/api\/v1\/admin\/characters\/defaults\/([^/]+)\/toggle$/.exec(path)
      if (toggleMatch && method === 'POST') {
        calls.push({ path, method, body })
        const template = templates.find((item) => item.templateId === toggleMatch[1])
        if (!template) return new Response(JSON.stringify({ error: '默认角色模板不存在' }), { status: 404, headers: { 'content-type': 'application/json' } })
        const unchanged = template.enabled === body.enabled
        template.enabled = body.enabled as boolean
        return new Response(JSON.stringify({ template, ...(unchanged ? { unchanged: true } : {}) }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (path.startsWith('/api/v1/admin/characters/tasks') && method === 'GET') {
        calls.push({ path, method, body })
        const status = new URLSearchParams(path.split('?')[1] ?? '').get('status')
        const filtered = status ? tasks.filter((task) => task.status === status) : tasks
        return new Response(JSON.stringify({ tasks: filtered }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const retryMatch = /^\/api\/v1\/admin\/characters\/tasks\/([^/]+)\/retry$/.exec(path)
      if (retryMatch && method === 'POST') {
        calls.push({ path, method, body })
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
    window.history.pushState(null, '', '/admin/characters')
    render(<AdminApp />)
    return { templates, tasks, calls }
  }

  it('渲染默认角色表格:名称/性格/素材版本/默认主角标记', async () => {
    setup()
    await screen.findByRole('heading', { name: '角色库' })
    const table = await screen.findByRole('table', { name: '默认角色列表' })
    expect(within(table).getByText('胖哒')).toBeInTheDocument()
    expect(within(table).getByText('温柔可靠')).toBeInTheDocument()
    expect(within(table).getByText('默认主角')).toBeInTheDocument()
    expect(within(table).getAllByText('v1').length).toBeGreaterThan(0)
    expect(within(table).getAllByText('启用中')).toHaveLength(2)
  })

  it('停用默认角色:POST toggle 带 enabled=false,徽标变已停用', async () => {
    const { calls } = setup()
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '默认角色列表' })
    const row = within(table).getByText('奇奇').closest('tr')!
    await user.click(within(row).getByRole('button', { name: '停用' }))

    expect(await screen.findByRole('status')).toHaveTextContent('已停用默认角色「奇奇」')
    const toggle = calls.find((call) => call.path === '/api/v1/admin/characters/defaults/tpl-qiqi/toggle')
    expect(toggle?.body).toEqual({ enabled: false })
    expect(within(row).getByText('已停用')).toBeInTheDocument()
  })

  it('预览提示词弹层:显示完整 prompt,可关闭', async () => {
    setup()
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '默认角色列表' })
    await user.click(within(table).getAllByRole('button', { name: '预览提示词' })[0])

    const dialog = await screen.findByRole('dialog', { name: '「胖哒」的 Kimi 提示词' })
    expect(within(dialog).getByText(/生成原创吉他学习陪练角色/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('tasks 子区:状态过滤走服务端 ?status=failed,失败原因如实展示', async () => {
    const { calls } = setup({ tasks: [makeTask(), makeTask({ id: 'task-2', status: 'succeeded', errorCode: null, errorMessage: null, characterName: '皮皮' })] })
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '角色生成任务列表' })
    expect(within(table).getByText(/KIMI_TIMEOUT/)).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('按状态筛选角色任务'), 'failed')
    await screen.findByRole('table', { name: '角色生成任务列表' })
    expect(calls.some((call) => call.path === '/api/v1/admin/characters/tasks?status=failed' && call.method === 'GET')).toBe(true)
    const filtered = await screen.findByRole('table', { name: '角色生成任务列表' })
    expect(within(filtered).getByText('豆豆')).toBeInTheDocument()
    expect(within(filtered).queryByText('皮皮')).toBeNull()
  })

  it('失败任务重试:POST retry 后重新拉取,任务离开失败态', async () => {
    const { calls } = setup()
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '角色生成任务列表' })
    await user.click(within(table).getByRole('button', { name: '重试' }))

    expect(await screen.findByRole('status')).toHaveTextContent('已把「豆豆」的生成任务重新排队')
    expect(calls.some((call) => call.path === '/api/v1/admin/characters/tasks/task-1/retry' && call.method === 'POST')).toBe(true)
    const refreshed = await screen.findByRole('table', { name: '角色生成任务列表' })
    expect(within(refreshed).getByText('待处理')).toBeInTheDocument()
    expect(within(refreshed).queryByRole('button', { name: '重试' })).toBeNull()
  })
})
