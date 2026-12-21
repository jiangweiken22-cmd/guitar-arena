import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import i18n from '../../i18n'
import type { TeacherTodos } from '../../lib/api/teacher'
import { TodosPanel } from './TodosPanel'

const baseTodos: TeacherTodos = {
  counts: { pendingVideos: 1, dueSoonAssignments: 1, idleStudents: 0, techniquesToConfirm: 2, pendingRedemptions: 0 },
  pendingVideos: [{ id: 'video-1', title: '练习视频', studentId: 'student-1', studentUsername: '小明', createdAt: '2026-10-29T08:00:00.000Z' }],
  dueSoonAssignments: [{ id: 'assignment-1', studentId: 'student-1', teacherId: 'teacher-1', scoreId: null, title: '今天练习', techniqueId: null, text: '今天练习', targetMinutes: null, targetRepetitions: null, dueDate: '2026-10-29', status: 'pending', assignedAt: '2026-10-28T08:00:00.000Z', completedAt: null, studentUsername: '小明' }],
  idleStudents: [],
  techniquesToConfirm: [
    { studentId: 'student-1', username: 'xiaoming', techniqueId: 'chord', practiceSeconds: 1200, evidenceState: 'practice-only' },
    { studentId: 'student-2', username: 'xiaohua', techniqueId: 'single-note', practiceSeconds: 900, evidenceState: 'skill-confirmation' },
  ],
  pendingRedemptions: [],
}

describe('teacher management clarity', () => {
  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('labels practice-only skill rows as review context instead of a skill confirmation request', () => {
    render(<TodosPanel todos={baseTodos} activity={[]} activityError=""
      onOpenVideos={vi.fn()} onOpenAssignments={vi.fn()} onOpenStudent={vi.fn()} onOpenRating={vi.fn()}
      onOpenTasks={vi.fn()} onOpenStudents={vi.fn()} onOpenRatingArea={vi.fn()} />)

    const list = screen.getByRole('list', { name: '待办列表' })
    expect(within(list).getByText('练习记录待人工判断')).toBeInTheDocument()
    expect(within(list).getByText('技能证据待确认')).toBeInTheDocument()
    expect(within(list).getByText(/练习记录仅供人工判断，不证明掌握/)).toBeInTheDocument()
    expect(within(list).queryByText('申请技能确认')).not.toBeInTheDocument()
  })

  it('stat cards filter the todo list in place without changing the dashboard area', async () => {
    const user = userEvent.setup()
    const onOpenVideos = vi.fn()
    render(<TodosPanel todos={baseTodos} activity={[]} activityError=""
      onOpenVideos={onOpenVideos} onOpenAssignments={vi.fn()} onOpenStudent={vi.fn()} onOpenRating={vi.fn()}
      onOpenTasks={vi.fn()} onOpenStudents={vi.fn()} onOpenRatingArea={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: '待点评视频 1 项，点击进入处理' }))
    expect(onOpenVideos).not.toHaveBeenCalled()
    expect(screen.getByRole('list', { name: '待办列表' })).toHaveTextContent('待点评视频')
    expect(screen.getByRole('list', { name: '待办列表' })).not.toHaveTextContent('任务即将到期')
  })

  it('collapses multiple skill candidates into one student row and retains each technique action', async () => {
    const user = userEvent.setup()
    const onOpenRating = vi.fn()
    const todos: TeacherTodos = { ...baseTodos, techniquesToConfirm: [
      baseTodos.techniquesToConfirm[0],
      { ...baseTodos.techniquesToConfirm[1], studentId: 'student-1', username: 'xiaoming' },
    ] }
    render(<TodosPanel todos={todos} activity={[]} activityError=""
      onOpenVideos={vi.fn()} onOpenAssignments={vi.fn()} onOpenStudent={vi.fn()} onOpenRating={onOpenRating}
      onOpenTasks={vi.fn()} onOpenStudents={vi.fn()} onOpenRatingArea={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: '待确认技能 2 项，点击进入处理' }))
    const list = screen.getByRole('list', { name: '待办列表' })
    expect(list.querySelectorAll(':scope > li')).toHaveLength(1)
    const details = within(list).getByText('展开 2 项技能待评').closest('details')
    expect(details).not.toHaveAttribute('open')
    await user.click(within(list).getByText('展开 2 项技能待评'))
    expect(details).toHaveAttribute('open')
    expect(within(details!).getByText(/练习记录仅供人工判断，不证明掌握/)).toBeInTheDocument()
    await user.click(within(details!).getByRole('button', { name: /单音/ }))
    expect(onOpenRating).toHaveBeenCalledWith('student-1', 'single-note')
  })

  it('sorts recent items first within a priority while preserving priority and unknown-time fallback', () => {
    const todos: TeacherTodos = { ...baseTodos,
      pendingVideos: [
        { ...baseTodos.pendingVideos[0], id: 'old', title: '较早演奏', createdAt: '2026-10-28T08:00:00.000Z' },
        { ...baseTodos.pendingVideos[0], id: 'new', title: '最新演奏', createdAt: '2026-10-30T08:00:00.000Z' },
      ],
      techniquesToConfirm: [
        { ...baseTodos.techniquesToConfirm[0], latestEvidenceAt: undefined },
        { ...baseTodos.techniquesToConfirm[1], latestEvidenceAt: '2026-10-30T09:00:00.000Z' },
      ],
    }
    render(<TodosPanel todos={todos} activity={[]} activityError=""
      onOpenVideos={vi.fn()} onOpenAssignments={vi.fn()} onOpenStudent={vi.fn()} onOpenRating={vi.fn()}
      onOpenTasks={vi.fn()} onOpenStudents={vi.fn()} onOpenRatingArea={vi.fn()} />)
    const rows = Array.from(screen.getByRole('list', { name: '待办列表' }).children)
    expect(rows[0]).toHaveTextContent('最新演奏')
    expect(rows[1]).toHaveTextContent('较早演奏')
    expect(rows[2]).toHaveTextContent('xiaohua')
    expect(rows[rows.length - 1]).toHaveTextContent('xiaoming')
    expect(rows[rows.length - 1].querySelector('.tch-todo-time')).toHaveTextContent('—')
  })


  it('translates grouped skill review controls while preserving learner names', async () => {
    await i18n.changeLanguage('en')
    const todos: TeacherTodos = { ...baseTodos, techniquesToConfirm: [
      baseTodos.techniquesToConfirm[0],
      { ...baseTodos.techniquesToConfirm[1], studentId: 'student-1', username: 'xiaoming' },
    ] }
    render(<TodosPanel todos={todos} activity={[]} activityError=""
      onOpenVideos={vi.fn()} onOpenAssignments={vi.fn()} onOpenStudent={vi.fn()} onOpenRating={vi.fn()}
      onOpenTasks={vi.fn()} onOpenStudents={vi.fn()} onOpenRatingArea={vi.fn()} />)
    const list = screen.getByRole('list', { name: 'To-do list' })
    expect(within(list).getByText('Expand 2 skills for review')).toBeInTheDocument()
    expect(within(list).getByText('xiaoming')).toBeInTheDocument()
    expect(list).not.toHaveTextContent('技能待评')
    expect(list).not.toHaveTextContent('练习记录仅供人工判断')
  })

})
