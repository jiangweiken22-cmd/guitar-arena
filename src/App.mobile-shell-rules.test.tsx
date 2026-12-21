import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

import App from './App'
import { clearLocalData } from './lib/db'
import { beginSession } from './domain/accounts'
import { seedCurrentScoreForTest } from './test/seedScore'
import i18n from './i18n'

/* 移动端适配契约：100dvh、safe-area 顶底、手机五项底栏、Pad 图标 rail、viewport-fit=cover。 */
describe('移动端外壳规则(规格 16 章)', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('ken')
    await seedCurrentScoreForTest()
  })

  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('底部标签栏固定为首页/伙伴/目标/奖杯/技能/奖励六项', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    const tabBar = screen.getByRole('navigation', { name: '底部标签栏' })
    const tabs = within(tabBar).getAllByRole('button')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['首页', '伙伴', '目标', '奖杯', '技能', '奖励'])
  })

  it('伙伴为独立一级标签，旧 social 书签进入伙伴页并高亮伙伴标签', async () => {
    window.history.replaceState(null, '', '#social')
    render(<App />)

    expect(await screen.findByRole('main', { name: '练习伙伴' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#friends')
    const tabBar = screen.getByRole('navigation', { name: '底部标签栏' })
    expect(within(tabBar).getByRole('button', { name: '伙伴' })).toHaveAttribute('aria-current', 'page')
  })

  it('桌面主导航保留六项一级入口与设置入口，且不再提供海报双卡工作区', async () => {
    window.history.replaceState(null, '', '#home')
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    const mainNav = screen.getByRole('navigation', { name: '主导航' })
    expect(mainNav.querySelectorAll('.nav-links button')).toHaveLength(6)
    expect(within(mainNav).getByRole('button', { name: '设置' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '今日弹奏' }))
    expect(screen.queryByRole('button', { name: /演出海报|海报分享|海报工作区/ })).toBeNull()
    expect(screen.getByRole('button', { name: '日历补卡' })).toBeInTheDocument()

    act(() => {
      window.history.pushState(null, '', '#poster')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(window.location.hash).toBe('#home')
    expect(screen.queryByRole('heading', { name: '海报双卡工作区' })).toBeNull()
  })

  it('学员壳层的品牌、顶栏和主导航随语言切换', async () => {
    window.history.replaceState(null, '', '#home')
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    await act(async () => { await i18n.changeLanguage('en') })
    const mainNav = screen.getByRole('navigation', { name: 'Main navigation' })
    expect(mainNav).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Bottom navigation' })).toBeInTheDocument()
    expect(within(mainNav).getByRole('button', { name: 'Lianjita home' })).toBeInTheDocument()
    expect(within(mainNav).getByRole('button', { name: 'Settings' })).toBeInTheDocument()
    for (const label of ['Home', 'Friends', 'Quests', 'Trophies', 'Skills', 'Rewards']) {
      expect(within(mainNav).getByRole('button', { name: label })).toBeInTheDocument()
    }
    // 撤下无行为的搜索/通知按钮（死控件）
    expect(screen.queryByRole('button', { name: 'Notifications' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Search songs, lessons or content' })).toBeNull()
    expect(screen.getByText('Make a little music today')).toBeInTheDocument()
    expect(document.querySelector('.learning-status-bar')).toHaveAttribute('aria-label', "Today's goal")
  })

  it('页面高度使用 100dvh 并保留 100vh 回退', () => {
    const styles = readFileSync(`${process.cwd()}/src/styles.css`, 'utf8') + readFileSync(`${process.cwd()}/src/styles/game-ui.css`, 'utf8')
    const ruleBody = (selector: string) => {
      const start = styles.indexOf(selector)
      expect(start, `缺少 ${selector}`).toBeGreaterThanOrEqual(0)
      return styles.slice(start, styles.indexOf('}', start))
    }
    for (const selector of ['.app-shell {', '.boot {']) {
      const body = ruleBody(selector)
      expect(body, `${selector} 需要 100vh 回退`).toMatch(/min-height:\s*100vh/)
      expect(body, `${selector} 需要 100dvh`).toMatch(/min-height:\s*100dvh/)
    }
  })

  it('顶部与底部导航都使用 safe-area', () => {
    const styles = readFileSync(`${process.cwd()}/src/styles.css`, 'utf8')
    expect(styles).toContain('env(safe-area-inset-top, 0px)')
    expect(styles).toContain('env(safe-area-inset-bottom, 0px)')
    // 底部标签栏自身必须吃 safe-area,页面底部内边距必须让出标签栏
    // (桌面端首条 .tab-bar 规则是 display:none,移动端规则在 ≤800px 媒体查询内)
    const mobileStart = styles.indexOf('@media (max-width: 800px)')
    expect(mobileStart).toBeGreaterThanOrEqual(0)
    const tabBarStart = styles.indexOf('.tab-bar {', mobileStart)
    const tabBarRule = styles.slice(tabBarStart, styles.indexOf('}', tabBarStart))
    expect(tabBarRule).toContain('env(safe-area-inset-bottom, 0px)')
  })

  it('768–1279px 使用 Pad 图标侧栏，桌面展开侧栏从1280px启用', () => {
    const styles =
      readFileSync(`${process.cwd()}/src/styles.css`, 'utf8') +
      readFileSync(`${process.cwd()}/src/styles/game-ui.css`, 'utf8')
    expect(styles).toMatch(/@media\s*\(min-width:\s*1280px\)/)
    expect(styles).toMatch(/@media\s*\(min-width:\s*768px\)\s*and\s*\(max-width:\s*1279px\)/)
    expect(styles).toMatch(/@media\s*\(min-width:\s*768px\)\s*and\s*\(max-width:\s*1279px\)[\s\S]*?\.nav\s*\{[\s\S]*?position:\s*fixed/)
  })

  it('导航 SVG 由单一最终契约按桌面、Pad、移动断点定尺寸', () => {
    const icons = readFileSync(`${process.cwd()}/src/components/nav-icons.tsx`, 'utf8')
    const shell = readFileSync(`${process.cwd()}/src/styles/duo-shell.css`, 'utf8')
    const final = readFileSync(`${process.cwd()}/src/styles/duo-final.css`, 'utf8')
    const secondary = readFileSync(`${process.cwd()}/src/styles/secondary-layout.css`, 'utf8')

    expect(icons).toMatch(/viewBox:\s*'0 0 24 24'/)
    expect(icons).toMatch(/stroke:\s*'currentColor'/)
    expect(icons).toMatch(/strokeWidth:\s*2\.1/)
    expect(icons).toMatch(/strokeLinecap:\s*'round'/)
    expect(icons).toMatch(/strokeLinejoin:\s*'round'/)

    expect(secondary).toMatch(/\.app-shell \.nav-links button svg,\s*\.app-shell \.nav-secondary svg,\s*\.app-shell \.nav-settings svg\s*\{[^}]*width:\s*20px;[^}]*height:\s*20px;[^}]*stroke-width:\s*2\.25;/)
    expect(secondary).toMatch(/@media\s*\(min-width:\s*768px\)\s*and\s*\(max-width:\s*1279px\)[\s\S]*?\.app-shell \.nav-links button svg,\s*\.app-shell \.nav-secondary svg\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;/)
    expect(secondary).toMatch(/\.app-shell \.tab-bar button svg\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;[^}]*stroke-width:\s*2\.25;/)

    expect(shell).not.toMatch(/\.app-shell \.nav-links button svg\s*\{[^}]*width:\s*32px/)
    expect(shell).not.toMatch(/\.app-shell \.tab-bar button svg\s*\{[^}]*width:\s*(?:20|24)px/)
    expect(final).not.toMatch(/\.app-shell \.nav-links button svg\s*\{[^}]*width:\s*22px/)
  })

  it('手机严格单列，768–1023px Pad 的练习、技能、奖励与设置卡片最多均分两列', () => {
    const practice = readFileSync(`${process.cwd()}/src/views/practice.css`, 'utf8')
    const growth = readFileSync(`${process.cwd()}/src/views/growth.css`, 'utf8')
    const skills = readFileSync(`${process.cwd()}/src/views/skills.css`, 'utf8')
    const shop = readFileSync(`${process.cwd()}/src/views/shop.css`, 'utf8')
    const settings = readFileSync(`${process.cwd()}/src/views/settings.css`, 'utf8')
    const tablet = /@media\s*\(min-width:\s*768px\)\s*and\s*\(max-width:\s*1023px\)\s*and\s*\(min-height:\s*501px\)/
    expect(practice).toMatch(tablet)
    expect(practice).toMatch(/\.view-practice \.practice-layout\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
    expect(growth).toMatch(tablet)
    expect(growth).toMatch(/\.view-growth\.page\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
    expect(growth).toMatch(/\.view-growth \.reward-entry-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
    expect(skills).toMatch(tablet)
    expect(skills).toMatch(/\.view-skills \.current-skill-nodes\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
    expect(settings).toMatch(/@media\s*\(min-width:\s*768px\)\s*and\s*\(max-width:\s*1023px\)[\s\S]*?\.view-settings\.page\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)/)
    expect(settings).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.view-settings\.page\s*\{[\s\S]*?display:\s*flex;/)
    expect(practice).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.view-practice \.practice-layout\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(growth).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.view-growth \.reward-entry-grid[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(skills).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.view-skills \.sk-overview-grid[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(shop).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.shp-grid\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(shop).toMatch(/@media\s*\(min-width:\s*768px\)\s*and\s*\(max-width:\s*1023\.98px\)[\s\S]*?\.shp-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
    expect(growth).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.view-stats \.gw-howto\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(growth).toMatch(/@media\s*\(min-width:\s*768px\)\s*and\s*\(max-width:\s*1023px\)[\s\S]*?\.view-craft \.gw-craft-history-list\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
  })

  it('紧凑横屏底栏贴住 viewport 底部且不覆盖可滚动主内容', () => {
    const styles = readFileSync(`${process.cwd()}/src/styles.css`, 'utf8')
    expect(styles).toMatch(/@media\s*\(max-width:\s*1279px\)\s*and\s*\(max-height:\s*500px\)[\s\S]*?\.app-shell\s*\{[^}]*display:\s*grid;[^}]*grid-template-rows:\s*auto minmax\(0,\s*1fr\);[^}]*height:\s*100dvh;[^}]*overflow:\s*hidden;/)
    expect(styles).toMatch(/@media\s*\(max-width:\s*1279px\)\s*and\s*\(max-height:\s*500px\)[\s\S]*?\.app-main\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/)
    expect(styles).toMatch(/@media\s*\(max-width:\s*1279px\)\s*and\s*\(max-height:\s*500px\)[\s\S]*?\.tab-bar\s*\{[^}]*position:\s*fixed;[^}]*bottom:\s*0;/)
  })

  it('奖励页紧凑横屏为固定底栏预留完整底部滚动空间', () => {
    const growth = readFileSync(`${process.cwd()}/src/views/growth.css`, 'utf8')
    const compact = growth.slice(growth.indexOf('@media (max-width: 1279px) and (max-height: 500px)'))
    expect(compact).toMatch(/\.view-growth\.page\s*\{[^}]*padding-bottom:\s*calc\(92px\s*\+\s*env\(safe-area-inset-bottom,\s*0px\)\)/)
  })

  it('index.html 声明 viewport-fit=cover', () => {
    const html = readFileSync(`${process.cwd()}/index.html`, 'utf8')
    expect(html).toMatch(/name="viewport"[^>]*viewport-fit=cover/)
  })
})
