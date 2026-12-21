import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { seedCurrentScoreForTest } from './test/seedScore'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'

/* P10 起管理后台改走服务端 admin 端点(内存模拟见 test/mockPracticeServer.ts);
   旧「本机数据汇总 + 清空进度」已移除,归档周期替代(覆盖见 App.admin-p10.test.tsx)。 */
describe('管理员后台', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('ken')
    await seedCurrentScoreForTest()
    // 桥接/图片等非 API 请求离线;应用 API 由全局 mock 服务端应答(见 test/mockAuth.ts)
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('searches accounts, filters by role, and can refresh the summary', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/users')
    render(<AdminApp />)

    expect(await screen.findByRole('heading', { name: '账号管理' })).toBeInTheDocument()
    const refresh = screen.getByRole('button', { name: '刷新账号数据' })
    expect(refresh).toBeInTheDocument()
    await user.click(refresh)
    expect(await within(screen.getByRole('table', { name: '账号列表' })).findByText('ken')).toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: '筛选账号角色' }), 'teacher')

    const list = screen.getByRole('table', { name: '账号列表' })
    expect(await within(list).findByText('laoshi')).toBeInTheDocument()
    expect(within(list).queryByText('ken')).not.toBeInTheDocument()
    expect(within(list).queryByText('test')).not.toBeInTheDocument()

    await user.type(screen.getByRole('searchbox', { name: '搜索账号' }), '没有这个账号')
    expect(screen.getByText('没有符合条件的账号。')).toBeInTheDocument()
  })
})
