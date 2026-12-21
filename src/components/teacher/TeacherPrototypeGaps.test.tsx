/**
 * 教师端原型缺口补齐(2026-10-01 偏差登记 P1)的组件契约:
 * - 待办右栏「近期动态」卡:加载/失败/空态诚实,条目按类型跳对应处理区;
 * - 任务创建结构化:单人/批量 tab + 任务标题 + 曲目(学员谱/曲谱库)+ 技巧(62 项目录);
 * - 评级面板顶部「待确认技能证据」区:最新演奏视频入口 + 最近练习条数与分钟。
 * 服务端由 test/mockPracticeServer.ts 内存模拟;TodosPanel 为纯 props 渲染。
 */

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { clearLocalData } from '../../lib/db'
import { API_BASE } from '../../lib/api/client'
import type { TeacherActivityItem, TeacherStudentSummary, TeacherTodos } from '../../lib/api/teacher'
import { SKILL_TREE_OPTIONS } from '../../domain/skillChart'
import { createMockPracticeServer } from '../../test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from '../../test/mockAuth'
import { TodosPanel } from './TodosPanel'
import { AssignmentsPanel } from './AssignmentsPanel'
import { RatingPanel } from './RatingPanel'

const EMPTY_TODOS: TeacherTodos = {
  counts: { pendingVideos: 0, dueSoonAssignments: 0, idleStudents: 0, techniquesToConfirm: 0, pendingRedemptions: 0 },
  pendingVideos: [], dueSoonAssignments: [], idleStudents: [], techniquesToConfirm: [], pendingRedemptions: [],
}

function renderTodos(activity: TeacherActivityItem[] | null, overrides: Partial<Parameters<typeof TodosPanel>[0]> = {}) {
  const callbacks = {
    onOpenVideos: vi.fn(),
    onOpenAssignments: vi.fn(),
    onOpenStudent: vi.fn(),
    onOpenRating: vi.fn(),
    onOpenTasks: vi.fn(),
    onOpenStudents: vi.fn(),
    onOpenRatingArea: vi.fn(),
  }
  render(<TodosPanel todos={EMPTY_TODOS} activity={activity} activityError="" {...callbacks} {...overrides} />)
  return callbacks
}

const ACTIVITY_FIXTURE: TeacherActivityItem[] = [
  { id: 'assignment.completed:a1', type: 'assignment.completed', actor: { id: 'mock-ken', name: '胖哒', role: 'student' }, studentId: 'mock-ken', subject: '完成了任务「每日音阶」', at: new Date().toISOString(), href: 'assignment:a1', assignmentId: 'a1' },
  { id: 'video.submitted:v1', type: 'video.submitted', actor: { id: 'mock-test', name: '阿橘', role: 'student' }, studentId: 'mock-test', subject: '提交了练习视频《欢乐颂》', at: new Date().toISOString(), href: 'video:v1', videoId: 'v1' },
  { id: 'rating.confirmed:r1', type: 'rating.confirmed', actor: { id: 'mock-laoshi', name: '周老师', role: 'teacher' }, studentId: 'mock-ken', subject: '确认了技能评级（和弦弹奏 · C 级）', at: new Date().toISOString(), href: 'rating:r1', ratingId: 'r1', techniqueId: 'chord' },
  { id: 'checkin:c1', type: 'checkin', actor: { id: 'mock-ken', name: '胖哒', role: 'student' }, studentId: 'mock-ken', subject: '打卡 2026-10-01（20 分钟）', at: new Date().toISOString(), href: 'student:mock-ken' },
]

