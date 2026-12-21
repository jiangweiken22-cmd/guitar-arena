import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { beginSession, findAccount, updateAccount } from '../domain/accounts'
import { createProgress } from '../domain/progress'
import { clearLocalData } from '../lib/db'
import { getSessionUser, setSessionUser } from '../lib/api/auth'
import { mockApiFetch } from '../test/mockAuth'
import { SettingsPage } from './SettingsPage'
import i18n from '../i18n'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
})

const familyPayload = {
  gifts: [{
    id: 'family-song',
    name: '家庭点歌券',
    description: '选择下一首全家一起听的曲子',
    points: 80,
    custom: false,
  }],
  redemptions: [],
  points: 300,
}

function renderSettings(onView = vi.fn(), onProgressChange = vi.fn()) {
  return render(
    <SettingsPage
      account={findAccount('test')!}
      roles={['learner']}
      progress={createProgress()}
      syncState="synced"
      onView={onView}
      onProgressChange={onProgressChange}
      onLogout={() => undefined}
    />,
  )
}

async function openAccountTab(user = userEvent.setup()) {
  await user.click(screen.getByRole('tab', { name: /账户与偏好设置|Account & Preferences/ }))
  return user
}

describe('SettingsPage 我的与收藏层级', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('test')
  })

  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('默认进入个人成长与阵营加点视图，不再提供全部总览与海报工作区入口', async () => {
    const user = userEvent.setup()
    renderSettings()

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(2)
    expect(screen.queryByRole('tab', { name: /全部总览/ })).not.toBeInTheDocument()
    expect(screen.queryByText('全部总览')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /个人成长与阵营加点/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: /账户与偏好设置/ })).toHaveAttribute('aria-selected', 'false')

    // 顶部快捷栏及成长区不出现海报入口
    expect(screen.queryByRole('button', { name: /我的演出海报|打开海报工作区/ })).not.toBeInTheDocument()
    expect(screen.queryByText('我的海报')).not.toBeInTheDocument()
    // 默认仅展示成长区（阵营加点与 9 颗彩蛋），未堆叠账户设置
    expect(screen.getByRole('heading', { name: /彩蛋收藏盒/ })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '账户信息' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '我的收藏' })).not.toBeInTheDocument()

    // 切换到账户与偏好设置后可见账户区块，但同样无海报工作区
    await openAccountTab(user)
    expect(screen.getByRole('tab', { name: /账户与偏好设置/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('region', { name: '账户信息' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '我的收藏' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /彩蛋收藏盒/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /打开海报工作区|我的演出海报/ })).not.toBeInTheDocument()
    expect(screen.queryByText('我的海报')).not.toBeInTheDocument()
  })

  it('offers the unified collection entry in English', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    const onView = vi.fn()
    const user = userEvent.setup()
    renderSettings(onView)
    expect(screen.queryByRole('tab', { name: /All Sections/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Show Posters|Poster/i })).not.toBeInTheDocument()
    await openAccountTab(user)
    const collection = screen.getByRole('region', { name: 'My collection' })
    await user.click(within(collection).getByRole('button', { name: 'Open collection' }))
    expect(onView).toHaveBeenCalledWith('spiritCards')
    expect(collection).toHaveTextContent('Review your Spirit Cards and adventure collection album here.')
    expect(collection).not.toHaveTextContent(/knowledge card/i)
  })

  it('initializes both goals from the cloud profile after a device refresh', async () => {
    updateAccount('test', (account) => ({ ...account, profile: { childName: 'test', favorites: '', storyPackId: 'default-six', storyline: '', goal: { weeklySessions: 5, dailyMinutes: 30 }, onboarded: true } }))
    setSessionUser({ id: 'test', username: 'test', displayName: 'test', roles: ['learner'], learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 7, timezone: 'Asia/Shanghai', onboardingCompletedAt: null } })
    renderSettings()
    await openAccountTab()
    expect(screen.getByText('每周 7 次 · 每次 10 分钟，坚持更进一步')).toBeInTheDocument()
  })

  it('allows a cloud-only profile to edit goals and displays the saved server response', async () => {
    updateAccount('test', (account) => ({ ...account, profile: undefined }))
    setSessionUser({ id: 'test', username: 'test', displayName: 'test', roles: ['learner'], learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00Z' } })
    const patch = vi.fn()
    mockApiFetch((path, method, body) => {
      if (path === '/api/v1/me/learner-profile' && method === 'PATCH') {
        patch(body)
        return json({ learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 4, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00Z' } })
      }
      return undefined
    })
    const onProgressChange = vi.fn()
    renderSettings(vi.fn(), onProgressChange)
    const user = await openAccountTab()
    const goal = screen.getByRole('region', { name: '练习目标' })
    await user.click(within(goal).getByRole('button', { name: '6 次' }))
    await user.click(within(goal).getByRole('button', { name: '20 分钟' }))
    await user.click(within(goal).getByRole('button', { name: '保存目标' }))
    await screen.findByText('目标已更新：每周 4 次、每次 10 分钟。')
    expect(patch).toHaveBeenCalledWith({ dailyGoalMinutes: 20, weeklySessions: 6 })
    expect(within(goal).getByText('每周 4 次 · 每次 10 分钟，坚持更进一步')).toBeInTheDocument()
    expect(findAccount('test')?.profile).toBeUndefined()
    expect(onProgressChange).toHaveBeenCalledWith(expect.objectContaining({ weeklyGoalSessions: 4 }))
  })

  it('does not claim a local save when a cloud-only profile cannot sync its goals', async () => {
    updateAccount('test', (account) => ({ ...account, profile: undefined }))
    setSessionUser({ id: 'test', username: 'test', displayName: 'test', roles: ['learner'], learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00Z' } })
    mockApiFetch((path, method) => path === '/api/v1/me/learner-profile' && method === 'PATCH' ? json({ error: 'offline' }, 503) : undefined)
    renderSettings()
    const user = await openAccountTab()
    const goal = screen.getByRole('region', { name: '练习目标' })
    await user.click(within(goal).getByRole('button', { name: '保存目标' }))
    await screen.findByText('目标尚未更新：同步云端失败，请联网后重试。')
    expect(screen.queryByText(/目标已存本机/)).not.toBeInTheDocument()
  })

  it('preserves an existing local goal on sync failure and labels it as local only', async () => {
    updateAccount('test', (account) => ({ ...account, profile: { childName: 'test', favorites: '', storyPackId: 'default-six', storyline: '', goal: { weeklySessions: 5, dailyMinutes: 30 }, onboarded: true } }))
    setSessionUser({ id: 'test', username: 'test', displayName: 'test', roles: ['learner'], learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00Z' } })
    mockApiFetch((path, method) => path === '/api/v1/me/learner-profile' && method === 'PATCH' ? json({ error: 'offline' }, 503) : undefined)
    renderSettings()
    const user = await openAccountTab()
    const goal = screen.getByRole('region', { name: '练习目标' })
    await user.click(within(goal).getByRole('button', { name: '6 次' }))
    await user.click(within(goal).getByRole('button', { name: '20 分钟' }))
    await user.click(within(goal).getByRole('button', { name: '保存目标' }))
    await screen.findByText('目标已存本机（每周 6 次、每次 20 分钟），但同步云端失败，联网后会以云端为准。')
    expect(findAccount('test')?.profile?.goal).toEqual({ weeklySessions: 6, dailyMinutes: 20 })
  })

  it('discards a pending goal save after the session switches to another account', async () => {
    updateAccount('test', (account) => ({ ...account, profile: { childName: 'test', favorites: '', storyPackId: 'default-six', storyline: '', goal: { weeklySessions: 5, dailyMinutes: 30 }, onboarded: true } }))
    setSessionUser({ id: 'test', username: 'test', displayName: 'test', roles: ['learner'], learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00Z' } })
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { finish = resolve })
    mockApiFetch((path, method) => path === '/api/v1/me/learner-profile' && method === 'PATCH' ? pending : undefined)
    renderSettings()
    const user = await openAccountTab()
    const goal = screen.getByRole('region', { name: '练习目标' })
    await user.click(within(goal).getByRole('button', { name: '6 次' }))
    await user.click(within(goal).getByRole('button', { name: '保存目标' }))
    beginSession('ken')
    setSessionUser({ id: 'ken', username: 'ken', displayName: 'ken', roles: ['learner'] })
    await act(async () => {
      finish(json({ learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 6, timezone: 'Asia/Shanghai', onboardingCompletedAt: null } }))
      await pending
    })
    expect(findAccount('test')?.profile?.goal).toEqual({ weeklySessions: 5, dailyMinutes: 30 })
    expect(screen.queryByText(/目标已存本机/)).not.toBeInTheDocument()
  })

  it('延迟 PATCH 后切页卸载仍持久化目标并更新父进度，只要会话没有切换', async () => {
    updateAccount('test', (account) => ({ ...account, profile: { childName: 'test', favorites: '', storyPackId: 'default-six', storyline: '', goal: { weeklySessions: 5, dailyMinutes: 30 }, onboarded: true } }))
    setSessionUser({ id: 'test', username: 'test', displayName: 'test', roles: ['learner'], learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00Z' } })
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { finish = resolve })
    mockApiFetch((path, method) => path === '/api/v1/me/learner-profile' && method === 'PATCH' ? pending : undefined)
    const onProgressChange = vi.fn()
    const view = renderSettings(vi.fn(), onProgressChange)
    const user = await openAccountTab()
    const goal = screen.getByRole('region', { name: '练习目标' })
    await user.click(within(goal).getByRole('button', { name: '6 次' }))
    await user.click(within(goal).getByRole('button', { name: '20 分钟' }))
    await user.click(within(goal).getByRole('button', { name: '保存目标' }))

    view.unmount()
    await act(async () => {
      finish(json({ learnerProfile: { dailyGoalMinutes: 20, weeklySessions: 6, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00Z' } }))
      await pending
    })

    expect(findAccount('test')?.profile?.goal).toEqual({ weeklySessions: 6, dailyMinutes: 20 })
    expect(onProgressChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ weeklyGoalSessions: 6 }))
    expect(getSessionUser()?.username).toBe('test')
  })

  it('merges a saved weekly goal into progress refreshed while the request is pending', async () => {
    setSessionUser({ id: 'test', username: 'test', displayName: 'test', roles: ['learner'], learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: null } })
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { finish = resolve })
    mockApiFetch((path, method) => path === '/api/v1/me/learner-profile' && method === 'PATCH' ? pending : undefined)
    const onProgressChange = vi.fn()
    const props = { account: findAccount('test')!, roles: ['learner'], progress: createProgress(), syncState: 'synced' as const, onView: vi.fn(), onLogout: vi.fn(), onProgressChange }
    const view = render(<SettingsPage {...props} />)
    const user = await openAccountTab()
    await user.click(screen.getByRole('button', { name: '6 次' }))
    await user.click(screen.getByRole('button', { name: '保存目标' }))
    const refreshed = { ...props.progress, points: 240, inventory: ['egg-golden'], checkIns: [{ date: '2026-10-30', source: 'manual' as const }] }
    view.rerender(<SettingsPage {...props} progress={refreshed} />)
    await act(async () => {
      finish(json({ learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 6, timezone: 'Asia/Shanghai', onboardingCompletedAt: null } }))
      await pending
    })
    await screen.findByText('目标已更新：每周 6 次、每次 10 分钟。')
    expect(onProgressChange).toHaveBeenCalledExactlyOnceWith({ ...refreshed, weeklyGoalSessions: 6 })
  })

  it('disables target submission while its cloud save is pending', async () => {
    setSessionUser({ id: 'test', username: 'test', displayName: 'test', roles: ['learner'], learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: null } })
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { finish = resolve })
    let calls = 0
    mockApiFetch((path, method) => {
      if (path === '/api/v1/me/learner-profile' && method === 'PATCH') { calls += 1; return pending }
      return undefined
    })
    renderSettings()
    const user = await openAccountTab()
    const goal = screen.getByRole('region', { name: '练习目标' })
    await user.click(within(goal).getByRole('button', { name: '保存目标' }))
    const saving = within(goal).getByRole('button', { name: '正在保存目标…' })
    expect(saving).toBeDisabled()
    await user.click(saving)
    expect(calls).toBe(1)
    await act(async () => {
      finish(json({ learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: null } }))
      await pending
    })
    expect(await within(goal).findByRole('button', { name: '保存目标' })).toBeEnabled()
  })

  it('家庭奖券首次读取失败时保留失败事实，并允许重新读取云端目录', async () => {
    let reads = 0
    mockApiFetch((path, method) => {
      if (path === '/api/v1/family-gifts' && method === 'GET') {
        reads += 1
        return reads === 1 ? json({ error: '云端暂时不可用' }, 503) : json(familyPayload)
      }
      return undefined
    })

    renderSettings()
    const user = await openAccountTab()

    const family = screen.getByRole('region', { name: '家庭礼品兑换' })
    await waitFor(() => expect(within(family).getByRole('status')).toHaveTextContent('家庭奖券暂时无法连接云端'))
    expect(within(family).getByRole('button', { name: '重试家庭奖券' })).toBeInTheDocument()
    expect(within(family).queryByText('家庭点歌券')).not.toBeInTheDocument()

    await user.click(within(family).getByRole('button', { name: '重试家庭奖券' }))

    await waitFor(() => expect(within(family).getByText('家庭点歌券')).toBeInTheDocument())
    expect(reads).toBe(2)
  })

  it('默认收起自定义奖券编辑器，同时保留已有奖券和兑换主操作', async () => {
    mockApiFetch((path, method) => path === '/api/v1/family-gifts' && method === 'GET' ? json(familyPayload) : undefined)
    renderSettings()
    await openAccountTab()
    const family = screen.getByRole('region', { name: '家庭礼品兑换' })
    await within(family).findByText('家庭点歌券')

    const summary = within(family).getByText('自定义家庭奖券', { selector: 'summary' })
    const details = summary.closest('details')!
    expect(details).not.toHaveAttribute('open')
    expect(within(family).getByRole('button', { name: '兑换' })).toBeVisible()
    expect(within(details).getByLabelText('家庭奖券名称')).toBeInTheDocument()
    expect(within(details).getByRole('button', { name: '添加奖券' })).toBeInTheDocument()
  })

  it('可展开和收起奖券编辑器，并保留未提交的草稿', async () => {
    mockApiFetch((path, method) => path === '/api/v1/family-gifts' && method === 'GET' ? json(familyPayload) : undefined)
    renderSettings()
    const user = await openAccountTab()
    const family = screen.getByRole('region', { name: '家庭礼品兑换' })
    await within(family).findByText('家庭点歌券')
    const summary = within(family).getByText('自定义家庭奖券', { selector: 'summary' })
    const details = summary.closest('details')!

    await user.click(summary)
    expect(details).toHaveAttribute('open')
    const name = within(details).getByLabelText('家庭奖券名称')
    await user.type(name, '周末电影券')
    await user.click(summary)
    expect(details).not.toHaveAttribute('open')

    await user.click(summary)
    expect(details).toHaveAttribute('open')
    expect(name).toHaveValue('周末电影券')
    expect(within(details).getByLabelText('家庭奖券说明')).toHaveValue('')
  })

  it('选择编辑已有自定义奖券时自动展开编辑器并填入当前内容', async () => {
    const customPayload = { ...familyPayload, gifts: [{ ...familyPayload.gifts[0], custom: true }] }
    mockApiFetch((path, method) => path === '/api/v1/family-gifts' && method === 'GET' ? json(customPayload) : undefined)
    renderSettings()
    const user = await openAccountTab()
    const family = screen.getByRole('region', { name: '家庭礼品兑换' })
    await within(family).findByText('家庭点歌券')
    const summary = within(family).getByText('自定义家庭奖券', { selector: 'summary' })
    const details = summary.closest('details')!
    expect(details).not.toHaveAttribute('open')

    await user.click(within(family).getByRole('button', { name: '编辑' }))

    expect(details).toHaveAttribute('open')
    expect(within(details).getByLabelText('家庭奖券名称')).toHaveValue('家庭点歌券')
    expect(within(details).getByLabelText('家庭奖券说明')).toHaveValue('选择下一首全家一起听的曲子')
  })

  it('把卡牌与知识卡历史收在我的收藏二级入口，不复制奖励页内容', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/family-gifts' && method === 'GET') return json(familyPayload)
      return undefined
    })
    const onView = vi.fn()

    renderSettings(onView)
    const user = await openAccountTab()

    const collection = await screen.findByRole('region', { name: '我的收藏' })
    expect(within(collection).getByText('精灵卡牌与探险收藏纪念册都在这里回顾。')).toBeInTheDocument()
    expect(collection).not.toHaveTextContent('知识卡')

    expect(within(collection).getAllByRole('button')).toHaveLength(1)
    await user.click(within(collection).getByRole('button', { name: '打开收藏' }))
    expect(onView).toHaveBeenCalledExactlyOnceWith('spiritCards')
  })

  it('9 颗水彩彩蛋支持点击打开 L3 图鉴弹窗展示状态与故事文案', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/family-gifts' && method === 'GET') return json(familyPayload)
      return undefined
    })
    const onView = vi.fn()
    const user = userEvent.setup()
    render(
      <SettingsPage
        account={findAccount('test')!}
        roles={['learner']}
        progress={{ ...createProgress(), claimedTreasures: [7] }}
        syncState="synced"
        onView={onView}
        onLogout={() => undefined}
      />,
    )

    const eggBtn = screen.getByRole('button', { name: '萤火音符，查看彩蛋详情' })
    await user.click(eggBtn)
    const dialog = screen.getByRole('dialog', { name: '萤火音符彩蛋图鉴详情' })
    expect(dialog).toHaveTextContent('已解锁珍藏')
    expect(dialog).toHaveTextContent('夏夜林间飘落的微光音符')
    await user.click(within(dialog).getByRole('button', { name: '知道了' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
