import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

import App from './App'
import { clearLocalData } from './lib/db'
import { beginSession } from './domain/accounts'
import { seedCurrentScoreForTest } from './test/seedScore'

describe('移动端关键操作触控尺寸', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('ken')
    await seedCurrentScoreForTest()
  })

  afterEach(() => cleanup())

  it('keeps settings logout and practice timer controls at least 44px tall', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    // P12:退出登录移到设置页底部（账户与偏好设置 Tab 内）,按钮走 .sd-btn 体系(移动端 min-height 44px)
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    const logout = await screen.findByRole('button', { name: '退出登录' })
    expect(logout).toHaveClass('sd-btn', 'sd-btn-quiet')

    await user.click(screen.getAllByRole('button', { name: '首页' })[0])
    await user.click(await screen.findByRole('button', { name: '练习' }))
    const start = await screen.findByRole('button', { name: '开始计时' })
    const reset = screen.getByRole('button', { name: '重新计时' })
    expect(start).toHaveClass('sd-btn', 'sd-btn-primary')
    expect(reset).toHaveClass('sd-btn', 'sd-btn-quiet')
  })

  it.each([
    ['language switches', String.raw`\.app-shell \.language-control button`],
    ['makeup date selection', String.raw`\.view-home \.home-week-makeup button`],
    ['shop filters including compact landscape', String.raw`\.app-shell \.shp-tabs \.shp-tab`],
  ])('keeps the final %s rule at least 44px tall', (_, selector) => {
    const styles = readFileSync(`${process.cwd()}/src/styles/duo-final.css`, 'utf8')
    const finalRule = [...styles.matchAll(new RegExp(`${selector}\\s*\\{([^}]+)\\}`, 'g'))].at(-1)?.[1]

    expect(finalRule).toBeDefined()
    expect(Number.parseFloat(finalRule?.match(/min-height:\s*(\d+(?:\.\d+)?)px\s*;/)?.[1] ?? '0')).toBeGreaterThanOrEqual(44)
  })

  it('turns wide back-office tables into labelled cards on phones', () => {
    const styles = readFileSync(`${process.cwd()}/src/styles/stardew.css`, 'utf8')
    const marker = '/* Phone back-office tables become readable cards. */'
    const mobileRules = styles.slice(styles.indexOf(marker), styles.indexOf(marker) + 2_000)

    expect(mobileRules).toMatch(/\.admin-table[\s\S]*?min-width:\s*0/)
    expect(mobileRules).toMatch(/\.admin-table thead[\s\S]*?display:\s*none/)
    expect(mobileRules).toMatch(/\.admin-table td::before[\s\S]*?content:\s*attr\(data-label\)/)
  })

  it('keeps phone form controls tappable without forcing a 320px body', () => {
    const styles = readFileSync(`${process.cwd()}/src/styles.css`, 'utf8')
    const marker = '/* Phone form sizing and narrow viewport guard. */'
    const markerIndex = styles.indexOf(marker)
    const mobileRules = styles.slice(markerIndex, markerIndex + 1_600)

    expect(markerIndex).toBeGreaterThanOrEqual(0)
    expect(mobileRules).toMatch(/body\s*\{[^}]*min-width:\s*0/)
    expect(mobileRules).toMatch(/\.sd-login-field input[\s\S]*?font-size:\s*16px/)
    expect(mobileRules).toMatch(/\.settings-page input[\s\S]*?font-size:\s*16px/)
    expect(mobileRules).toMatch(/\.sd-login-field input[\s\S]*?min-height:\s*44px/)
    expect(mobileRules).toMatch(/\.settings-page input[\s\S]*?min-height:\s*44px/)
    expect(mobileRules).toMatch(/\.settings-page \.sd-btn[\s\S]*?min-height:\s*44px/)
    expect(mobileRules).toMatch(/\.teacher-page \.tier-btn[\s\S]*?min-height:\s*44px/)
  })
})
