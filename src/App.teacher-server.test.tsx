import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { API_BASE } from './lib/api/client'
import { getSessionUser } from './lib/api/auth'
import { createTeacherAssignment } from './lib/api/teacher'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'

/* 与 App.tsx / mockPracticeServer 一致的「上海今天」 */
function shanghaiToday(): string {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
}

/** 顶部统计卡里某一项的计数(统计卡 label → 同卡 <b>)。 */
function statCount(label: string): string | null | undefined {
  const stats = screen.getByRole('list', { name: '待办统计' })
  return within(stats).getByText(label).closest('.tch-todo-stat')?.querySelector('b')?.textContent
}

/* P9 老师后台的服务端契约集成:待办五桶 / 任务管理 / 评级预览+补发 / 视频点评草稿 / 学员详情。
   服务端由 test/mockPracticeServer.ts 内存模拟(契约对齐 server/routes-teacher.mjs);
   身份沿用 mockAuth 会话标记(laoshi = 纯 teacher 角色),学员 id 规则 mock-<username>。 */
describe('P9 老师后台与服务端契约', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  it('待办首页渲染五项统计与统一列表;默认不拉视频列表,点「去点评」才进视频区', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('laoshi')
    server.seedTeacherStudent('ken')
    server.seedTeacherStudent('test')
    server.seedTeacherVideo('ken', { title: 'ken 的欢乐颂练习' })
    server.seedTeacherSession('ken', { seconds: 600 }) // ken 今天练过 → 不在未练习项;9 项技能有练习量待确认
    server.seedTeacherRedemption('ken', { itemId: 'gift-milk-tea' })
    await createTeacherAssignment({ studentId: 'mock-ken', text: '练 C 大调音阶', dueDate: shanghaiToday() })
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    await screen.findByRole('heading', { name: /待办列表/ })

    expect(statCount('待点评视频')).toBe('1')
    expect(statCount('到期任务')).toBe('1')
    expect(statCount('未练习学员')).toBe('1') // test 今日无会话
    expect(statCount('待确认技能')).toBe('9') // ken 有练习量且 9 项技能均未评级
    expect(statCount('待发礼品')).toBe('1')
    expect(screen.getByText('进入「评级」即可批准兑换；线下交付后再登记为已发放。')).toBeInTheDocument()

    // 统一列表:五种待办合并展示,带优先级标签
    const list = screen.getByRole('list', { name: '待办列表' })
    expect(within(list).getAllByText(/^(高|中|低)$/)).not.toHaveLength(0)
    expect(within(list).getByText(/ken 的欢乐颂练习/)).toBeInTheDocument()
    expect(within(list).getByText(/练 C 大调音阶/)).toBeInTheDocument()

    // 视频大列表不随首页默认加载
    expect(server.calls.some((call) => call.path === `${API_BASE}/teacher/videos`)).toBe(false)

    await user.click(within(list).getByRole('button', { name: '去点评' }))
    expect(await screen.findByText('ken 的欢乐颂练习')).toBeInTheDocument()
    expect(server.calls.some((call) => call.path === `${API_BASE}/teacher/videos` && call.method === 'GET')).toBe(true)
  })

  it('任务区:创建 → 管理列表 → 撤回 → 复制,全程走服务端写接口', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('laoshi')
    server.seedTeacherStudent('ken')
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    await user.click(screen.getByRole('button', { name: '任务' }))

    // 新建:勾选 ken,填任务内容,单个学员走 POST /teacher/assignments
    await screen.findByText('布置练习任务')
    await user.click(screen.getByRole('checkbox', { name: /ken/ }))
    await user.type(screen.getByRole('textbox', { name: '练习任务内容' }), '欢乐颂前八小节，60 BPM 弹三遍')
    await user.click(screen.getByRole('button', { name: '布置任务' }))
    expect(await screen.findByText('练习任务已发给 ken。')).toBeInTheDocument()
    const createCall = server.calls.find((call) => call.path === `${API_BASE}/teacher/assignments` && call.method === 'POST')
    expect(createCall?.body.text).toBe('欢乐颂前八小节，60 BPM 弹三遍')
    expect(createCall?.idempotencyKey).toBeTruthy()

    // 管理:按学员查看 → 待完成 → 撤回 → 已撤回 → 复制 → 新的待完成
    await user.selectOptions(screen.getByRole('combobox', { name: '查看哪位学员的任务' }), 'mock-ken')
    expect(await screen.findByText('欢乐颂前八小节，60 BPM 弹三遍')).toBeInTheDocument()
    expect(screen.getByText('待完成')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '撤回' }))
    expect(await screen.findByText('任务已撤回，学员端不再要求完成。')).toBeInTheDocument()
    expect(await screen.findByText('已撤回')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '复制' }))
    expect(await screen.findByText('已复制为一条新的待完成任务。')).toBeInTheDocument()
    expect(await screen.findByText('待完成')).toBeInTheDocument()
    expect(screen.getAllByText('欢乐颂前八小节，60 BPM 弹三遍')).toHaveLength(2)
    expect(screen.getByText('已撤回')).toBeInTheDocument()
  })

  it('评级区:预览奖励 → 确认提交 → 发奖失败进「待补发」→ 恢复后补发成功', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('laoshi')
    server.seedTeacherStudent('ken')
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    await user.click(screen.getByRole('button', { name: '评级' }))
    await user.selectOptions(screen.getByRole('combobox', { name: '为哪位学员评分' }), 'mock-ken')

    // 点级别先出预览(积分/奖章/服务端 hint 原文)
    const singleNoteGroup = await screen.findByRole('group', { name: '为单音音高评级' })
    await user.click(within(singleNoteGroup).getByRole('button', { name: 'B' }))
    const preview = await screen.findByRole('dialog', { name: '评级奖励预览' })
    expect(preview).toHaveTextContent('确认评级：单音音高 → 黄金（B 级）')
    expect(preview).toHaveTextContent('奖励：120 积分 + 黄金奖章')
    expect(preview).toHaveTextContent('提交后将发放积分与奖章')

    await user.click(within(preview).getByRole('button', { name: '确认提交评级' }))
    expect(await screen.findByText(/已把「单音音高」黄金（B 级）评给学员/)).toBeInTheDocument()

    // 发奖异常:评级保留、进「待补发奖励」,不要求重复评级
    server.setTeacherAwardFailure(true)
    const openStringGroup = screen.getByRole('group', { name: '为空弦控制评级' })
    await user.click(within(openStringGroup).getByRole('button', { name: 'C' }))
    const secondPreview = await screen.findByRole('dialog', { name: '评级奖励预览' })
    await user.click(within(secondPreview).getByRole('button', { name: '确认提交评级' }))
    expect(await screen.findByText(/已保存，但奖励发放失败/)).toBeInTheDocument()
    expect(await screen.findByText('待补发奖励')).toBeInTheDocument()

    // 恢复后补发入账,待补发区清空
    server.setTeacherAwardFailure(false)
    await user.click(screen.getByRole('button', { name: '补发奖励' }))
    expect(await screen.findByText(/补发成功：80 积分与奖章已入账/)).toBeInTheDocument()
    expect(screen.queryByText('待补发奖励')).not.toBeInTheDocument()
  })

  it('视频区:评语草稿自动存本机,保存评语清草稿并同步;AI 缺失不阻塞', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('laoshi')
    server.seedTeacherStudent('ken')
    const video = server.seedTeacherVideo('ken', { title: 'ken 的空弦练习', aiComment: null })
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    await user.click(screen.getByRole('button', { name: /^视频/ }))
    await user.click(await screen.findByRole('button', { name: '点评' }))

    // AI 点评缺失与视频文件不在服务端都不阻塞老师写评语
    expect(await screen.findByText(/暂无 AI 点评/)).toBeInTheDocument()
    expect(screen.getByText(/暂无可播放的视频文件/)).toBeInTheDocument()

    const teacherId = getSessionUser()!.id
    const draftKey = `tingxian-teacher-comment-draft:v2:${encodeURIComponent(teacherId)}:${encodeURIComponent(video.id)}`
    await user.type(screen.getByRole('textbox', { name: '老师评语' }), '手腕放松，音色比上周稳。')
    expect(JSON.parse(window.localStorage.getItem(draftKey)!).text).toBe('手腕放松，音色比上周稳。')
    expect(screen.getByText('草稿已自动保存在本机。')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '保存评语' }))
    expect(await screen.findByText('评语已保存并同步给 ken。')).toBeInTheDocument()
    expect(window.localStorage.getItem(draftKey)).toBeNull()

    // 保存后留在详情页可继续修改;回到列表显示「已点评」
    expect(await screen.findByRole('button', { name: '保存修改' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /返回视频列表/ }))
    expect(await screen.findByText('已点评')).toBeInTheDocument()
  })

  it('学员区:详情页展示服务端全块数据(分钟/曲谱/任务证据/视频双评/评级/世界/彩蛋)', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('laoshi')
    server.seedTeacherStudent('ken', { displayName: '小肯', worldId: 'forest', worldName: '星光森林' })
    server.seedTeacherScore('ken', { title: '欢乐颂进阶版', isCurrent: true })
    await createTeacherAssignment({ studentId: 'mock-ken', text: '每天热身五分钟' })
    // 布置之后的练习会话 → 完成证据 1 次
    server.seedTeacherSession('ken', { seconds: 900, startedAt: new Date(Date.now() + 1000).toISOString() })
    server.seedTeacherVideo('ken', { title: 'ken 的欢乐颂', aiComment: 'AI：音准不错', teacherComment: '老师：继续保持' })
    server.seedTeacherRating('ken', 'single-note', 'B', { note: '节奏稳多了' })
    server.seedTeacherChest('ken', { date: shanghaiToday(), reward: { kind: 'points', name: '星星积分', amount: 15 } })
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    await user.click(screen.getByRole('button', { name: '学员' }))
    await user.click(await screen.findByRole('button', { name: '查看详情' }))

    // 概览:今日/本周各 15 分钟,累计 1 次
    const grid = await screen.findByText('今日练习')
    const overviewGrid = grid.closest('.td-kv-grid')!
    expect(overviewGrid).toHaveTextContent('今日练习')
    expect(overviewGrid).toHaveTextContent('15 分钟')
    expect(overviewGrid).toHaveTextContent('本周练习')
    expect(overviewGrid).toHaveTextContent('1 次')

    // 当前曲谱与历史
    expect(screen.getAllByText('欢乐颂进阶版').length).toBeGreaterThanOrEqual(1)
    // 任务 + 完成证据
    expect(screen.getByText('每天热身五分钟')).toBeInTheDocument()
    expect(screen.getByText(/完成证据：布置后关联练习 1 次/)).toBeInTheDocument()
    // 视频:AI 点评与老师评语并排
    expect(screen.getByText('ken 的欢乐颂')).toBeInTheDocument()
    expect(screen.getByText('AI：音准不错')).toBeInTheDocument()
    expect(screen.getByText('老师：继续保持')).toBeInTheDocument()
    // 评级(含备注)
    expect(screen.getByText('黄金 B')).toBeInTheDocument()
    expect(screen.getByText('单音音高')).toBeInTheDocument()
    expect(screen.getByText('「节奏稳多了」')).toBeInTheDocument()
    // 世界与彩蛋(世界卡展示主题名,不再展示裸实例 id)
    expect(screen.getByText('星光森林')).toBeInTheDocument()
    expect(screen.getByText(`已开启 · 星星积分`)).toBeInTheDocument()
  })
})
