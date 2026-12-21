import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'

/* P2 独立管理后台入口(规格 §3.1/§3.2):真实 URL 路由、在线会话验证、
   权限门(未登录→管理登录;非 admin→无权限页)、壳布局(9 栏目、无学员底部导航)、
   登出共享会话提示。页面数据层由 mockPracticeServer 承担(与 p10 测试同口径)。 */
describe('P2 独立管理后台 /admin', () => {
  const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')

  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => {
    cleanup()
    if (matchMediaDescriptor) Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
    else Reflect.deleteProperty(window, 'matchMedia')
  })

  const NAV_LABELS = ['概览', '账号', '内容', '视频与点评', '素材任务', '奖励', '配置', '系统', '审计']

  function setup() {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    return server
  }

  function mockViewport(width: number) {
    const media = Object.assign(new EventTarget(), { media: '(max-width: 1023px)', matches: width <= 1023 })
    const unmatched = Object.assign(new EventTarget(), { matches: false })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true, writable: true,
      value: (query: string) => query === media.media ? media : unmatched,
    })
    return (nextWidth: number) => act(() => {
      media.matches = nextWidth <= 1023
      media.dispatchEvent(new Event('change'))
    })
  }

  it('/admin 与未知路径一律 replace 到 /admin/overview(不产生多余历史)', async () => {
    setup()
    beginSession('admin')
    window.history.pushState(null, '', '/admin')
    render(<AdminApp />)
    await screen.findAllByRole('button', { name: '概览' })
    expect(window.location.pathname).toBe('/admin/overview')

    cleanup()
    window.history.pushState(null, '', '/admin/no-such-section')
    render(<AdminApp />)
    await screen.findAllByRole('button', { name: '概览' })
    expect(window.location.pathname).toBe('/admin/overview')
  })

  it('旧漫画后台书签 replace 到每日知识卡栏目,且不再显示退役入口', async () => {
    setup()
    beginSession('admin')
    window.history.pushState(null, '', '/admin/comics')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '每日知识卡任务' })
    expect(window.location.pathname).toBe('/admin/daily-knowledge-cards')
    const sidebar = screen.getByRole('complementary', { name: '后台栏目' })
    expect(within(sidebar).queryByRole('button', { name: '漫画任务' })).not.toBeInTheDocument()
    expect(within(sidebar).queryByRole('button', { name: '漫画知识库' })).not.toBeInTheDocument()

    cleanup()
    window.history.pushState(null, '', '/admin/comic-topics')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '每日知识主题' })
    expect(window.location.pathname).toBe('/admin/daily-knowledge-topics')
  })

  it('未登录访问 /admin/users → 管理登录页;登录成功后回到原目标页', async () => {
    setup()
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/users')
    render(<AdminApp />)

    /* 未登录:管理登录(独立入口,非学员登录页) */
    expect(await screen.findByText('练吉他 · 管理登录')).toBeInTheDocument()
    expect(screen.getByText(/管理员请在此登录；其他账号请返回首页/)).toBeInTheDocument()

    await user.type(screen.getByLabelText('管理用户名'), 'admin')
    await user.type(screen.getByLabelText('管理密码'), 'admin')
    await user.click(screen.getByRole('button', { name: '登录后台' }))

    /* 回到原目标 /admin/users,而不是被赶去 overview */
    const table = await screen.findByRole('table', { name: '账号列表' })
    await within(table).findByText('admin')
    expect(window.location.pathname).toBe('/admin/users')
    expect(document.querySelector('.admin-shell-current-section')).toHaveTextContent('账号')
    expect(screen.getByRole('region', { name: '账号列表' })).toHaveAttribute('tabindex', '0')
  })

  it('显式 /admin/login 会显示管理员登录表单，并在成功后进入概览', async () => {
    setup()
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/login')
    render(<AdminApp />)
    expect(await screen.findByText('练吉他 · 管理登录')).toBeInTheDocument()
    /* 入口本身可收藏；展示登录表单时不能被后台栏目规范化掉。 */
    expect(window.location.pathname).toBe('/admin/login')
    await user.type(screen.getByLabelText('管理用户名'), 'admin')
    await user.type(screen.getByLabelText('管理密码'), 'admin')
    await user.click(screen.getByRole('button', { name: '登录后台' }))
    expect(await screen.findByRole('heading', { name: '系统概览与待处理事项' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/overview')
  })

  it('登录密码错误时给出模糊错误提示,不区分账号是否存在', async () => {
    setup()
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    await screen.findByText('练吉他 · 管理登录')

    await user.type(screen.getByLabelText('管理用户名'), 'admin')
    await user.type(screen.getByLabelText('管理密码'), 'wrong-pass')
    await user.click(screen.getByRole('button', { name: '登录后台' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('用户名或密码不对')
  })

  it('learner-only 账号(test)访问后台 → 无权限页,不渲染后台侧栏', async () => {
    setup()
    beginSession('test')
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)

    expect(await screen.findByText('没有管理权限')).toBeInTheDocument()
    expect(screen.getByText(/当前账号不是管理员/)).toBeInTheDocument()
    expect(document.querySelector('.admin-forbidden-art')).toHaveAttribute('src', '/assets/generated/admin-permission-denied-20260920-v1.png')
    expect(screen.queryByRole('complementary', { name: '后台栏目' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '概览' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '使用管理员账号登录' })).toHaveAttribute('href', '/admin/login')
  })

  it('admin 进入后台:侧栏 9 栏目齐全,无学员底部导航;导航点击写入真实 URL', async () => {
    setup()
    beginSession('admin')
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)

    const sidebar = await screen.findByRole('complementary', { name: '后台栏目' })
    for (const label of NAV_LABELS) {
      expect(within(sidebar).getByRole('button', { name: label })).toBeInTheDocument()
    }
    /* 学员端底部标签栏不应出现在后台 */
    expect(document.querySelector('.tab-bar')).toBeNull()

    /* 当前栏目 aria-current;点击导航写 pushState */
    expect(within(sidebar).getByRole('button', { name: '概览' })).toHaveAttribute('aria-current', 'page')
    await user.click(within(sidebar).getByRole('button', { name: '奖励' }))
    expect(window.location.pathname).toBe('/admin/rewards')
    expect(await screen.findByRole('heading', { name: '奖励和积分' })).toBeInTheDocument()
    expect(screen.getByText('好的努力')).toBeInTheDocument()
    expect(screen.getByText('值得被奖励')).toBeInTheDocument()

    /* /admin/users/:id 归入账号栏目 */
    window.history.pushState(null, '', '/admin/users/mock-test')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect((await screen.findAllByRole('button', { name: '账号' })).some((el) => el.getAttribute('aria-current') === 'page')).toBe(true)
  })

  it('手机底部导航固定为 概览/账号/内容/任务/更多 五项;任务进入素材任务栏目', async () => {
    setup()
    beginSession('admin')
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)

    const tabbar = await screen.findByRole('navigation', { name: '后台底部导航' })
    const tabs = within(tabbar).getAllByRole('button')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['概览', '账号', '内容', '任务', '更多'])
    expect(within(tabbar).getByRole('button', { name: '概览' })).toHaveAttribute('aria-current', 'page')

    await user.click(within(tabbar).getByRole('button', { name: '任务' }))
    expect(window.location.pathname).toBe('/admin/assets')
    expect(within(tabbar).getByRole('button', { name: '任务' })).toHaveAttribute('aria-current', 'page')
  })

  it.each([375, 1023])('%ipx 抽屉关闭时 inert，打开保留焦点锁定，关闭后焦点回到「更多」', async (width) => {
    mockViewport(width)
    setup()
    beginSession('admin')
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)

    const tabbar = await screen.findByRole('navigation', { name: '后台底部导航' })
    const more = within(tabbar).getByRole('button', { name: '更多' })
    const sidebar = await screen.findByRole('complementary', { name: '后台栏目' })
    expect(sidebar.className).not.toContain('open')
    expect(sidebar).toHaveAttribute('inert')

    await user.click(more)
    expect(sidebar.className).toContain('open')
    expect(sidebar).not.toHaveAttribute('inert')
    expect(more).toHaveAttribute('aria-expanded', 'true')
    for (const label of NAV_LABELS) {
      expect(within(sidebar).getByRole('button', { name: label })).toBeInTheDocument()
    }
    const close = within(sidebar).getByRole('button', { name: '关闭栏目菜单' })
    expect(close).toHaveFocus()
    await user.tab({ shift: true })
    expect(within(sidebar).getByRole('button', { name: '退出登录' })).toHaveFocus()
    await user.tab()
    expect(close).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(sidebar.className).not.toContain('open')
    expect(sidebar).toHaveAttribute('inert')
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(more).toHaveFocus()

    await user.click(more)
    await user.click(screen.getByRole('button', { name: '点击空白处关闭栏目菜单' }))
    expect(sidebar).toHaveAttribute('inert')
    expect(more).toHaveFocus()

    await user.click(more)
    await user.click(close)
    expect(sidebar).toHaveAttribute('inert')
    expect(more).toHaveFocus()
  })

  it.each([1024, 1440])('%ipx 桌面侧栏不 inert，键盘可直接进入栏目', async (width) => {
    mockViewport(width)
    setup()
    beginSession('admin')
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    const sidebar = await screen.findByRole('complementary', { name: '后台栏目' })
    expect(sidebar).not.toHaveAttribute('inert')
    within(sidebar).getByRole('button', { name: '账号' }).focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('heading', { name: '账号管理' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/users')
    expect(document.body.style.overflow).not.toBe('hidden')
  })

  it('抽屉打开时跨到 1024px 释放滚动与焦点锁，再回手机保持关闭且 inert', async () => {
    const resize = mockViewport(375)
    setup()
    beginSession('admin')
    const user = userEvent.setup()
    const previousOverflow = document.body.style.overflow
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    const sidebar = await screen.findByRole('complementary', { name: '后台栏目' })
    const more = within(screen.getByRole('navigation', { name: '后台底部导航' })).getByRole('button', { name: '更多' })
    await user.click(more)
    expect(document.body.style.overflow).toBe('hidden')

    resize(1024)
    expect(sidebar).not.toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe(previousOverflow)
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: '点击空白处关闭栏目菜单' })).not.toBeInTheDocument()
    const search = screen.getByRole('searchbox', { name: '搜索后台栏目' })
    search.focus()
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    act(() => { document.dispatchEvent(tab) })
    expect(tab.defaultPrevented).toBe(false)
    expect(search).toHaveFocus()

    resize(375)
    expect(sidebar).toHaveAttribute('inert')
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(search).toHaveFocus()
  })

  it.each(['手机底部导航', '手机抽屉菜单', '概览卡片', '桌面侧栏'])('%s 切换栏目后归零真实内容容器并聚焦新栏目', async (source) => {
    mockViewport(source === '桌面侧栏' ? 1440 : 375)
    setup()
    beginSession('admin')
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '系统概览与待处理事项' })
    const main = screen.getByRole('main')
    const tabbar = screen.getByRole('navigation', { name: '后台底部导航' })
    let target: HTMLElement
    if (source === '手机底部导航') {
      target = within(tabbar).getByRole('button', { name: '账号' })
    } else if (source === '概览卡片') {
      target = await within(main).findByRole('button', { name: /今日活跃学员/ })
    } else {
      if (source === '手机抽屉菜单') await user.click(within(tabbar).getByRole('button', { name: '更多' }))
      target = within(screen.getByRole('complementary', { name: '后台栏目' })).getByRole('button', { name: '账号' })
    }
    main.scrollTop = 780
    main.scrollLeft = 16
    await user.click(target)
    expect(await screen.findByRole('heading', { name: '账号管理' })).toBeInTheDocument()
    expect(main.scrollTop).toBe(0)
    expect(main.scrollLeft).toBe(0)
    expect(main).toHaveAttribute('tabindex', '-1')
    expect(main).toHaveFocus()
    if (source === '手机抽屉菜单') expect(screen.getByRole('complementary', { name: '后台栏目' })).toHaveAttribute('inert')
  })

  it('popstate 在栏目及账号子路径变化后归零内容容器并转移焦点', async () => {
    mockViewport(375)
    setup()
    beginSession('admin')
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '系统概览与待处理事项' })
    const main = screen.getByRole('main')
    main.scrollTop = 680
    act(() => {
      window.history.pushState(null, '', '/admin/users')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { name: '账号管理' })).toBeInTheDocument()
    expect(main.scrollTop).toBe(0)
    expect(main).toHaveFocus()

    await user.click(screen.getByRole('searchbox', { name: '搜索账号' }))
    main.scrollTop = 440
    act(() => {
      window.history.pushState(null, '', '/admin/users/mock-test')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(main.scrollTop).toBe(0)
    expect(main).toHaveFocus()

    main.scrollTop = 360
    act(() => {
      window.history.pushState(null, '', '/admin/overview')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { name: '系统概览与待处理事项' })).toBeInTheDocument()
    expect(main.scrollTop).toBe(0)
    expect(main).toHaveFocus()
  })

  it('重复点击当前栏目菜单仍归零内容容器', async () => {
    mockViewport(375)
    setup()
    beginSession('admin')
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/users')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '账号管理' })
    const main = screen.getByRole('main')
    main.scrollTop = 530
    await user.click(within(screen.getByRole('navigation', { name: '后台底部导航' })).getByRole('button', { name: '账号' }))
    expect(main.scrollTop).toBe(0)
    expect(main).toHaveFocus()
  })

  it('栏目内筛选、刷新和新建表单不归零或劫持输入焦点', async () => {
    setup()
    beginSession('admin')
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/users')
    render(<AdminApp />)
    const table = await screen.findByRole('table', { name: '账号列表' })
    await within(table).findByText('admin')
    const main = screen.getByRole('main')
    const search = screen.getByRole('searchbox', { name: '搜索账号' })
    main.scrollTop = 310
    await user.type(search, 'test')
    expect(search).toHaveValue('test')
    expect(search).toHaveFocus()
    expect(main.scrollTop).toBe(310)

    const refresh = screen.getByRole('button', { name: '刷新账号数据' })
    await user.click(refresh)
    await within(table).findByText('test')
    expect(refresh).toHaveFocus()
    expect(main.scrollTop).toBe(310)
    await user.click(screen.getByRole('button', { name: '新建账号' }))
    const dialog = screen.getByRole('dialog', { name: '新建账号' })
    const username = within(dialog).getByRole('textbox', { name: '新账号用户名' })
    await user.type(username, 'new-account')
    expect(username).toHaveFocus()
    expect(username).toHaveValue('new-account')
    expect(main.scrollTop).toBe(310)
  })

  it('顶栏搜索真实过滤侧栏栏目,清空后恢复全部', async () => {
    setup()
    beginSession('admin')
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    const sidebar = await screen.findByRole('complementary', { name: '后台栏目' })

    await user.type(screen.getByLabelText('搜索后台栏目'), '奖励')
    expect(within(sidebar).getByRole('button', { name: '奖励' })).toBeInTheDocument()
    expect(within(sidebar).queryByRole('button', { name: '审计' })).not.toBeInTheDocument()

    await user.clear(screen.getByLabelText('搜索后台栏目'))
    for (const label of NAV_LABELS) {
      expect(within(sidebar).getByRole('button', { name: label })).toBeInTheDocument()
    }
  })

  it('退出登录:二次确认并说明共享会话影响(其他页面也需重新登录)', async () => {
    const server = setup()
    beginSession('admin')
    const user = userEvent.setup()
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    const sidebar = await screen.findByRole('complementary', { name: '后台栏目' })

    await user.click(within(sidebar).getByRole('button', { name: '退出登录' }))
    const ask = await screen.findByRole('alertdialog', { name: '退出管理后台登录' })
    expect(within(ask).getByText(/本浏览器其他相关页面/)).toBeInTheDocument()
    await user.click(within(ask).getByRole('button', { name: '确认退出' }))

    expect(await screen.findByText('练吉他 · 管理登录')).toBeInTheDocument()
    expect(server.calls.some((call) => call.path.endsWith('/auth/logout') && call.method === 'POST')).toBe(true)
  })

  it('375px 从抽屉确认退出后释放滚动和 Tab 锁定，重登不残留抽屉状态', async () => {
    mockViewport(375)
    setup()
    beginSession('admin')
    const user = userEvent.setup()
    const previousOverflow = document.body.style.overflow
    window.history.pushState(null, '', '/admin/overview')
    render(<AdminApp />)
    const tabbar = await screen.findByRole('navigation', { name: '后台底部导航' })
    await user.click(within(tabbar).getByRole('button', { name: '更多' }))
    expect(document.body.style.overflow).toBe('hidden')
    const sidebar = screen.getByRole('complementary', { name: '后台栏目' })
    await user.click(within(sidebar).getByRole('button', { name: '退出登录' }))
    const ask = screen.getByRole('alertdialog', { name: '退出管理后台登录' })
    await user.click(within(ask).getByRole('button', { name: '确认退出' }))

    const username = await screen.findByRole('textbox', { name: '管理用户名' })
    const password = screen.getByLabelText('管理密码')
    expect.soft(document.body.style.overflow).toBe(previousOverflow)
    expect(screen.queryByRole('complementary', { name: '后台栏目' })).not.toBeInTheDocument()
    username.focus()
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    act(() => { username.dispatchEvent(tab) })
    expect.soft(tab.defaultPrevented).toBe(false)
    await user.tab()
    expect.soft(password).toHaveFocus()
    await user.type(username, 'admin')
    await user.type(password, 'admin')
    await user.click(screen.getByRole('button', { name: '登录后台' }))

    const nextSidebar = await screen.findByRole('complementary', { name: '后台栏目' })
    const more = within(screen.getByRole('navigation', { name: '后台底部导航' })).getByRole('button', { name: '更多' })
    expect(nextSidebar).toHaveAttribute('inert')
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: '点击空白处关闭栏目菜单' })).not.toBeInTheDocument()
    expect(document.body.style.overflow).toBe(previousOverflow)
  })

  it.each(['/admin/overview', '/admin/users/mock-test'])('%s 的品牌图片解析到站点根路径', async (pathname) => {
    setup()
    beginSession('admin')
    window.history.pushState(null, '', pathname)
    render(<AdminApp />)
    const sidebar = await screen.findByRole('complementary', { name: '后台栏目' })
    const logo = sidebar.querySelector<HTMLImageElement>('.admin-shell-brand-icon img')
    expect(logo).not.toBeNull()
    expect(logo?.src).toBe(`${window.location.origin}/brand-mark.png`)
  })
})