describe('教师待办 · 近期动态卡', () => {
  afterEach(() => cleanup())

  it('加载中与空态都诚实展示', () => {
    renderTodos(null)
    expect(screen.getByText('正在读取近期动态…')).toBeInTheDocument()
    cleanup()

    renderTodos([])
    expect(screen.getByText(/最近还没有学员动态/)).toBeInTheDocument()
    cleanup()

    renderTodos([], { activityError: '近期动态读取失败，待办与统计不受影响。', activity: [] })
    expect(screen.getByRole('alert')).toHaveTextContent('近期动态读取失败')
  })

  it('渲染动态条目并按类型跳对应处理区', async () => {
    const callbacks = renderTodos(ACTIVITY_FIXTURE)
    const user = userEvent.setup()
    const list = screen.getByRole('list', { name: '近期动态' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
    expect(within(list).getByText(/完成了任务「每日音阶」/)).toBeInTheDocument()
    expect(within(list).getAllByText('刚刚')).not.toHaveLength(0)

    await user.click(within(list).getByRole('button', { name: /完成了任务/ }))
    expect(callbacks.onOpenAssignments).toHaveBeenCalledWith('mock-ken')
    await user.click(within(list).getByRole('button', { name: /提交了练习视频/ }))
    expect(callbacks.onOpenVideos).toHaveBeenCalled()
    await user.click(within(list).getByRole('button', { name: /确认了技能评级/ }))
    expect(callbacks.onOpenRating).toHaveBeenCalledWith('mock-ken', 'chord')
    await user.click(within(list).getByRole('button', { name: /打卡/ }))
    expect(callbacks.onOpenStudent).toHaveBeenCalledWith('mock-ken')
  })
})

/* ── 任务创建结构化 ── */

const STUDENT_SUMMARIES: TeacherStudentSummary[] = [
  { id: 'mock-ken', username: 'ken', displayName: 'ken', status: 'active', totalSeconds: 0, lastCheckinDate: null, currentScoreTitle: null },
  { id: 'mock-test', username: 'test', displayName: 'test', status: 'active', totalSeconds: 0, lastCheckinDate: null, currentScoreTitle: null },
]

function renderAssignments() {
  const notices: string[] = []
  render(<AssignmentsPanel students={STUDENT_SUMMARIES} manageStudentId={null}
    onSelectManageStudent={() => undefined} onChanged={() => undefined} onNotice={(text) => notices.push(text)} />)
  return { notices }
}

describe('教师任务 · 结构化创建', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })
  afterEach(() => cleanup())

  it('未选择学员时也展示任务状态页签，保持原型的默认任务筛选入口', () => {
    renderAssignments()

    const tabs = screen.getByRole('group', { name: '按状态筛选任务' })
    expect(within(tabs).getByRole('button', { name: '全部 0 条任务' })).toBeInTheDocument()
    expect(within(tabs).getByRole('button', { name: '待完成 0 条任务' })).toBeInTheDocument()
    expect(within(tabs).getByRole('button', { name: '已完成 0 条任务' })).toBeInTheDocument()
  })

  it('技巧下拉来自 62 项技巧树目录;标题/说明至少填一个', async () => {
    expect(SKILL_TREE_OPTIONS).toHaveLength(62)
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.seedTeacherStudent('ken')
    const { notices } = renderAssignments()

    // 单人/批量 tab 与结构化字段
    expect(screen.getByRole('button', { name: /单人任务/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('textbox', { name: '任务标题' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '练习任务内容' })).toBeInTheDocument()

    // 技巧下拉:62 项 + 占位项,按技巧树六系分组(选项随 options 端点异步到达)
    const techniqueSelect = screen.getByRole('combobox', { name: '练习技巧' })
    await within(techniqueSelect).findByRole('option', { name: '音阶旋律' })
    expect(within(techniqueSelect).getAllByRole('option')).toHaveLength(63)
    expect(within(techniqueSelect).getByRole('group', { name: '基础单音' })).toBeInTheDocument()

    // 标题与说明都空 → 诚实提示,不发请求
    const user = userEvent.setup()
    await user.click(screen.getByRole('checkbox', { name: /ken/ }))
    await user.click(screen.getByRole('button', { name: '布置任务' }))
    expect(notices).toContain('先填写任务标题或任务说明。')
    expect(server.calls.some((call) => call.path === `${API_BASE}/teacher/assignments`)).toBe(false)
  })

  it('只填标题即可布置(标题即任务内容);只填说明保持旧行为(title 为 null)', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.seedTeacherStudent('ken')
    const { notices } = renderAssignments()
    const user = userEvent.setup()

    await user.click(screen.getByRole('checkbox', { name: /ken/ }))
    await user.type(screen.getByRole('textbox', { name: '任务标题' }), '每日音阶练习')
    await user.selectOptions(screen.getByRole('combobox', { name: '练习技巧' }), 'finger-speed')
    await user.click(screen.getByRole('button', { name: '布置任务' }))
    await vi.waitFor(() => expect(notices).toContain('练习任务已发给 ken。'))

    const created = server.calls.find((call) => call.path === `${API_BASE}/teacher/assignments` && call.method === 'POST')
    expect(created?.body).toMatchObject({ title: '每日音阶练习', text: '每日音阶练习', techniqueId: 'finger-speed' })

    // 旧路径:只写任务说明 → 请求不带 title,视图 title 为 null
    await user.click(screen.getByRole('checkbox', { name: /ken/ }))
    await user.type(screen.getByRole('textbox', { name: '练习任务内容' }), '自由练习 20 分钟')
    await user.click(screen.getByRole('button', { name: '布置任务' }))
    await vi.waitFor(() => expect(notices.filter((text) => text === '练习任务已发给 ken。').length).toBe(2))
    const legacy = server.calls.filter((call) => call.path === `${API_BASE}/teacher/assignments` && call.method === 'POST')[1]
    expect(legacy?.body.text).toBe('自由练习 20 分钟')
    expect(legacy?.body.title).toBeUndefined()
  })

  it('单人模式关联学员当前谱;批量 tab 走批量端点并带标题', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.seedTeacherStudent('ken')
    server.seedTeacherStudent('test')
    server.seedTeacherScore('ken', { title: '欢乐颂', isCurrent: true })
    const { notices } = renderAssignments()
    const user = userEvent.setup()

    // 单人:勾选 ken 后曲目下拉出现 TA 的当前谱
    await user.click(screen.getByRole('checkbox', { name: /ken/ }))
    const scoreSelect = screen.getByRole('combobox', { name: '关联曲谱' })
    await within(scoreSelect).findByRole('option', { name: '欢乐颂（当前谱）' })

    // 切批量 tab:ken 保持勾选,再勾 test,走 /teacher/assignments/batch
    await user.click(screen.getByRole('button', { name: /批量布置任务/ }))
    await user.click(screen.getByRole('checkbox', { name: /test/ }))
    await user.type(screen.getByRole('textbox', { name: '任务标题' }), '节奏训练')
    await user.click(screen.getByRole('button', { name: '批量布置给 2 位学员' }))
    await vi.waitFor(() => expect(notices).toContain('练习任务已批量布置给 2 位学员。'))
    const batch = server.calls.find((call) => call.path === `${API_BASE}/teacher/assignments/batch`)
    expect(batch?.body).toMatchObject({ title: '节奏训练', text: '节奏训练' })
    expect(batch?.body.studentIds).toHaveLength(2)
  })
})

