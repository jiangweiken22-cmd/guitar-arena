import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '../../i18n'
import * as api from '../../lib/api/teacher'
import type { TeacherStudentSummary, TeacherVideoRow } from '../../lib/api/teacher'
import { createMockPracticeServer } from '../../test/mockPracticeServer'
import { mockApiFetch } from '../../test/mockAuth'
import { GuideLine } from '../../views/shared'
import { clearLocalData } from '../../lib/db'
import { AssignmentsPanel } from './AssignmentsPanel'
import { RatingPanel } from './RatingPanel'
import { VideoReviewPanel } from './VideoReviewPanel'
import { TodosPanel } from './TodosPanel'
import { renderTeacherNotice, type TeacherNoticeCopy, type TeacherNoticeHandler } from './shared'

const students: TeacherStudentSummary[] = [{ id: 'mock-ken', username: 'ken', displayName: '保留学生名', status: 'active', currentScore: null, todayMinutes: 0, weekMinutes: 0, checkinDays: 0, pendingAssignmentCount: 0, pendingVideoCount: 0, ratedTechniqueCount: 0 }]
function Notices({ children }: { children: (handler: TeacherNoticeHandler) => React.ReactNode }) {
  useTranslation('teacherPanel')
  const [notice, setNotice] = useState<{ text: string; copy?: TeacherNoticeCopy }>()
  return <>{children((text, copy) => setNotice({ text, copy }))}{notice && <p role="status">{renderTeacherNotice(notice.text, notice.copy)}</p>}</>
}

beforeEach(async () => { await clearLocalData(); await i18n.changeLanguage('zh') })
afterEach(async () => { cleanup(); vi.restoreAllMocks(); await i18n.changeLanguage('zh') })

