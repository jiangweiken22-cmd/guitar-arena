import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { beginSession } from '../../domain/accounts'
import { setSessionUser } from '../../lib/api/auth'
import * as api from '../../lib/api/teacher'
import type { PracticeAssignmentView, TeacherAssignmentOptions, TeacherStudentDetail, TeacherStudentSummary } from '../../lib/api/teacher'
import { AssignmentsPanel } from './AssignmentsPanel'

type PanelProps = ComponentProps<typeof AssignmentsPanel>
const students: TeacherStudentSummary[] = [
  { id: 'student-a', username: 'learner-a', displayName: '甲学员', status: 'active', totalSeconds: 0, lastCheckinDate: null, currentScoreTitle: null },
  { id: 'student-b', username: 'learner-b', displayName: '乙学员', status: 'active', totalSeconds: 0, lastCheckinDate: null, currentScoreTitle: null },
]
const options: TeacherAssignmentOptions = {
  techniques: [{ id: 'finger-speed', name: '音阶旋律', card: 'single', cardTitle: '基础单音', trackable: true }],
  libraryScores: [{ id: 'public-score', title: '公共练习谱' }],
  studentScores: [],
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function assignment(studentId = 'student-a', title = '甲的任务'): PracticeAssignmentView {
  return { id: `task-${studentId}`, studentId, teacherId: 'teacher-one', scoreId: null, title, text: '练习说明', techniqueId: null, targetMinutes: null, targetRepetitions: null, dueDate: null, status: 'pending', assignedAt: '2026-10-28T00:00:00Z', completedAt: null }
}

function detail(studentId: string, title?: string): TeacherStudentDetail {
  const student = students.find((item) => item.id === studentId)!
  return {
    student: { id: student.id, username: student.username, displayName: student.displayName, status: student.status },
    points: 0, timezone: 'Asia/Shanghai', todayMinutes: 0, weekMinutes: 0, checkins: [], totals: { totalSeconds: 0, sessionCount: 0 }, currentScore: null,
    scoreHistory: [], ratings: [], assignments: title ? [{ ...assignment(studentId, title), evidenceSessionCount: 0 }] : [], videos: [], recentSessions: [], currentWorld: null, recentChests: [],
  }
}

function session(username: string) {
  beginSession(username)
  setSessionUser({ id: username, username, displayName: username, roles: ['teacher'] })
}

function props(overrides: Partial<PanelProps> = {}): PanelProps {
  return { students, manageStudentId: null, onSelectManageStudent: vi.fn(), onChanged: vi.fn(), onNotice: vi.fn(), ...overrides }
}

function titleInput() { return screen.getByRole('textbox', { name: '任务标题' }) }
function scoreSelect() { return screen.getByRole('combobox', { name: '关联曲谱' }) }
function selectStudent(name: string) { fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(name) })) }
async function selectPrivateScore() {
  selectStudent('甲学员')
  await within(scoreSelect()).findByRole('option', { name: '甲的私谱' })
  fireEvent.change(scoreSelect(), { target: { value: 'private-a' } })
}

