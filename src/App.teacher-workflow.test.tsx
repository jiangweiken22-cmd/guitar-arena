import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch, setMockAuthUser } from './test/mockAuth'
import { seedCurrentScoreForTest } from './test/seedScore'

/* P9 老师后台的工作流级用例(旧本机版 UI 已下线,本文件对齐服务端契约版):
   默认待办与区域切换 / 学员搜索 / 管理员控件缺席 / 跨账号任务闭环。
   服务端由 test/mockPracticeServer.ts 内存模拟;laoshi = 纯 teacher 角色。 */
describe('老师后台', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  it('默认落在待办;功能区切换后不留陈旧控件', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('laoshi')
    const user = userEvent.setup()
    render(<App />)

    // 默认 = 待办(统计 + 统一列表);待办异步到达,等列表标题出现
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    await screen.findByRole('heading', { name: /待办列表/ })
    expect(screen.getByRole('status', { name: '待办空状态' })).toHaveTextContent('待办都处理完啦')
    expect(screen.getByRole('status', { name: '待办空状态' }).querySelector('img')).toHaveAttribute(
      'src',
      './assets/generated/teacher-empty-tasks-20260920-v1.png',
    )
    const stats = screen.getByRole('list', { name: '待办统计' })
    for (const name of ['待点评视频', '到期任务', '未练习学员', '待确认技能', '待发礼品']) {
      expect(within(stats).getByText(name)).toBeInTheDocument()
    }
    expect(screen.queryByRole('region', { name: '技能评级' })).not.toBeInTheDocument()
    expect(screen.queryByText('布置练习任务')).not.toBeInTheDocument()

    // 切到任务区:待办随之隐藏
    await user.click(screen.getByRole('button', { name: '任务' }))
    expect(await screen.findByText('布置练习任务')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /待办列表/ })).not.toBeInTheDocument()

    // 切到评级区:任务区控件不留存
    await user.click(screen.getByRole('button', { name: '评级' }))
    expect(await screen.findByRole('region', { name: '技能评级' })).toBeInTheDocument()
    expect(screen.queryByText('布置练习任务')).not.toBeInTheDocument()

    // 切回待办:评级面板隐藏
    await user.click(screen.getByRole('button', { name: '待办' }))
    expect(await screen.findByRole('heading', { name: /待办列表/ })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '技能评级' })).not.toBeInTheDocument()
  })

  it('学员区按昵称/账号/曲目搜索过滤,并解释空结果', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('laoshi')
    server.seedTeacherStudent('ken', { displayName: '小肯' })
    server.seedTeacherStudent('test', { displayName: '测试学员' })
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    await user.click(screen.getByRole('button', { name: '学员' }))

    const list = await screen.findByRole('table', { name: '学员列表' })
    expect(within(list).getByText('小肯')).toBeInTheDocument()
    expect(within(list).getByText('测试学员')).toBeInTheDocument()

    const search = screen.getByRole('searchbox', { name: '搜索学员' })
    await user.type(search, '测试学员')
    expect(within(list).getByText('测试学员')).toBeInTheDocument()
    expect(within(list).queryByText('小肯')).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, '不存在的人')
    expect(within(list).queryByText('测试学员')).not.toBeInTheDocument()
    expect(screen.getByText('没有符合条件的学员。')).toBeInTheDocument()
  })

  it('老师后台不出现管理员专属的账号控件', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('laoshi')
    render(<App />)
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })

    expect(screen.queryByRole('button', { name: '全部账号管理' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /删除账号/ })).not.toBeInTheDocument()
    expect(screen.queryByText('Token 用量')).not.toBeInTheDocument()
  })

  it('老师布置任务 → 学员首页今日任务 → 老师评价标记完成 → 老师看到已完成与完成证据', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('laoshi')
    server.seedTeacherStudent('ken')
    const user = userEvent.setup()

    // 老师布置任务(走 POST /teacher/assignments)
    render(<App />)
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    await user.click(screen.getByRole('button', { name: '任务' }))
    await screen.findByText('布置练习任务')
    await user.click(screen.getByRole('checkbox', { name: /ken/ }))
    await user.type(screen.getByRole('textbox', { name: '练习任务内容' }), '欢乐颂前八小节，60 BPM 连续弹三遍')
    await user.click(screen.getByRole('button', { name: '布置任务' }))
    expect(await screen.findByText('练习任务已发给 ken。')).toBeInTheDocument()

    // 学员:首页「今日任务」直接出现,点进「老师评价」标记完成
    cleanup()
    beginSession('ken')
    await seedCurrentScoreForTest()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    const todaySection = await screen.findByLabelText('今日任务')
    expect(todaySection).toHaveTextContent('欢乐颂前八小节，60 BPM 连续弹三遍')
    await user.click(screen.getAllByRole('button', { name: '目标' })[0])

    expect(await screen.findByRole('heading', { name: '老师对你说' })).toBeInTheDocument()
    expect(screen.getByText('欢乐颂前八小节，60 BPM 连续弹三遍')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '标记完成' }))
    expect(await screen.findByText('已完成这项练习任务。')).toBeInTheDocument()

    // 老师:任务管理里看到「已完成」与完成证据次数(完成仅表示学员标记)
    cleanup()
    beginSession('laoshi')
    render(<App />)
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    await user.click(screen.getByRole('button', { name: '任务' }))
    await user.selectOptions(screen.getByRole('combobox', { name: '查看哪位学员的任务' }), 'mock-ken')
    expect(await screen.findByText('已完成')).toBeInTheDocument()
    expect(screen.getByText(/完成证据：布置后关联练习 0 次/)).toBeInTheDocument()
  })

  /* P1 修复:双角色(learner+teacher)账号不再被挡在老师后台外——
     默认落学员端,设置页出现「老师后台」入口,可进入并一键返回;纯学员始终看不到入口 */
  it('双角色账号:默认学员端,设置页有老师入口,可进老师后台并返回学员端', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    setMockAuthUser({ username: 'ken', displayName: 'Ken（演示）', roles: ['learner', 'teacher'], learnerProfile: { dailyGoalMinutes: 30, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-08-30T00:00:00.000Z' } })
    beginSession('ken')
    await seedCurrentScoreForTest()
    const user = userEvent.setup()
    window.location.hash = '#settings'
    render(<App />)

    /* 默认在学员端(设置页),不在老师后台;切换至「账户与偏好设置」后老师入口可见 */
    await screen.findByRole('heading', { name: '我的个人主页与设置' })
    expect(screen.queryByRole('heading', { name: '老师，今天辛苦啦！' })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    await user.click(screen.getByRole('button', { name: /老师后台/ }))

    /* 进入老师后台(默认待办),地址同步 #teacher,且有「返回学员端」 */
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    expect(window.location.hash).toBe('#teacher')
    await user.click(screen.getByRole('button', { name: /返回学员端/ }))
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(window.location.hash).toBe('#home')
  })

  it('纯学员账号:设置页没有老师入口;落在 #teacher 时回退首页', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('ken') // 默认 mock 种子:learner+admin,不含 teacher
    await seedCurrentScoreForTest()
    const user = userEvent.setup()
    window.location.hash = '#settings'
    render(<App />)

    await screen.findByRole('heading', { name: '我的个人主页与设置' })
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    expect(screen.queryByRole('button', { name: /老师后台/ })).not.toBeInTheDocument()

    /* 手动落在 #teacher:会话恢复时按角色回退到首页,不出现空页 */
    cleanup()
    window.location.hash = '#teacher'
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(screen.queryByRole('heading', { name: '老师，今天辛苦啦！' })).not.toBeInTheDocument()
  })

  it('纯老师账号:默认落老师后台;可经顶栏「设置」进设置页(账号管理对老师可用),刷新 #settings 不被弹回', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('laoshi') // 纯 teacher 角色
    const user = userEvent.setup()
    window.location.hash = ''
    render(<App />)

    /* 默认落老师后台;顶栏提供设置入口 */
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    await user.click(screen.getByRole('button', { name: '设置' }))

    /* 进入学员壳层的设置页(账号信息/退出登录对纯老师可用) */
    await screen.findByRole('heading', { name: '我的账户与设置' })
    expect(window.location.hash).toBe('#settings')

    /* 刷新/直达 #settings 不再被强制弹回老师后台(会话恢复尊重显式 hash) */
    cleanup()
    window.location.hash = '#settings'
    render(<App />)
    await screen.findByRole('heading', { name: '我的账户与设置' })
    expect(screen.queryByRole('heading', { name: '老师，今天辛苦啦！' })).not.toBeInTheDocument()
  })
})