describe('teacher business panel localization', () => {
  it('preserves a task draft, selected student and in-flight create while translating fixed fields and the resulting notice', async () => {
    const server = createMockPracticeServer(); server.seedTeacherStudent('ken'); mockApiFetch(server.handler)
    let finish!: (value: Awaited<ReturnType<typeof api.createTeacherAssignment>>) => void
    const create = vi.spyOn(api, 'createTeacherAssignment').mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const user = userEvent.setup()
    render(<Notices>{(onNotice) => <AssignmentsPanel students={students} manageStudentId={null} onSelectManageStudent={vi.fn()} onChanged={vi.fn()} onNotice={onNotice} />}</Notices>)
    await user.click(screen.getByRole('checkbox'))
    await user.type(screen.getByRole('textbox', { name: '任务标题' }), '保留任务标题')
    await user.type(screen.getByRole('textbox', { name: '练习任务内容' }), '保留老师说明')
    const requestCount = server.calls.length
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('textbox', { name: 'Task title' })).toHaveValue('保留任务标题')
    expect(screen.getByRole('textbox', { name: 'Practice instructions' })).toHaveValue('保留老师说明')
    expect(screen.getByRole('checkbox')).toBeChecked()
    const technique = screen.getByRole('combobox', { name: 'Technique' })
    await within(technique).findByRole('option', { name: 'Scale melodies' })
    expect(within(technique).getAllByRole('option')).toHaveLength(63)
    await user.click(screen.getByRole('button', { name: 'Assign task' }))
    expect(screen.getByRole('button', { name: 'Assigning…' })).toBeDisabled()
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(screen.getByRole('button', { name: '布置中…' })).toBeDisabled()
    await act(async () => { finish({ id: 'task-local', studentId: 'mock-ken' } as Awaited<ReturnType<typeof api.createTeacherAssignment>>) })
    expect(screen.getByRole('status')).toHaveTextContent('练习任务已发给 保留学生名。')
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('status')).toHaveTextContent('Practice task assigned to 保留学生名.')
    expect(create).toHaveBeenCalledOnce()
    expect(create.mock.calls[0][0]).toMatchObject({ title: '保留任务标题', text: '保留老师说明', studentId: 'mock-ken' })
    expect(server.calls.length).toBe(requestCount)
  })

  it('keeps a video comment draft and pending save across language changes; user and AI text stay verbatim', async () => {
    const video: TeacherVideoRow = { id: 'vid-locale', title: '原视频名', studentId: 'mock-ken', studentUsername: 'ken', studentDisplayName: '原学生名', status: 'submitted', filePath: null, aiComment: 'AI 原始点评', teacherComment: null, createdAt: '2026-10-16T00:00:00Z' }
    const load = vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video])
    let finish!: (value: Awaited<ReturnType<typeof api.createTeacherComment>>) => void
    const save = vi.spyOn(api, 'createTeacherComment').mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const user = userEvent.setup()
    render(<Notices>{(onNotice) => <VideoReviewPanel onChanged={vi.fn()} onNotice={onNotice} />}</Notices>)
    await user.click(await screen.findByRole('button', { name: '点评' }))
    await user.type(screen.getByRole('textbox', { name: '老师评语' }), '老师的原文')
    const editor = screen.getByRole('textbox', { name: '老师评语' })
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('textbox', { name: 'Teacher comment' })).toBe(editor)
    expect(editor).toHaveValue('老师的原文')
    expect(screen.getAllByText('原视频名').length).toBeGreaterThan(0)
    expect(screen.getByText('AI 原始点评')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Rhythm' }))
    expect(editor).toHaveValue('老师的原文，Rhythm')
    await user.click(screen.getByRole('button', { name: 'Save comment' }))
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(screen.getByRole('button', { name: '保存中…' })).toBeDisabled()
    expect(editor).toHaveValue('老师的原文，Rhythm')
    await act(async () => { finish({ teacherComment: '老师的原文，Rhythm' } as Awaited<ReturnType<typeof api.createTeacherComment>>) })
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('status')).toHaveTextContent('Comment saved and shared with 原学生名.')
    expect(save).toHaveBeenCalledOnce(); expect(load).toHaveBeenCalledOnce()
  })

  it('keeps the rating preview and teacher note through an in-flight submission and translates the reward notice', async () => {
    const server = createMockPracticeServer(); server.seedTeacherStudent('ken'); mockApiFetch(server.handler)
    let finish!: (value: Awaited<ReturnType<typeof api.createTeacherRating>>) => void
    const submit = vi.spyOn(api, 'createTeacherRating').mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const user = userEvent.setup()
    const preset = { studentId: 'mock-ken', techniqueId: 'single-note' as const }
    render(<Notices>{(onNotice) => <RatingPanel students={students} preset={preset} redemptions={[]} onChanged={vi.fn()} onNotice={onNotice} />}</Notices>)
    await user.type(await screen.findByRole('textbox', { name: '评级备注' }), '保留评级说明')
    await user.click(within(screen.getByRole('group', { name: '为单音音高评级' })).getByRole('button', { name: 'B' }))
    const preview = await screen.findByRole('dialog', { name: '评级奖励预览' })
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('dialog', { name: 'Rating reward preview' })).toBe(preview)
    expect(preview).toHaveTextContent('Confirm rating: Single-note pitch → Gold (B)')
    expect(preview).toHaveTextContent('Reward: 120 points + Gold medal')
    expect(preview).toHaveTextContent('Points and a medal will be granted after submission.')
    expect(screen.getByRole('textbox', { name: 'Rating note' })).toHaveValue('保留评级说明')
    await user.click(within(preview).getByRole('button', { name: 'Submit rating' }))
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(within(preview).getByRole('button', { name: '提交中…' })).toBeDisabled()
    await act(async () => { finish({ rating: { id: 'rating-1' }, awarded: { points: 120 }, points: 120, rewardPending: false } as Awaited<ReturnType<typeof api.createTeacherRating>>) })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('status')).toHaveTextContent('Rated Single-note pitch as Gold (B). Awarded 120 points and a medal')
    expect(submit).toHaveBeenCalledOnce(); expect(submit.mock.calls[0][0].note).toBe('保留评级说明')
  })

  it('localizes only the fixed guide image suffix while preserving the displayed character name', async () => {
    const { container } = render(<GuideLine role="coach">固定提示原文</GuideLine>)
    const image = container.querySelector('img')!
    const name = container.querySelector('b')!.textContent!
    expect(image).toHaveAttribute('alt', `${name}来提示`)
    await act(async () => { await i18n.changeLanguage('en') })
    expect(image).toHaveAttribute('alt', `A hint from ${name}`)
    expect(container.querySelector('b')).toHaveTextContent(name)
    expect(screen.getByText('固定提示原文')).toBeInTheDocument()
  })

  it('preserves an API notice even when its exact text matches a fixed interface label', async () => {
    await i18n.changeLanguage('en')
    expect(renderTeacherNotice('任务已更新。', { key: '', raw: true })).toBe('任务已更新。')
    expect(renderTeacherNotice('任务已更新。')).toBe('Task updated.')
  })

  it('localizes priority filters and action routes while preserving server activity prose and student names', async () => {
    const user = userEvent.setup(); const open = vi.fn()
    const todos = { counts: { pendingVideos: 1, dueSoonAssignments: 0, idleStudents: 0, techniquesToConfirm: 0, pendingRedemptions: 0 }, pendingVideos: [{ id: 'v1', studentId: 'mock-ken', studentUsername: '原学生名', title: '原视频名', createdAt: '2026-10-16T00:00:00Z' }], dueSoonAssignments: [], idleStudents: [], techniquesToConfirm: [], pendingRedemptions: [] }
    render(<TodosPanel todos={todos} activity={[{ id: 'a1', type: 'video.submitted', actor: { id: 'mock-ken', name: '原学生名', role: 'student' }, studentId: 'mock-ken', subject: '原始动态内容', at: new Date().toISOString(), href: 'video:v1' }]} activityError="" onOpenVideos={open} onOpenAssignments={vi.fn()} onOpenStudent={vi.fn()} onOpenRating={vi.fn()} onOpenTasks={vi.fn()} onOpenStudents={vi.fn()} onOpenRatingArea={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '高优先级 1' }))
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('button', { name: 'High priority 1' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Practice video: 原视频名')).toBeInTheDocument()
    expect(screen.getByText('原始动态内容')).toBeInTheDocument()
    expect(screen.getByText('Just now')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Review' }))
    expect(open).toHaveBeenCalledOnce()
  })

  it('localizes overdue task labels while preserving the learner name and task text', async () => {
    const todos = {
      counts: { pendingVideos: 0, dueSoonAssignments: 1, idleStudents: 0, techniquesToConfirm: 0, pendingRedemptions: 0 },
      pendingVideos: [],
      dueSoonAssignments: [{ id: 'task-1', studentId: 'mock-ken', teacherId: 'teacher-1', studentUsername: 'learner-id', title: '原始任务标题', text: '原始任务内容', techniqueId: null, scoreId: null, targetMinutes: null, targetRepetitions: null, dueDate: '2026-10-16', status: 'expired' as const, assignedAt: '2026-10-01T00:00:00Z', completedAt: null }],
      idleStudents: [], techniquesToConfirm: [], pendingRedemptions: [],
    }
    render(<TodosPanel todos={todos} activity={[]} activityError="" onOpenVideos={vi.fn()} onOpenAssignments={vi.fn()} onOpenStudent={vi.fn()} onOpenRating={vi.fn()} onOpenTasks={vi.fn()} onOpenStudents={vi.fn()} onOpenRatingArea={vi.fn()} />)
    expect(screen.getByText('任务已逾期')).toBeInTheDocument()
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByText('Task overdue')).toBeInTheDocument()
    expect(screen.getByText('learner-id')).toBeInTheDocument()
  })
})