beforeEach(async () => {
  window.sessionStorage.clear()
  window.localStorage.clear()
  session('teacher-one')
  await i18n.changeLanguage('zh')
  vi.spyOn(api, 'fetchTeacherAssignmentOptions').mockImplementation(async (studentId) => ({
    ...options,
    studentScores: studentId === 'student-a' ? [{ id: 'private-a', title: '甲的私谱' }] : studentId === 'student-b' ? [{ id: 'private-b', title: '乙的私谱' }] : [],
  }))
  vi.spyOn(api, 'fetchTeacherStudentDetail').mockImplementation(async (studentId) => detail(studentId))
  vi.spyOn(api, 'createTeacherAssignment').mockResolvedValue(assignment())
  vi.spyOn(api, 'batchCreateTeacherAssignments').mockResolvedValue([assignment(), assignment('student-b')])
  vi.spyOn(api, 'patchTeacherAssignment').mockResolvedValue(assignment())
  vi.spyOn(api, 'duplicateTeacherAssignment').mockResolvedValue(assignment())
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('教师任务状态与身份隔离', () => {
  it('切学员后旧请求先完成也不能结束当前 loading 或显示旧任务', async () => {
    const old = deferred<TeacherStudentDetail>()
    const current = deferred<TeacherStudentDetail>()
    vi.mocked(api.fetchTeacherStudentDetail).mockImplementation((id) => id === 'student-a' ? old.promise : current.promise)
    const callbacks = props({ manageStudentId: 'student-a' })
    const view = render(<AssignmentsPanel {...callbacks} />)
    view.rerender(<AssignmentsPanel {...callbacks} manageStudentId="student-b" />)
    await act(async () => { old.resolve(detail('student-a', '甲的任务')) })
    expect(screen.getByRole('status')).toHaveTextContent('正在读取任务')
    expect(screen.queryByText('甲的任务')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '复制' })).not.toBeInTheDocument()
    await act(async () => { current.resolve(detail('student-b', '乙的任务')) })
    expect(screen.getByText('乙的任务')).toBeInTheDocument()
  })

  it('甲乙甲乱序请求以最新同学员请求为准，旧失败不清空新数据或发提示', async () => {
    const old = deferred<TeacherStudentDetail>()
    const current = deferred<TeacherStudentDetail>()
    vi.mocked(api.fetchTeacherStudentDetail).mockImplementationOnce(() => old.promise).mockResolvedValueOnce(detail('student-b', '乙的任务')).mockImplementationOnce(() => current.promise)
    const callbacks = props({ manageStudentId: 'student-a' })
    const view = render(<AssignmentsPanel {...callbacks} />)
    view.rerender(<AssignmentsPanel {...callbacks} manageStudentId="student-b" />)
    await screen.findByText('乙的任务')
    view.rerender(<AssignmentsPanel {...callbacks} />)
    await act(async () => { current.resolve(detail('student-a', '最新甲任务')) })
    await act(async () => { old.reject(new Error('old failure')) })
    expect(screen.getByText('最新甲任务')).toBeInTheDocument()
    expect(callbacks.onNotice).not.toHaveBeenCalled()
  })

  it('会话切换后旧响应不得改变 loading/data，已显示旧任务也不可操作', async () => {
    const pending = deferred<TeacherStudentDetail>()
    vi.mocked(api.fetchTeacherStudentDetail).mockReturnValueOnce(pending.promise)
    const callbacks = props({ manageStudentId: 'student-a' })
    const view = render(<AssignmentsPanel {...callbacks} />)
    session('teacher-two')
    await act(async () => { pending.resolve(detail('student-a', '旧账号任务')) })
    expect(screen.queryByText('旧账号任务')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('正在读取任务')
    view.unmount()
    session('teacher-one')
    vi.mocked(api.fetchTeacherStudentDetail).mockResolvedValue(detail('student-a', '已显示的旧任务'))
    render(<AssignmentsPanel {...callbacks} />)
    const duplicate = await screen.findByRole('button', { name: '复制' })
    session('teacher-two')
    fireEvent.click(duplicate)
    expect(api.duplicateTeacherAssignment).not.toHaveBeenCalled()
  })

  it('失败显示可重试错误而非无任务，重试成功为空后才显示空态', async () => {
    vi.mocked(api.fetchTeacherStudentDetail).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(detail('student-a'))
    render(<AssignmentsPanel {...props({ manageStudentId: 'student-a' })} />)
    const manage = screen.getByRole('region', { name: '任务管理（按学员）' })
    expect(await within(manage).findByRole('alert')).toHaveTextContent('读取任务列表失败')
    expect(within(manage).queryByText('这位学员还没有任务。')).not.toBeInTheDocument()
    fireEvent.click(within(manage).getByRole('button', { name: '重试' }))
    expect(await within(manage).findByText('这位学员还没有任务。')).toBeInTheDocument()
    expect(within(manage).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('切学员时旧列表立即撤下，旧写请求成功不能刷新或清掉新学员编辑器', async () => {
    const saved = deferred<PracticeAssignmentView>()
    vi.mocked(api.patchTeacherAssignment).mockReturnValueOnce(saved.promise)
    vi.mocked(api.fetchTeacherStudentDetail).mockImplementation(async (id) => detail(id, id === 'student-a' ? '甲的任务' : '乙的任务'))
    const callbacks = props({ manageStudentId: 'student-a' })
    const view = render(<AssignmentsPanel {...callbacks} />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑任务「甲的任务」' }))
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }))
    view.rerender(<AssignmentsPanel {...callbacks} manageStudentId="student-b" />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑任务「乙的任务」' }))
    await act(async () => { saved.resolve(assignment()) })
    expect(screen.getByRole('textbox', { name: '编辑任务标题' })).toHaveValue('乙的任务')
    expect(callbacks.onChanged).not.toHaveBeenCalled()
    expect(callbacks.onNotice).not.toHaveBeenCalled()
  })
})

describe('教师任务曲谱归属', () => {
  it('切批量即时撤下私谱，提交不能带隐藏的旧 scoreId', async () => {
    render(<AssignmentsPanel {...props()} />)
    await selectPrivateScore()
    fireEvent.change(titleInput(), { target: { value: '批量训练' } })
    fireEvent.click(screen.getByRole('button', { name: /批量布置任务/ }))
    expect(within(scoreSelect()).queryByRole('option', { name: '甲的私谱' })).not.toBeInTheDocument()
    expect(scoreSelect()).toHaveValue('')
    selectStudent('乙学员')
    fireEvent.click(screen.getByRole('button', { name: '批量布置给 2 位学员' }))
    await waitFor(() => expect(api.batchCreateTeacherAssignments).toHaveBeenCalled())
    expect(vi.mocked(api.batchCreateTeacherAssignments).mock.calls[0][0]).toMatchObject({ studentIds: ['student-a', 'student-b'], scoreId: null })
  })

  it('切到乙后即使其曲谱尚未加载也不能提交甲私谱，迟到的甲选项不回灌', async () => {
    const next = deferred<TeacherAssignmentOptions>()
    render(<AssignmentsPanel {...props()} />)
    await selectPrivateScore()
    vi.mocked(api.fetchTeacherAssignmentOptions).mockImplementation((id) => id === 'student-b' ? next.promise : Promise.resolve(options))
    selectStudent('乙学员')
    expect(within(scoreSelect()).queryByRole('option', { name: '甲的私谱' })).not.toBeInTheDocument()
    fireEvent.change(titleInput(), { target: { value: '乙训练' } })
    fireEvent.click(screen.getByRole('button', { name: '布置任务' }))
    await waitFor(() => expect(api.createTeacherAssignment).toHaveBeenCalled())
    expect(vi.mocked(api.createTeacherAssignment).mock.calls[0][0]).toMatchObject({ studentId: 'student-b', scoreId: null })
    await act(async () => { next.resolve({ ...options, studentScores: [{ id: 'private-b', title: '乙的私谱' }] }) })
    expect(scoreSelect()).toHaveValue('')
  })

  it('合法公共谱在单人、批量和切学员之间保留', async () => {
    render(<AssignmentsPanel {...props()} />)
    await within(scoreSelect()).findByRole('option', { name: '公共练习谱' })
    selectStudent('甲学员')
    fireEvent.change(scoreSelect(), { target: { value: 'public-score' } })
    fireEvent.click(screen.getByRole('button', { name: /批量布置任务/ }))
    expect(scoreSelect()).toHaveValue('public-score')
    fireEvent.click(screen.getByRole('button', { name: /单人任务/ }))
    selectStudent('乙学员')
    await within(scoreSelect()).findByRole('option', { name: '乙的私谱' })
    expect(scoreSelect()).toHaveValue('public-score')
  })

  it('恢复草稿后选项仍在加载时切模式，不误删此前已验证的公共谱', async () => {
    const callbacks = props()
    const first = render(<AssignmentsPanel {...callbacks} />)
    await within(scoreSelect()).findByRole('option', { name: '公共练习谱' })
    selectStudent('甲学员')
    fireEvent.change(scoreSelect(), { target: { value: 'public-score' } })
    first.unmount()
    const pending = deferred<TeacherAssignmentOptions>()
    vi.mocked(api.fetchTeacherAssignmentOptions).mockImplementation((id) => id ? Promise.resolve({ ...options, studentScores: [] }) : pending.promise)
    render(<AssignmentsPanel {...callbacks} />)
    fireEvent.click(screen.getByRole('button', { name: /批量布置任务/ }))
    await act(async () => { pending.resolve(options) })
    expect(scoreSelect()).toHaveValue('public-score')
  })

  it('学员曲谱失败诚实提示并可重试，不影响纯文本布置', async () => {
    vi.mocked(api.fetchTeacherAssignmentOptions).mockImplementationOnce(async () => options).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...options, studentScores: [{ id: 'private-a', title: '甲的私谱' }] })
    render(<AssignmentsPanel {...props()} />)
    selectStudent('甲学员')
    expect(await screen.findByRole('alert')).toHaveTextContent('学员曲谱读取失败')
    fireEvent.click(screen.getByRole('button', { name: '重试学员曲谱' }))
    await within(scoreSelect()).findByRole('option', { name: '甲的私谱' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('迟到的甲曲谱响应不能覆盖乙的选项', async () => {
    const old = deferred<TeacherAssignmentOptions>()
    vi.mocked(api.fetchTeacherAssignmentOptions).mockImplementation((id) => id === 'student-a' ? old.promise : Promise.resolve({ ...options, studentScores: id === 'student-b' ? [{ id: 'private-b', title: '乙的私谱' }] : [] }))
    render(<AssignmentsPanel {...props()} />)
    selectStudent('甲学员')
    selectStudent('乙学员')
    await within(scoreSelect()).findByRole('option', { name: '乙的私谱' })
    await act(async () => { old.resolve({ ...options, studentScores: [{ id: 'private-a', title: '甲的私谱' }] }) })
    expect(within(scoreSelect()).queryByRole('option', { name: '甲的私谱' })).not.toBeInTheDocument()
    expect(within(scoreSelect()).getByRole('option', { name: '乙的私谱' })).toBeInTheDocument()
  })
})

describe('教师新建任务草稿', () => {
  it('重挂恢复表单、模式与授权选择，并过滤已失去授权的学员', async () => {
    const callbacks = props()
    const view = render(<AssignmentsPanel {...callbacks} />)
    await within(scoreSelect()).findByRole('option', { name: '公共练习谱' })
    fireEvent.click(screen.getByRole('button', { name: /批量布置任务/ }))
    selectStudent('甲学员'); selectStudent('乙学员')
    fireEvent.change(titleInput(), { target: { value: '下周音阶' } })
    fireEvent.change(screen.getByRole('textbox', { name: '练习任务内容' }), { target: { value: '慢速三遍' } })
    fireEvent.change(screen.getByRole('combobox', { name: '练习技巧' }), { target: { value: 'finger-speed' } })
    fireEvent.change(scoreSelect(), { target: { value: 'public-score' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: '目标分钟数' }), { target: { value: '20' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: '目标次数' }), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('任务期限'), { target: { value: '2026-11-01' } })
    view.unmount()
    const restored = render(<AssignmentsPanel {...callbacks} students={[students[1]]} />)
    expect(titleInput()).toHaveValue('下周音阶')
    expect(screen.getByRole('textbox', { name: '练习任务内容' })).toHaveValue('慢速三遍')
    expect(screen.getByRole('button', { name: /批量布置任务/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('checkbox', { name: /乙学员/ })).toBeChecked()
    expect(screen.getByRole('spinbutton', { name: '目标分钟数' })).toHaveValue(20)
    expect(screen.getByRole('spinbutton', { name: '目标次数' })).toHaveValue(3)
    expect(screen.getByLabelText('任务期限')).toHaveValue('2026-11-01')
    await waitFor(() => expect(scoreSelect()).toHaveValue('public-score'))
    expect(screen.getByRole('combobox', { name: '练习技巧' })).toHaveValue('finger-speed')
    fireEvent.click(screen.getByRole('button', { name: '布置任务' }))
    await waitFor(() => expect(api.batchCreateTeacherAssignments).toHaveBeenCalled())
    expect(vi.mocked(api.batchCreateTeacherAssignments).mock.calls[0][0].studentIds).toEqual(['student-b'])
    restored.unmount()
    render(<AssignmentsPanel {...callbacks} />)
    expect(titleInput()).toHaveValue('')
    expect(screen.getAllByRole('checkbox').every((item) => !(item as HTMLInputElement).checked)).toBe(true)
  })

  it('账号命名空间互不泄露，切回原老师可恢复其草稿', () => {
    const callbacks = props()
    const first = render(<AssignmentsPanel {...callbacks} />)
    fireEvent.change(titleInput(), { target: { value: '老师甲草稿' } })
    selectStudent('甲学员')
    first.unmount()
    session('teacher-two')
    const second = render(<AssignmentsPanel {...callbacks} />)
    expect(titleInput()).toHaveValue('')
    expect(screen.getByRole('checkbox', { name: /甲学员/ })).not.toBeChecked()
    fireEvent.change(titleInput(), { target: { value: '老师乙草稿' } })
    second.unmount()
    session('teacher-one')
    render(<AssignmentsPanel {...callbacks} />)
    expect(titleInput()).toHaveValue('老师甲草稿')
    expect(screen.getByRole('checkbox', { name: /甲学员/ })).toBeChecked()
  })

  it('提交期间的新输入与新选择不被旧成功响应清空，重挂仍是新版', async () => {
    const pending = deferred<PracticeAssignmentView>()
    vi.mocked(api.createTeacherAssignment).mockReturnValueOnce(pending.promise)
    const callbacks = props()
    const view = render(<AssignmentsPanel {...callbacks} />)
    selectStudent('甲学员')
    fireEvent.change(titleInput(), { target: { value: '已提交版本' } })
    fireEvent.click(screen.getByRole('button', { name: '布置任务' }))
    fireEvent.change(titleInput(), { target: { value: '仍在编辑的新版' } })
    selectStudent('乙学员')
    await act(async () => { pending.resolve(assignment()) })
    expect(titleInput()).toHaveValue('仍在编辑的新版')
    expect(screen.getByRole('checkbox', { name: /乙学员/ })).toBeChecked()
    view.unmount()
    render(<AssignmentsPanel {...callbacks} />)
    expect(titleInput()).toHaveValue('仍在编辑的新版')
    expect(screen.getByRole('checkbox', { name: /乙学员/ })).toBeChecked()
  })

  it('提交后重挂并继续输入，原实例迟到的成功不得清掉新版存储', async () => {
    const pending = deferred<PracticeAssignmentView>()
    vi.mocked(api.createTeacherAssignment).mockReturnValueOnce(pending.promise)
    const callbacks = props()
    const first = render(<AssignmentsPanel {...callbacks} />)
    selectStudent('甲学员')
    fireEvent.change(titleInput(), { target: { value: '上一版' } })
    fireEvent.click(screen.getByRole('button', { name: '布置任务' }))
    first.unmount()
    const second = render(<AssignmentsPanel {...callbacks} />)
    fireEvent.change(titleInput(), { target: { value: '重挂后的新版' } })
    await act(async () => { pending.resolve(assignment()) })
    expect(titleInput()).toHaveValue('重挂后的新版')
    second.unmount()
    render(<AssignmentsPanel {...callbacks} />)
    expect(titleInput()).toHaveValue('重挂后的新版')
    expect(callbacks.onChanged).not.toHaveBeenCalled()
    expect(callbacks.onNotice).not.toHaveBeenCalled()
  })

  it('仍在加载选项的未知关联谱不能绕过提交校验', () => {
    const pending = deferred<TeacherAssignmentOptions>()
    vi.mocked(api.fetchTeacherAssignmentOptions).mockReturnValue(pending.promise)
    window.sessionStorage.setItem('tingxian:teacher-assignment-draft:teacher-one', JSON.stringify({
      form: { title: '恢复的任务', text: '', techniqueId: '', targetMinutes: '', targetRepetitions: '', dueDate: '', scoreId: 'unknown-score' },
      checkedIds: ['student-a'], assignMode: 'single', version: 'restored-version', publicScoreId: 'unknown-score',
    }))
    const callbacks = props()
    render(<AssignmentsPanel {...callbacks} />)
    fireEvent.click(screen.getByRole('button', { name: '布置任务' }))
    expect(api.createTeacherAssignment).not.toHaveBeenCalled()
    expect(callbacks.onNotice).toHaveBeenCalledWith('关联曲谱不可用，请重新选择后再布置。')
    expect(scoreSelect()).toHaveValue('')
  })

  it('布置失败保留当前草稿，存储不可用时仍可编辑和提交', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage denied') })
    vi.mocked(api.createTeacherAssignment).mockRejectedValueOnce(new Error('offline'))
    const callbacks = props()
    render(<AssignmentsPanel {...callbacks} />)
    selectStudent('甲学员')
    fireEvent.change(titleInput(), { target: { value: '失败后保留' } })
    fireEvent.click(screen.getByRole('button', { name: '布置任务' }))
    await waitFor(() => expect(callbacks.onNotice).toHaveBeenCalledWith('任务布置失败，请稍后再试。', undefined))
    expect(titleInput()).toHaveValue('失败后保留')
    expect(screen.getByRole('checkbox', { name: /甲学员/ })).toBeChecked()
  })
})

describe('教师任务导航意图', () => {
  it('create 预选目标并显示新建，manage 定位管理，不因普通重渲染覆盖新输入', async () => {
    const user = userEvent.setup()
    const back = vi.fn()
    function Harness({ navigation }: { navigation: { studentId: string; mode: 'create' | 'manage'; requestId: number } }) {
      const [selected, setSelected] = useState<string | null>(null)
      return <AssignmentsPanel {...props()} manageStudentId={selected} onSelectManageStudent={setSelected} navigation={navigation} onBackToStudent={back} />
    }
    const view = render(<Harness navigation={{ studentId: 'student-a', mode: 'create', requestId: 1 }} />)
    expect(screen.getByRole('checkbox', { name: /甲学员/ })).toBeChecked()
    expect(screen.getByRole('button', { name: '新建任务' })).toHaveAttribute('aria-pressed', 'true')
    selectStudent('乙学员')
    fireEvent.change(titleInput(), { target: { value: '导航后的草稿' } })
    view.rerender(<Harness navigation={{ studentId: 'student-a', mode: 'create', requestId: 1 }} />)
    expect(screen.getByRole('checkbox', { name: /乙学员/ })).toBeChecked()
    expect(titleInput()).toHaveValue('导航后的草稿')
    view.rerender(<Harness navigation={{ studentId: 'student-b', mode: 'manage', requestId: 2 }} />)
    expect(screen.getByRole('button', { name: '管理任务' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('combobox', { name: '查看哪位学员的任务' })).toHaveValue('student-b')
    expect(titleInput()).toHaveValue('导航后的草稿')
    await user.click(screen.getByRole('button', { name: '返回学员详情' }))
    expect(back).toHaveBeenCalledOnce()
  })
})
