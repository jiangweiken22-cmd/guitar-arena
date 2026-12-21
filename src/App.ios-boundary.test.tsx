import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { clearLocalData } from './lib/db'
import { seedCurrentScoreForTest } from './test/seedScore'

describe('iPhone local-service boundary', () => {
  beforeEach(async () => { await clearLocalData()
    window.history.replaceState(null, '', '#home')
    window.sessionStorage.setItem("tingxian-auth", "ken"); window.localStorage.setItem("tingxian-active-account", "ken")
    await seedCurrentScoreForTest() })
  afterEach(() => cleanup())

  it('keeps the iPhone learner flow independent of Mac bridge controls and retired poster workspace', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click(screen.getAllByRole('button', { name: /上传新曲谱/ })[0])
    expect(screen.getByText(/原图保存在你的账号与这台设备上/)).toBeInTheDocument()
    expect(screen.getByLabelText('上传曲谱照片或 PDF')).toBeEnabled()
    expect(screen.getByLabelText('上传曲谱照片或 PDF')).toHaveAttribute('accept', 'image/png,image/jpeg,image/webp,application/pdf')

    await user.click(screen.getAllByRole('button', { name: '首页' })[0])
    await user.click(await screen.findByRole('button', { name: '练习' }))
    expect(await screen.findByRole('heading', { name: '看着谱，练起来' })).toBeInTheDocument()
    /* 海报双卡工作区与本机桥接入口均已下线，手动访问 #poster 温和回退首页 */
    expect(screen.queryByRole('button', { name: /海报分享|演出海报|海报工作区/ })).not.toBeInTheDocument()

    act(() => {
      window.history.pushState(null, '', '#poster')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#home')
    expect(screen.queryByRole('heading', { name: '海报双卡工作区' })).not.toBeInTheDocument()
    expect(screen.queryByText(/桥接/)).not.toBeInTheDocument()
  })
})
