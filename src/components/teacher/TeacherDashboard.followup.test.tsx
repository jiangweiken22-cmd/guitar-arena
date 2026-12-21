import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { clearLocalData } from '../../lib/db'
import { API_BASE } from '../../lib/api/client'
import { setSessionUser } from '../../lib/api/auth'
import { createMockPracticeServer } from '../../test/mockPracticeServer'
import { mockApiFetch } from '../../test/mockAuth'
import { TeacherDashboard } from './TeacherDashboard'

beforeEach(async () => {
  await clearLocalData()
  localStorage.clear()
  sessionStorage.clear()
  sessionStorage.setItem('tingxian-auth', 'laoshi')
  setSessionUser({ id: 'mock-laoshi', username: 'laoshi', displayName: '老师', roles: ['teacher'], learnerProfile: null })
  await i18n.changeLanguage('zh')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function seedWorkspace() {
  const server = createMockPracticeServer()
  server.seedTeacherStudent('ken', { displayName: '另一位学员' })
  const student = server.seedTeacherStudent('test', { displayName: '测试学员' })
  mockApiFetch(server.handler)
  return { server, student }
}

async function openArea(user: ReturnType<typeof userEvent.setup>, name: string) {
  const nav = screen.getByRole('navigation', { name: '老师后台功能区' })
  await user.click(within(nav).getByRole('button', { name: new RegExp(`^${name}(?:\\s*\\d+)?$`) }))
}

describe('teacher follow-up navigation', () => {
  it.each(['list', 'detail'] as const)('preselects test for a new assignment from the student %s and returns to that student', async (entry) => {
    seedWorkspace()
    render(<TeacherDashboard onLogout={vi.fn()} />)
    const user = userEvent.setup()
    await screen.findByRole('list', { name: '待办统计' })
    await openArea(user, '学员')
    const row = within(await screen.findByRole('table', { name: '学员列表' })).getByText('测试学员').closest('tr')!
    if (entry === 'detail') {
      await user.click(within(row).getByRole('button', { name: '查看详情' }))
      await user.click(within(await screen.findByRole('complementary', { name: '快捷操作' })).getByRole('button', { name: '布置任务' }))
    } else {
      await user.click(within(row).getByRole('button', { name: '布置任务' }))
    }

    expect(await screen.findByRole('checkbox', { name: /测试学员/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /另一位学员/ })).not.toBeChecked()
    expect(screen.getByRole('button', { name: '新建任务' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('combobox', { name: '查看哪位学员的任务' })).toHaveValue('mock-test')

    await user.selectOptions(screen.getByRole('combobox', { name: '查看哪位学员的任务' }), 'mock-ken')
    await user.click(screen.getByRole('button', { name: '返回学员详情' }))
    const detail = await screen.findByRole('region', { name: /测试学员/ })
    expect(detail).toHaveTextContent('（@test）')
    expect(screen.getByRole('button', { name: '返回学员列表' })).toBeInTheDocument()
  })

  it.each(['dueSoon', 'activity'] as const)('opens %s assignment entries in the target student management pane', async (entry) => {
    const { student } = seedWorkspace()
    student.assignments.push({
      id: 'due-test', studentId: student.id, teacherId: 'mock-laoshi', scoreId: null,
      title: '到期音阶任务', text: '复核到期音阶', techniqueId: null, targetMinutes: 20,
      targetRepetitions: null, dueDate: '2020-01-01', status: 'pending',
      assignedAt: '2026-10-27T10:00:00Z', completedAt: null,
    })
    render(<TeacherDashboard onLogout={vi.fn()} />)
    const user = userEvent.setup()
    const list = await screen.findByRole('list', { name: entry === 'dueSoon' ? '待办列表' : '近期动态' })
    await user.click(within(list).getByRole('button', { name: entry === 'dueSoon' ? '去查看' : /布置了任务「到期音阶任务」/ }))

    expect(await screen.findByRole('combobox', { name: '查看哪位学员的任务' })).toHaveValue('mock-test')
    expect(screen.getByRole('button', { name: '管理任务' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('checkbox', { name: /测试学员/ })).not.toBeChecked()
    expect(await screen.findByRole('button', { name: '编辑任务「到期音阶任务」' })).toBeInTheDocument()
  })

  it('opens the exact rating evidence video and restores the manual student, technique and note on return', async () => {
    const { server } = seedWorkspace()
    server.seedTeacherVideo('ken', { title: '另一位学员的视频', aiComment: '不应打开的证据' })
    const olderVideo = server.seedTeacherVideo('test', { title: '测试学员旧视频', aiComment: '不应打开的旧点评' })
    olderVideo.createdAt = '2020-01-01T00:00:00Z'
    server.seedTeacherVideo('test', { title: '测试学员证据', aiComment: '目标视频的 AI 点评' })
    render(<TeacherDashboard onLogout={vi.fn()} />)
    const user = userEvent.setup()
    await screen.findByRole('list', { name: '待办统计' })
    await openArea(user, '评级')
    await user.selectOptions(screen.getByRole('combobox', { name: '为哪位学员评分' }), 'mock-test')
    const evidence = await screen.findByRole('region', { name: '待确认的技能证据' })
    await user.selectOptions(within(evidence).getByRole('combobox', { name: '查看哪项技巧的证据' }), 'chord')
    await user.type(screen.getByRole('textbox', { name: '评级备注' }), '保留的评级备注')
    await user.click(within(evidence).getByRole('button', { name: '去视频区查看' }))

    const editor = await screen.findByRole('region', { name: '测试学员证据' })
    expect(editor).toHaveTextContent('目标视频的 AI 点评')
    expect(screen.getByRole('combobox', { name: '按学员筛选视频' })).toHaveValue('test')
    await user.click(screen.getByRole('button', { name: '返回评级' }))
    expect(screen.getByRole('combobox', { name: '为哪位学员评分' })).toHaveValue('mock-test')
    expect(await screen.findByRole('combobox', { name: '查看哪项技巧的证据' })).toHaveValue('chord')
    expect(screen.getByRole('textbox', { name: '评级备注' })).toHaveValue('保留的评级备注')

    const detailReads = server.calls.filter((call) => call.path === `${API_BASE}/teacher/students/mock-test`).length
    await user.click(screen.getByRole('button', { name: 'English' }))
    expect(screen.getByRole('textbox', { name: 'Rating note' })).toHaveValue('保留的评级备注')
    expect(server.calls.filter((call) => call.path === `${API_BASE}/teacher/students/mock-test`)).toHaveLength(detailReads)
    await user.click(screen.getByRole('button', { name: '中文' }))
    await user.click(screen.getByRole('button', { name: '去视频区查看' }))
    expect(await screen.findByRole('region', { name: '测试学员证据' })).toHaveTextContent('目标视频的 AI 点评')

    await openArea(user, '视频')
    expect(await screen.findByText('还没有选中视频')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '按学员筛选视频' })).toHaveValue('')
    expect(screen.queryByRole('button', { name: '返回评级' })).not.toBeInTheDocument()
  })
})
