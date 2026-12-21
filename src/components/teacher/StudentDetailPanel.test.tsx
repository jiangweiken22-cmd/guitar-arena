import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { ApiError } from '../../lib/api/client'
import * as teacherApi from '../../lib/api/teacher'
import type { TeacherStudentDetail } from '../../lib/api/teacher'
import { StudentDetailPanel } from './StudentDetailPanel'

vi.mock('./StudentShowcasePanels', () => ({ StudentShowcasePanels: () => null }))

const detail: TeacherStudentDetail = {
  student: { id: 'student-ken', username: 'ken', displayName: '学员列表', status: 'active' },
  points: 12,
  timezone: 'Asia/Shanghai',
  todayMinutes: 15,
  weekMinutes: 75,
  checkins: [{ date: '2026-10-16', source: 'timer', minutes: 15 }],
  totals: { totalSeconds: 4500, sessionCount: 3 },
  currentScore: { id: 'score-1', title: '当前曲目', scoreKey: 'key-1' },
  scoreHistory: [{ id: 'score-1', title: '当前曲目', scoreKey: 'key-1', version: 1, isCurrent: true, createdAt: '2026-10-15T10:00:00Z' }],
  ratings: [{ techniqueId: 'single-note', tier: 'D', note: '老师评语', ratedAt: '2026-10-16T10:00:00Z' }],
  assignments: [{ id: 'task-1', studentId: 'student-ken', teacherId: 'teacher-1', scoreId: 'score-1', title: null, techniqueId: 'single-note', text: '任务完成情况', targetMinutes: 20, targetRepetitions: 3, dueDate: '2026-10-17', status: 'completed', assignedAt: '2026-10-15T10:00:00Z', completedAt: '2026-10-16T10:00:00Z', evidenceSessionCount: 2 }],
  videos: [{ id: 'video-1', title: '视频记录', status: 'submitted', aiComment: 'AI 点评', teacherComment: '老师评语', createdAt: '2026-10-16T10:00:00Z' }],
  recentSessions: [{ id: 'session-1', scoreId: 'score-1', startedAt: '2026-10-16T10:00:00Z', endedAt: '2026-10-16T10:15:00Z', seconds: 900, source: 'timer' }],
  currentWorld: { worldId: 'world-1', generationVersion: 2 },
  recentChests: [{ date: '2026-10-16', status: 'opened', openedAt: '2026-10-16T10:00:00Z', reward: { name: '奖励' } }],
}

function props() {
  return { studentId: 'student-ken', onBack: vi.fn(), onOpenRating: vi.fn(), onOpenAssignments: vi.fn(), onOpenVideos: vi.fn() }
}

beforeEach(async () => { await i18n.changeLanguage('zh') })
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  await i18n.changeLanguage('zh')
})

describe('teacher student detail localization', () => {
  it('translates an in-flight loading state without restarting the detail request', async () => {
    let resolve!: (value: TeacherStudentDetail) => void
    const request = vi.spyOn(teacherApi, 'fetchTeacherStudentDetail').mockImplementation(() => new Promise((done) => { resolve = done }))
    render(<StudentDetailPanel {...props()} />)
    expect(screen.getByRole('status')).toHaveTextContent('正在读取学员详情…')
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('status')).toHaveTextContent('Loading student details…')
    expect(request).toHaveBeenCalledOnce()
    await act(async () => { resolve(detail) })
    expect(screen.getByRole('button', { name: 'Back to students' })).toBeInTheDocument()
    expect(request).toHaveBeenCalledOnce()
  })

  it('preserves authored values and detail identity while localizing fixed labels and actions', async () => {
    const request = vi.spyOn(teacherApi, 'fetchTeacherStudentDetail').mockResolvedValue(detail)
    const callbacks = props()
    const { container } = render(<StudentDetailPanel {...callbacks} />)
    await screen.findByRole('button', { name: '返回学员列表' })
    const view = container.querySelector('.teacher-detail')
    await act(async () => { await i18n.changeLanguage('en') })
    expect(container.querySelector('.teacher-detail')).toBe(view)
    expect(screen.getByRole('list', { name: 'Practice overview' })).toHaveTextContent('Current piece当前曲目')
    expect(screen.getByText('学员列表')).toBeInTheDocument()
    expect(screen.getByText('任务完成情况')).toBeInTheDocument()
    expect(screen.getByText('视频记录')).toBeInTheDocument()
    expect(screen.getByText('Single-note pitch')).toBeInTheDocument()
    expect(screen.getByText('Bronze D')).toBeInTheDocument()
    expect(screen.getByText('「老师评语」')).toBeInTheDocument()
    expect(screen.getByText('Opened · 奖励')).toBeInTheDocument()
    expect(screen.getByText(/Target: 20 min/)).toHaveTextContent('Target: 3 repetitions')
    expect(screen.getByText(/Completion evidence: 2 linked practices since assignment/)).toBeInTheDocument()
    const actions = screen.getByRole('complementary', { name: 'Quick actions' })
    await userEvent.click(within(actions).getByRole('button', { name: 'Assign task' }))
    expect(callbacks.onOpenAssignments).toHaveBeenCalledWith('student-ken')
    expect(request).toHaveBeenCalledOnce()
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(screen.getByText('青铜 D')).toBeInTheDocument()
    expect(container.querySelector('.teacher-detail')).toBe(view)
    expect(request).toHaveBeenCalledOnce()
  })

  it('localizes a fallback error and preserves an opaque server error verbatim', async () => {
    const request = vi.spyOn(teacherApi, 'fetchTeacherStudentDetail').mockRejectedValueOnce(new Error('offline'))
    const callbacks = props()
    const { rerender } = render(<StudentDetailPanel {...callbacks} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('读取学员详情失败，请稍后再试。')
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('alert')).toHaveTextContent('Student details could not be loaded. Please try again later.')
    expect(request).toHaveBeenCalledOnce()
    request.mockRejectedValueOnce(new ApiError(404, '读取学员详情失败，请稍后再试。'))
    rerender(<StudentDetailPanel {...callbacks} studentId="other-student" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('读取学员详情失败，请稍后再试。')
    expect(request).toHaveBeenCalledTimes(2)
  })
})
