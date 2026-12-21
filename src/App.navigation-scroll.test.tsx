import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { mockNonApiFetch } from './test/mockAuth'
import { seedExampleScoreForTest } from './test/seedScore'

describe('学员主导航滚动位置', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('ken')
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
    await seedExampleScoreForTest()
  })

  afterEach(() => cleanup())

  it('从首页切到练习页后，真实 app-main 滚动容器从顶部开始', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    const main = document.querySelector<HTMLElement>('.app-main')
    expect(main).not.toBeNull()
    main!.scrollTop = 2777

    await user.click(screen.getByRole('button', { name: '练习' }))

    expect(await screen.findByRole('region', { name: '当前曲谱' })).toBeInTheDocument()
    expect(main!.scrollTop).toBe(0)
  })

  it('浏览器后退到首页和前进到一级主导航页都归零 app-main', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    const main = document.querySelector<HTMLElement>('.app-main')!
    const bottomNavigation = screen.getByRole('navigation', { name: '底部标签栏' })
    await user.click(within(bottomNavigation).getByRole('button', { name: '技能' }))
    await screen.findByRole('heading', { name: '我的在练技能' })

    main.scrollTop = 1630
    act(() => window.history.back())
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(main.scrollTop).toBe(0)

    main.scrollTop = 640
    act(() => window.history.forward())
    expect(await screen.findByRole('heading', { name: '我的在练技能' })).toBeInTheDocument()
    expect(main.scrollTop).toBe(0)
  })

  it('浏览器后退到日历二级页时恢复离开前的 app-main 位置', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    const main = document.querySelector<HTMLElement>('.app-main')!
    await user.click(screen.getByRole('button', { name: '今日弹奏' }))
    await user.click(screen.getByRole('button', { name: '日历补卡' }))
    expect(await screen.findByRole('heading', { name: '每一个练过琴的日子，都会发光' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#calendar')

    main.scrollTop = 420
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    expect(await screen.findByRole('heading', { name: '我的个人主页与设置' })).toBeInTheDocument()
    expect(main.scrollTop).toBe(0)

    act(() => window.history.back())
    expect(await screen.findByRole('heading', { name: '每一个练过琴的日子，都会发光' })).toBeInTheDocument()
    expect(main.scrollTop).toBe(420)
  })
})
