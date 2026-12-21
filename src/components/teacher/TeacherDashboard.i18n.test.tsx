import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { ApiError } from '../../lib/api/client'
import * as teacherApi from '../../lib/api/teacher'
import { createMockPracticeServer } from '../../test/mockPracticeServer'
import { mockApiFetch } from '../../test/mockAuth'
import { TeacherDashboard } from './TeacherDashboard'

beforeEach(async () => { await i18n.changeLanguage('zh') })
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  await i18n.changeLanguage('zh')
})

describe('teacher workspace language control', () => {
  it('switches the five areas and header controls while preserving Chinese accessible names', async () => {
    const server = createMockPracticeServer()
    server.seedTeacherStudent('ken')
    mockApiFetch(server.handler)
    const onLogout = vi.fn()
    const onBack = vi.fn()
    const onOpenSettings = vi.fn()
    render(<TeacherDashboard onLogout={onLogout} onBack={onBack} onOpenSettings={onOpenSettings} />)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    const zhNav = screen.getByRole('navigation', { name: '老师后台功能区' })
    for (const label of ['待办', '学员', '任务', '视频', '评级']) expect(within(zhNav).getByText(label)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'English' }))
    expect(screen.getByRole('group', { name: 'Display language' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Thank you for your care today!' })).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Teacher workspace areas' })
    for (const label of ['To-do', 'Students', 'Tasks', 'Videos', 'Ratings']) expect(within(nav).getByText(label)).toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: 'Search students or pieces' })).toHaveAttribute('placeholder', 'Search students or pieces')
    expect(screen.getByRole('button', { name: 'View to-do notifications' })).toBeInTheDocument()

    await user.click(within(nav).getByRole('button', { name: 'Students' }))
    expect(screen.getByRole('heading', { name: 'Student list' })).toBeInTheDocument()
    const stats = screen.getByRole('list', { name: 'Student statistics' })
    expect(within(stats).getByText('Total students')).toBeInTheDocument()
    expect(within(stats).getByText('Active students')).toBeInTheDocument()
    await user.click(within(nav).getByRole('button', { name: 'Tasks' }))
    expect(screen.getByRole('heading', { name: 'Task management' })).toBeInTheDocument()
    expect(screen.getByText('Every practice matters')).toBeInTheDocument()
    await user.click(within(nav).getByRole('button', { name: 'Videos' }))
    expect(screen.getByRole('heading', { name: 'Videos and demonstrations' })).toBeInTheDocument()
    expect(screen.getByText('Skill reference videos')).toBeInTheDocument()
    await user.click(within(nav).getByRole('button', { name: 'Ratings' }))
    expect(screen.getByRole('heading', { name: 'Ratings and gifts' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Learner view' }))
    await user.click(screen.getByRole('button', { name: 'Settings' }))
    await user.click(screen.getByRole('button', { name: 'Log out' }))
    expect(onBack).toHaveBeenCalledOnce()
    expect(onOpenSettings).toHaveBeenCalledOnce()
    expect(onLogout).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('button', { name: '中文' }))
    expect(screen.getByRole('navigation', { name: '老师后台功能区' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返回学员端' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '设置' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '退出登录' })).toBeInTheDocument()
  })

  it('translates an in-flight loading state without restarting the request', async () => {
    const todos = vi.spyOn(teacherApi, 'fetchTeacherTodos').mockImplementation(() => new Promise(() => undefined))
    vi.spyOn(teacherApi, 'fetchTeacherStudents').mockResolvedValue([])
    render(<TeacherDashboard onLogout={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent('正在读取待办…')
    await userEvent.click(screen.getByRole('button', { name: 'English' }))
    expect(screen.getByRole('status')).toHaveTextContent('Loading to-dos…')
    expect(todos).toHaveBeenCalledOnce()
  })

  it('preserves unknown server errors, translates fixed fallback errors and retries', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const todos = vi.spyOn(teacherApi, 'fetchTeacherTodos').mockRejectedValueOnce(new ApiError(503, '服务暂时无法处理，请稍后重试。'))
    vi.spyOn(teacherApi, 'fetchTeacherActivity').mockRejectedValue(new Error('offline'))
    render(<TeacherDashboard onLogout={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('服务暂时无法处理，请稍后重试。')
    await userEvent.click(screen.getByRole('button', { name: 'English' }))
    expect(screen.getByRole('alert')).toHaveTextContent('服务暂时无法处理，请稍后重试。')
    expect(todos).toHaveBeenCalledOnce()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Recent activity could not be loaded. To-dos and statistics are still available.')
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    expect(todos).toHaveBeenCalledTimes(2)
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(screen.getByRole('alert')).toHaveTextContent('近期动态读取失败，待办与统计不受影响。')
  })
})
