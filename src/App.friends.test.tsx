import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { FriendsPage } from './views/FriendsPage'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { API_BASE } from './lib/api/client'
import { mockApiFetch, setMockAuthUser } from './test/mockAuth'
import { DEFAULT_CHARACTER_ASSETS, NEUTRAL_CHARACTER_ASSET } from './domain/encouragements'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('练习伙伴入口', () => {
  beforeEach(async () => {
    await clearLocalData()
    setMockAuthUser({
      username: 'test',
      displayName: '测试学员',
      roles: ['learner'],
      learnerProfile: { dailyGoalMinutes: 20, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00.000Z' },
      password: 'test',
    })
    beginSession('test')
    mockApiFetch((path, method) => {
      if (path === `${API_BASE}/friends` && method === 'GET') {
        return json({
          today: '2026-09-21',
          friends: [{
            id: 'friend-ken', displayName: 'Ken', practicedToday: true, points: 42,
            currentScore: '小星星', totalSeconds: 600, musicPower: 52,
            character: {
              id: 'char-ken', name: '胖哒', templateId: 'pangda', source: 'default',
              assetUrl: '/assets/generated/avatar-panda.png', assetVersion: 'v1', equippedItems: [],
            },
            poke: null,
            incomingPoke: { date: '2026-09-21', createdAt: '2026-09-21T01:00:00.000Z' },
          }],
          together: [{
            id: 'together-1', peerId: 'mock-test', ownerId: 'friend-ken', date: '2026-09-21',
            status: 'invited', ownerSeconds: 0, peerSeconds: 0,
            createdAt: '2026-09-21T00:00:00.000Z', updatedAt: '2026-09-21T00:00:00.000Z', completedAt: null,
          }],
        })
      }
      return undefined
    })
  })

  afterEach(() => cleanup())

  it('练习伙伴页展示同班动态与好友状态', async () => {
    render(<FriendsPage />)
    const page = await screen.findByRole('main', { name: '练习伙伴' })
    expect(within(page).getByRole('heading', { name: '练习伙伴' })).toBeInTheDocument()
    expect(await within(page).findByText('双方都完成今天的真实练习后，会各得额外积分。')).toBeInTheDocument()
    expect(within(page).queryByText('看看彼此今天有没有练琴，一起练会有额外积分。')).not.toBeInTheDocument()
    expect(await within(page).findByText('Ken')).toBeInTheDocument()
    expect(within(page).getByText('今天已练')).toBeInTheDocument()
    expect(within(page).getByText('对方刚刚提醒了你，今天一起练琴吗？')).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: '提醒一下' })).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: '接受一起练' })).toBeInTheDocument()
    expect(within(page).queryByRole('button', { name: '一起练习' })).not.toBeInTheDocument()
  })

  it('伙伴场景背景从站点根路径加载可公开发布的素材', async () => {
    const { container } = render(<FriendsPage />)
    await screen.findByText('Ken')
    const header = container.querySelector<HTMLElement>('.friends-page-head')!
    const background = header.style.getPropertyValue('--friends-hero-bg')
    const backgroundUrl = /^url\("([^"]+)"\)$/.exec(background)?.[1]
    const expectedPath = '/assets/generated/practice-adventure-scene-meet-companion-20261003.png'

    expect(new URL(backgroundUrl!, 'https://example.test/assets/').pathname).toBe(expectedPath)
    expect(background).toBe(`url("${expectedPath}")`)
    const { isRedistributableGeneratedAsset } = await import('../scripts/release-public-assets.mjs')
    expect(isRedistributableGeneratedAsset('practice-adventure-scene-meet-companion-20261003.png')).toBe(true)
    expect(readFileSync(`public${expectedPath}`).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  })

  it('设置入口与伙伴页统一使用“提醒”而不是“戳一戳”', () => {
    const settings = readFileSync(`${process.cwd()}/src/views/SettingsPage.tsx`, 'utf8')

    expect(settings).toContain('提醒一下或一起练习')
    expect(settings).not.toContain('戳一戳')
  })

  it('壳层主导航提供清晰的伙伴互动一级入口', () => {
    const app = readFileSync(`${process.cwd()}/src/App.tsx`, 'utf8')
    const i18nSource = readFileSync(`${process.cwd()}/src/i18n.ts`, 'utf8')
    const home = readFileSync(`${process.cwd()}/src/views/Home.tsx`, 'utf8')
    expect(app).toContain("id: 'friends'")
    expect(app).toContain('<FriendsPage')
    expect(i18nSource).toContain("friends: '伙伴'")
    expect(i18nSource).toContain("friends: '伙伴与卡牌'")
    expect(home).not.toContain('同学互动')
    expect(app).not.toContain('同学互动')
  })

  it('一起练只提交服务端已有的真实练习记录，不伪造固定时长', async () => {
    let completeBody: Record<string, unknown> | undefined
    mockApiFetch((path, method, body) => {
      if (path === `${API_BASE}/friends` && method === 'GET') {
        return json({
          today: '2026-09-21',
          friends: [{
            id: 'friend-ken', displayName: 'Ken', practicedToday: true, points: 42,
            currentScore: '小星星', totalSeconds: 600, musicPower: 52,
            character: null, poke: null, incomingPoke: null,
          }],
          together: [{
            id: 'together-1', peerId: 'friend-ken', ownerId: 'mock-test', date: '2026-09-21',
            status: 'active', ownerSeconds: 60, peerSeconds: 0,
            createdAt: '2026-09-21T00:00:00.000Z', updatedAt: '2026-09-21T00:00:00.000Z', completedAt: null,
          }],
        })
      }
      if (path === `${API_BASE}/friends/together/together-1` && method === 'POST') {
        completeBody = body
        return json({ session: { id: 'together-1', status: 'active' }, bonus: 10 })
      }
      return undefined
    })

    render(<FriendsPage />)
    fireEvent.click(await screen.findByRole('button', { name: '提交练习记录' }))

    expect(await screen.findByRole('status')).toHaveTextContent('已提交真实练习记录；双方完成后各得 +10 分')
    expect(completeBody).toEqual({ action: 'complete' })
  })

  it('好友头像的全部图片候选失败后诚实显示不可用，不留下破图', async () => {
    const { container } = render(<FriendsPage />)
    await screen.findByText('Ken')
    const avatar = container.querySelector('.friend-avatar img')!
    fireEvent.error(avatar)
    expect(avatar).toHaveAttribute('src', DEFAULT_CHARACTER_ASSETS.pangda)
    fireEvent.error(avatar)
    expect(avatar).toHaveAttribute('src', NEUTRAL_CHARACTER_ASSET)
    fireEvent.error(avatar)

    expect(container.querySelector('.friend-avatar img')).toBeNull()
    expect(screen.getByRole('img', { name: 'Ken的头像暂不可用' })).toHaveTextContent('头像暂不可用')
    expect(screen.getByText('Ken')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '接受一起练' })).toBeEnabled()
  })

  it('好友头像有可访问的角色说明', async () => {
    render(<FriendsPage />)

    expect(await screen.findByRole('img', { name: 'Ken的胖哒头像' })).toHaveAttribute('src', '/assets/generated/avatar-panda.png')
  })

  it('普通默认角色从真实存在的 canonical 素材开始，候选不重复尝试', async () => {
    mockApiFetch((path, method) => path === `${API_BASE}/friends` && method === 'GET'
      ? json({
        today: '2026-09-21', together: [],
        friends: [{
          id: 'friend-public', displayName: '同班伙伴', practicedToday: false, points: 0,
          currentScore: null, totalSeconds: 0, musicPower: 0,
          character: { id: 'public-pangda', name: '胖哒', templateId: 'pangda', source: 'default', assetUrl: null, assetVersion: 'v1', equippedItems: [] },
          poke: null, incomingPoke: null,
        }],
      }) : undefined)
    const { container } = render(<FriendsPage />)
    const avatar = await screen.findByRole('img', { name: '同班伙伴的胖哒头像' })

    expect(avatar).toHaveAttribute('src', './assets/generated/avatar-default-pangda-20260918-transparent-1024.webp')
    expect(readFileSync('public/assets/generated/avatar-default-pangda-20260918-transparent-1024.webp').subarray(0, 4).toString()).toBe('RIFF')
    fireEvent.error(avatar)
    expect(avatar).toHaveAttribute('src', './assets/generated/character-placeholder-20260918.svg')
    fireEvent.error(avatar)
    expect(container.querySelector('.friend-avatar img')).toBeNull()
    expect(screen.getByRole('img', { name: '同班伙伴的头像暂不可用' })).toHaveTextContent('头像暂不可用')
  })

  it('普通账号的好友头像回退不请求 Ken 私有女王素材', async () => {
    mockApiFetch((path, method) => path === `${API_BASE}/friends` && method === 'GET'
      ? json({
        today: '2026-09-21', together: [],
        friends: [{
          id: 'friend-legacy', displayName: '旧档伙伴', practicedToday: false, points: 0,
          currentScore: null, totalSeconds: 0, musicPower: 0,
          character: { id: 'legacy-queen', name: '一一女王', templateId: 'yiyi-queen', source: 'legacy', assetUrl: null, assetVersion: 'v1', equippedItems: [] },
          poke: null, incomingPoke: null,
        }],
      }) : undefined)
    const { container } = render(<FriendsPage />)
    await screen.findByText('旧档伙伴')
    const avatar = container.querySelector('.friend-avatar img')!

    expect(avatar).toHaveAttribute('src', './assets/generated/character-placeholder-20260918.svg')
    fireEvent.error(avatar)
    expect(container.querySelector('.friend-avatar img')).toBeNull()
    expect([...container.querySelectorAll('img')].some((image) => /yiyi|private-assets/.test(image.getAttribute('src') ?? ''))).toBe(false)
  })

  it('已批准头像失败后，新版本 URL 能重新加载，不借用自定义角色同名立绘', async () => {
    let version = 'v1'
    mockApiFetch((path, method) => path === `${API_BASE}/friends` && method === 'GET'
      ? json({
        today: '2026-09-21', together: [],
        friends: [{
          id: 'friend-custom', displayName: '自定义伙伴', practicedToday: false, points: 0,
          currentScore: null, totalSeconds: 0, musicPower: 0,
          character: { id: 'custom', name: '胖哒', templateId: null, source: 'custom', assetUrl: `/api/v1/friends/friend-custom/avatar?v=${version}`, assetVersion: version, equippedItems: [] },
          poke: null, incomingPoke: null,
        }],
      }) : undefined)
    const { container } = render(<FriendsPage />)
    const avatar = await screen.findByRole('img', { name: '自定义伙伴的胖哒头像' })
    expect(avatar).toHaveAttribute('src', '/api/v1/friends/friend-custom/avatar?v=v1')
    fireEvent.error(avatar)
    expect(avatar).toHaveAttribute('src', './assets/generated/character-placeholder-20260918.svg')
    fireEvent.error(avatar)
    expect(container.querySelector('.friend-avatar img')).toBeNull()

    version = 'v2'
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    expect(await screen.findByRole('img', { name: '自定义伙伴的胖哒头像' })).toHaveAttribute('src', '/api/v1/friends/friend-custom/avatar?v=v2')
  })
})
