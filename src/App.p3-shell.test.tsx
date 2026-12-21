import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { applyThemeForAccount, THEME_PRESETS, themeStorageKey } from './lib/theme'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, setMockAuthUser } from './test/mockAuth'
import { seedExampleScoreForTest } from './test/seedScore'

/* P3+P6/P7 壳集成:首页主结构(状态栏/今日练习主卡/冒险章节/伙伴对话/每日冒险知识卡)、
   奖励→宝箱 v2 卡与卡牌收藏、我的→主题颜色与角色管理（海报双卡工作区已全面下线）。
   服务端未覆盖的新端点(comics/chests-v2/collection/characters)在 mock 下 404,
   组件一律诚实降级(「没连上/稍后重试」),不伪造内容。 */
describe('P3 壳集成:首页改造与新组件挂载', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('ken')
    mockApiFetch(createMockPracticeServer().handler)
    await seedExampleScoreForTest()
    applyThemeForAccount(null)
    window.localStorage.removeItem(themeStorageKey('ken'))
  })

  afterEach(() => {
    applyThemeForAccount(null)
    cleanup()
  })

  it('首页 v6 多邻国学习路径结构:阶段横幅(当前曲目+调音/练习室) → 吉他学习路线(四站关卡+唯一练习主按钮) → 挑战浮层入口', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    // 1. 顶部壳层头像入口(进设置页)与六项主导航
    const mainNav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(mainNav).getByRole('button', { name: '设置' })).toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: /今日漫画|每日漫画/ })).toBeNull()

    // 2. Hero 今日练习主卡:阶段横幅显示当前曲目 + 调音·节拍与练习快捷按钮
    const practiceCard = screen.getByRole('region', { name: '今日练习' })
    expect(await within(practiceCard).findByText('Beethoven · 欢乐颂')).toBeInTheDocument()
    expect(within(practiceCard).getByRole('button', { name: '调音·节拍' })).toBeInTheDocument()
    expect(within(practiceCard).getByRole('button', { name: '练习' })).toBeInTheDocument()

    // 3. 吉他学习路线:四站节点,点开主线关卡弹出唯一主操作「开始今日练习」与「切换曲谱」药丸
    const pathRegion = within(practiceCard).getByRole('region', { name: '吉他学习路线' })
    for (const nodeName of ['拨弦热身', '和弦魔法', '今日弹奏', '每日宝箱']) {
      expect(within(pathRegion).getByRole('button', { name: nodeName })).toBeInTheDocument()
    }
    await user.click(within(pathRegion).getByRole('button', { name: '今日弹奏' }))
    const popover = within(pathRegion).getByRole('region', { name: '关卡开始卡片' })
    expect(within(popover).getByRole('button', { name: '开始今日练习' })).toBeInTheDocument()
    expect(within(popover).getByRole('button', { name: '切换曲谱' })).toBeInTheDocument()

    // 4. 首页不再堆叠旧版冗余卡片(最近奖励/今天的练习/每日冒险知识卡)
    expect(screen.queryByRole('region', { name: '每日冒险知识卡' })).toBeNull()
    expect(screen.queryByRole('region', { name: '最近奖励' })).toBeNull()
    expect(screen.queryByRole('region', { name: '今天的练习' })).toBeNull()
  })

  it('默认六角色账号的首页主角展示不泄漏 Ken 的旧故事角色', async () => {
    beginSession('test')
    setMockAuthUser({
      username: 'test',
      displayName: '测试学员',
      roles: ['learner'],
      learnerProfile: { dailyGoalMinutes: 20, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00.000Z' },
    })
    await seedExampleScoreForTest()
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    expect(container.querySelector('.duo-nav-avatar-meta b')?.textContent).toBe('胖哒')
    expect(screen.queryByText(/星尾小狐狸|彩虹小猫|一一女王/)).toBeNull()
    expect([...container.querySelectorAll('img')].some((img) => /yiyi|private-assets/.test(img.getAttribute('src') ?? ''))).toBe(false)
  })

  it('顶栏主角头像进设置页后可打开角色管理(归属「设置」导航)', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await user.click(await screen.findByRole('button', { name: '管理我的角色' }))
    // 角色管理页挂载;mock 下 GET /characters 404,面板诚实报错而不是伪造角色
    expect(await screen.findByRole('region', { name: '我的探险伙伴' })).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    // v6 壳层中角色管理归属顶栏/侧栏「设置」头像入口
    expect(screen.getAllByRole('button', { name: '设置' }).some((btn) => btn.getAttribute('aria-current') === 'page')).toBe(true)
  })

  it('练习页已撤下每日漫画入口', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    expect(screen.queryByRole('button', { name: /每日漫画|今日漫画/ })).not.toBeInTheDocument()
  })

  it('练习页已撤下海报入口，手动访问 #poster / #posterLegacy 温和重定向回首页', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    expect(screen.queryByRole('button', { name: /海报分享|演出海报|海报工作区/ })).not.toBeInTheDocument()
    const moreFeatures = screen.getByRole('region', { name: '更多练习功能' })
    expect(within(moreFeatures).getByRole('button', { name: /上传弹奏视频/ })).toBeInTheDocument()
    expect(within(moreFeatures).getByRole('button', { name: /我的曲子/ })).toBeInTheDocument()
    expect(within(moreFeatures).getAllByRole('button')).toHaveLength(2)

    window.history.pushState(null, '', '#poster')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '海报双卡工作区' })).not.toBeInTheDocument()
    expect(window.location.hash).toBe('#home')

    window.history.pushState(null, '', '#posterLegacy')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#home')
  })

  it('挑战栏承载每日宝箱 v2 入口卡，伙伴与设置页直达我的卡牌馆与卡牌收藏册', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    // 1. 挑战面板挂载宝箱 v2 卡(mock 404 → 诚实「没连上」态)，特别挑战引导去排行与奖杯，不再出现海报工作区按钮
    await user.click(await screen.findByRole('button', { name: /今日挑战/ }))
    const drawer = await screen.findByRole('dialog', { name: '今日挑战与特别挑战' })
    expect(await within(drawer).findByRole('button', { name: /每日宝箱：/ })).toBeInTheDocument()
    expect(within(drawer).queryByRole('region', { name: '每日宝箱' })).toBeNull()
    expect(within(drawer).getByText('每周练琴登台挑战')).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /查看排行与奖杯/ })).toBeInTheDocument()
    expect(within(drawer).queryByRole('button', { name: /演出海报|海报工作区/ })).toBeNull()
    await user.click(within(drawer).getByRole('button', { name: '关闭挑战面板' }))

    // 2. 伙伴 Tab 顶部与设置页「账户与偏好设置 → 我的收藏」均直达统一《我的卡牌馆》
    await user.click(screen.getAllByRole('button', { name: '伙伴' })[0])
    expect(await screen.findByRole('button', { name: /进入(?:我的)?卡牌馆/ })).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    expect(screen.queryByRole('tab', { name: /全部总览/ })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    expect(screen.queryByRole('button', { name: /打开海报工作区/ })).not.toBeInTheDocument()
    const myCollection = await screen.findByRole('region', { name: '我的收藏' })
    await user.click(within(myCollection).getByRole('button', { name: /打开收藏/ }))
    expect(await screen.findByRole('main', { name: '我的卡牌馆' })).toBeInTheDocument()
  })

  it('设置 Tab 新增「主题颜色」与「我的角色」;预设即点即用并按账号持久化', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    expect(screen.queryByRole('tab', { name: /全部总览/ })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /个人成长与阵营加点/ })).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getByRole('tab', { name: /账户与偏好设置/ }))
    expect(screen.queryByRole('button', { name: /打开海报工作区/ })).not.toBeInTheDocument()
    const themeGroup = await screen.findByRole('radiogroup', { name: '预设主题' })
    const presets = within(themeGroup).getAllByRole('radio')
    expect(presets).toHaveLength(8)

    // ken 是定制账号：本地无偏好时走账号默认「天蓝」，不选中任何预设；
    // 换成皇室蓝金 → 保存到 ken 的分键 + inline 应用到根节点
    expect(within(themeGroup).queryAllByRole('radio').filter((el) => el.getAttribute('aria-checked') === 'true')).toHaveLength(0)
    expect(screen.getByText(/当前「天蓝（Ken 默认）」/)).toBeInTheDocument()
    await user.click(within(themeGroup).getByRole('radio', { name: '皇室蓝金' }))
    expect(within(themeGroup).getByRole('radio', { name: '皇室蓝金' })).toHaveAttribute('aria-checked', 'true')
    expect(window.localStorage.getItem(themeStorageKey('ken'))).toContain('royale')
    const royale = THEME_PRESETS.find((preset) => preset.id === 'royale')!
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe(royale.tokens.primary)

    // 切回成长 Tab 后打开我的角色入口
    await user.click(screen.getByRole('tab', { name: /个人成长与阵营加点/ }))
    await user.click(screen.getByRole('button', { name: '管理我的角色' }))
    expect(await screen.findByRole('region', { name: '我的探险伙伴' })).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })
})
