import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TeacherDashboard } from './TeacherDashboard'
import { createMockPracticeServer } from '../../test/mockPracticeServer'
import { mockApiFetch } from '../../test/mockAuth'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.documentElement.scrollTop = 0
  document.documentElement.scrollLeft = 0
})

describe('teacher header search', () => {
  it('submits into the student list and keeps the inline search synchronized', async () => {
    const server = createMockPracticeServer()
    server.seedTeacherStudent('ken', { displayName: 'Ken（演示）' })
    server.seedTeacherStudent('test', { displayName: '测试学员' })
    server.seedTeacherScore('ken', { title: '欢乐颂', isCurrent: true })
    mockApiFetch(server.handler)
    render(<TeacherDashboard onLogout={vi.fn()} />)
    const user = userEvent.setup()
    const headerSearch = screen.getByRole('searchbox', { name: '搜索学员或曲目' })
    await user.type(headerSearch, '欢乐颂')
    document.documentElement.scrollTop = 480
    await user.keyboard('{Enter}')
    expect(document.documentElement.scrollTop).toBe(0)
    expect(headerSearch).toHaveFocus()
    const table = await screen.findByRole('table', { name: '学员列表' })
    expect(within(table).getByText('Ken（演示）')).toBeInTheDocument()
    expect(within(table).queryByText('测试学员')).not.toBeInTheDocument()
    const inlineSearch = screen.getByRole('searchbox', { name: '搜索学员' })
    expect(inlineSearch).toHaveValue('欢乐颂')
    await user.clear(inlineSearch)
    expect(headerSearch).toHaveValue('')
    expect(within(table).getByText('测试学员')).toBeInTheDocument()
  })

  it('resets the document scrollport and focuses the new area without scrolling focus back down', async () => {
    const server = createMockPracticeServer()
    server.seedTeacherStudent('ken')
    mockApiFetch(server.handler)
    render(<TeacherDashboard onLogout={vi.fn()} />)
    await screen.findByRole('list', { name: '待办统计' })
    const user = userEvent.setup()
    const nav = screen.getByRole('navigation', { name: '老师后台功能区' })
    document.documentElement.scrollTop = 720
    document.documentElement.scrollLeft = 15

    await user.click(within(nav).getByRole('button', { name: '任务' }))

    expect(document.documentElement.scrollTop).toBe(0)
    expect(document.documentElement.scrollLeft).toBe(0)
    const destination = screen.getByRole('region', { name: '任务管理' })
    expect(destination).toHaveFocus()
    expect(destination).toHaveAttribute('tabindex', '-1')
    const input = screen.getByRole('textbox', { name: '任务标题' })
    document.documentElement.scrollTop = 360
    await user.type(input, '每日音阶')
    expect(input).toHaveFocus()
    expect(document.documentElement.scrollTop).toBe(360)
  })

  it('resets an actual scrollable shell for area, student detail and back transitions only', async () => {
    const server = createMockPracticeServer()
    server.seedTeacherStudent('ken', { displayName: 'Ken（演示）' })
    mockApiFetch(server.handler)
    const { container } = render(<div className="app-main" style={{ overflowY: 'auto' }}><TeacherDashboard onLogout={vi.fn()} /></div>)
    const scrollport = container.firstElementChild as HTMLElement
    Object.defineProperties(scrollport, {
      clientHeight: { configurable: true, value: 390 },
      scrollHeight: { configurable: true, value: 1600 },
    })
    await screen.findByRole('list', { name: '待办统计' })
    const user = userEvent.setup()
    const nav = screen.getByRole('navigation', { name: '老师后台功能区' })
    scrollport.scrollTop = 600
    await user.click(within(nav).getByRole('button', { name: '学员' }))
    expect(scrollport.scrollTop).toBe(0)
    expect(screen.getByRole('region', { name: '学员列表' })).toHaveFocus()

    scrollport.scrollTop = 420
    await user.click(screen.getByRole('button', { name: '查看详情' }))
    const detail = await screen.findByRole('button', { name: '返回学员列表' })
    expect(scrollport.scrollTop).toBe(0)
    expect(screen.getByRole('region', { name: '学员列表' })).toHaveFocus()

    scrollport.scrollTop = 550
    await user.click(detail)
    expect(await screen.findByRole('table', { name: '学员列表' })).toBeInTheDocument()
    expect(scrollport.scrollTop).toBe(0)
    const inlineSearch = screen.getByRole('searchbox', { name: '搜索学员' })
    scrollport.scrollTop = 180
    await user.type(inlineSearch, 'Ken')
    expect(inlineSearch).toHaveFocus()
    expect(scrollport.scrollTop).toBe(180)
  })
})
