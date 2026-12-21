import React from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { seedCurrentScoreForTest } from './test/seedScore'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'

/* 规格 16.15 离线启动回退:身份唯一来源仍是 GET /me;仅当 /me 网络层失败(断网)且本机有
   本会话快照时才凭快照进入应用(离线模式)。401/403 绝不回退,明确登出即删快照。
   mock 世界里 beginSession('ken') 等价于浏览器持有会话 Cookie;/me 覆盖为 reject 等价于断网。 */

const ME_CACHE_KEY = 'tingxian-me-cache:ken'
const ME_CACHE_LAST_KEY = 'tingxian-me-cache-last'
const BANNER_TEXT = /现在是离线模式/

/** /me 走网络层失败(等价于断网整页刷新);其余 /api 仍走内置 mock 路由。 */
function offlineMe() {
  mockApiFetch((path) => {
    if (path === '/api/v1/me') return Promise.reject(new TypeError('fetch failed'))
    return undefined
  })
}

/** 先在线渲染一轮(/me 成功 → 写快照、种子当前谱),回到首屏后卸载。 */
async function renderOnlineOnce() {
  beginSession('ken')
  await seedCurrentScoreForTest()
  render(<App />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
  cleanup()
}

describe('规格 16.15 离线启动回退', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.removeItem('tingxian-auth')
    window.localStorage.removeItem('tingxian-active-account')
    window.localStorage.removeItem('tingxian-migration-done:ken')
    // 清掉所有本会话快照(规格 16.15 的 localStorage 键),用例间不串
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith('tingxian-me-cache')) window.localStorage.removeItem(key)
    }
    // 登录页封面等图片请求(非 API)默认离线,不影响断言
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  it('/me 成功后写本会话快照:含 roles 与学员档案、按用户名命名,不含任何凭证', async () => {
    beginSession('ken')
    await seedCurrentScoreForTest()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    const raw = window.localStorage.getItem(ME_CACHE_KEY)
    expect(raw).toBeTruthy()
    const snapshot = JSON.parse(raw as string) as {
      user: { username: string }; roles: string[]; learnerProfile: { dailyGoalMinutes: number }; cachedAt: string
    }
    expect(snapshot.user.username).toBe('ken')
    expect(snapshot.roles).toEqual(['learner', 'admin'])
    expect(snapshot.learnerProfile.dailyGoalMinutes).toBe(30)
    expect(snapshot.cachedAt).toBeTruthy()
    expect(raw).not.toContain('password')
    expect(window.localStorage.getItem(ME_CACHE_LAST_KEY)).toBe('ken')
  })

  it('/me 网络失败且有快照:进入应用(首页)并显示离线横幅', async () => {
    await renderOnlineOnce()
    expect(window.localStorage.getItem(ME_CACHE_KEY)).toBeTruthy()

    offlineMe()
    render(<App />)

    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(screen.getByText(BANNER_TEXT)).toBeInTheDocument()
  })

  it('/me 网络失败但无快照:仍回登录页', async () => {
    offlineMe()
    render(<App />)

    expect(await screen.findByRole('heading', { name: '练吉他' })).toBeInTheDocument()
    expect(screen.queryByText(BANNER_TEXT)).toBeNull()
  })

  it('/me 401(会话失效)即使有快照也回登录页,快照一并作废', async () => {
    await renderOnlineOnce()
    expect(window.localStorage.getItem(ME_CACHE_KEY)).toBeTruthy()

    // 等价于 Cookie 已失效:mock /me 读不到会话标记 → 401
    window.sessionStorage.removeItem('tingxian-auth')
    render(<App />)

    expect(await screen.findByRole('heading', { name: '练吉他' })).toBeInTheDocument()
    expect(screen.queryByText(BANNER_TEXT)).toBeNull()
    expect(window.localStorage.getItem(ME_CACHE_KEY)).toBeNull('401 后快照必须作废')
    expect(window.localStorage.getItem(ME_CACHE_LAST_KEY)).toBeNull()
  })

  it('登出删除快照:登出后断网刷新仍回登录页', async () => {
    beginSession('ken')
    await seedCurrentScoreForTest()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(window.localStorage.getItem(ME_CACHE_KEY)).toBeTruthy()

    // P12:退出登录在设置页底部（账户与偏好设置 Tab 内）
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    await user.click(await screen.findByRole('button', { name: '退出登录' }))
    expect(await screen.findByRole('heading', { name: '练吉他' })).toBeInTheDocument()
    await waitFor(() => expect(window.localStorage.getItem(ME_CACHE_KEY)).toBeNull())
    expect(window.localStorage.getItem(ME_CACHE_LAST_KEY)).toBeNull()
    cleanup()

    // 登出后断网刷新:/me 网络失败且快照已删 → 登录页,不回退
    offlineMe()
    render(<App />)
    expect(await screen.findByRole('heading', { name: '练吉他' })).toBeInTheDocument()
    expect(screen.queryByText(BANNER_TEXT)).toBeNull()
  })

  it('联网恢复后(/me 重试成功)离线横幅消失,会话仍在', async () => {
    await renderOnlineOnce()

    let meOffline = true
    mockApiFetch((path) => {
      if (path === '/api/v1/me' && meOffline) return Promise.reject(new TypeError('fetch failed'))
      return undefined
    })
    render(<App />)
    expect(await screen.findByText(BANNER_TEXT)).toBeInTheDocument()

    // 网络恢复:online 事件触发 /me 重试(会话标记仍在 → 200),横幅撤下
    meOffline = false
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(screen.queryByText(BANNER_TEXT)).toBeNull())
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
  })
})