/* ── 评级证据区 ── */

describe('教师评级 · 待确认技能证据', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })
  afterEach(() => cleanup())

  it('选中学员后展示最新演奏视频与最近练习条数/分钟;技巧切换联动当前等级', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.seedTeacherStudent('ken')
    server.seedTeacherVideo('ken', { title: '欢乐颂练习 1001', aiComment: '节奏稳' })
    server.seedTeacherSession('ken', { seconds: 600 })
    server.seedTeacherSession('ken', { seconds: 1200 })
    server.seedTeacherRating('ken', 'chord', 'C')
    const onOpenVideos = vi.fn()
    render(<RatingPanel students={[STUDENT_SUMMARIES[0]]} preset={null} redemptions={[]}
      onChanged={() => undefined} onNotice={() => undefined} onOpenVideos={onOpenVideos} />)
    const user = userEvent.setup()

    await user.selectOptions(screen.getByRole('combobox', { name: '为哪位学员评分' }), 'mock-ken')
    const evidence = await screen.findByRole('region', { name: /待确认的技能证据/ }) ?? null

    // 证据区:默认技巧 single-note 尚未评级;切到和弦弹奏显示当前 C 级
    expect(within(evidence).getByText(/尚未评级/)).toBeInTheDocument()
    await user.selectOptions(within(evidence).getByRole('combobox', { name: '查看哪项技巧的证据' }), 'chord')
    expect(within(evidence).getByText(/惯用级|初解级|C/)).toBeInTheDocument()

    // 最新演奏视频 + 入口;最近练习:2 次共 30 分钟(诚实口径,人工复核提示)
    expect(within(evidence).getByText(/欢乐颂练习 1001/)).toBeInTheDocument()
    expect(within(evidence).getByText(/最近 2 次 · 共 30 分钟/)).toBeInTheDocument()
    expect(within(evidence).getByText(/请结合视频与实际表现进行判断/)).toBeInTheDocument()
    await user.click(within(evidence).getByRole('button', { name: '去视频区查看' }))
    expect(onOpenVideos).toHaveBeenCalled()

    // D~S 评级按钮保留不变
    expect(screen.getByRole('group', { name: '为和弦弹奏评级' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: '为和弦弹奏评级' })).getAllByRole('button').map((button) => button.textContent)).toEqual(['D', 'C', 'B', 'A', 'S'])
  })

  it('学员还没有视频时证据区诚实空态,不提供播放入口', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.seedTeacherStudent('ken')
    render(<RatingPanel students={[STUDENT_SUMMARIES[0]]} preset={null} redemptions={[]}
      onChanged={() => undefined} onNotice={() => undefined} onOpenVideos={() => undefined} />)
    const user = userEvent.setup()

    await user.selectOptions(screen.getByRole('combobox', { name: '为哪位学员评分' }), 'mock-ken')
    const evidence = await screen.findByRole('region', { name: /待确认的技能证据/ })
    expect(within(evidence).getByText(/还没有演奏视频/)).toBeInTheDocument()
    expect(within(evidence).getByText(/最近 0 次/)).toBeInTheDocument()
    expect(within(evidence).queryByRole('button', { name: '去视频区查看' })).not.toBeInTheDocument()
  })
})
