import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { DEFAULT_CHARACTER_ASSETS } from './domain/encouragements'
import { pickPracticeAdventureEvent } from './domain/practiceAdventure'
import { API_BASE } from './lib/api/client'
import { resetServerAssetTasksForTest } from './lib/assets/serverTasks'
import { clearLocalData } from './lib/db'
import { seedExampleScoreForTest } from './test/seedScore'
import { mockApiFetch, setMockAuthUser } from './test/mockAuth'

async function openPractice(username: 'test' | 'ken') {
  setMockAuthUser({
    username,
    displayName: username === 'ken' ? 'Ken（演示）' : '测试学员',
    roles: ['learner'],
    learnerProfile: { dailyGoalMinutes: 20, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00.000Z' },
    password: username === 'ken' ? '123456' : 'test',
  })
  beginSession(username)
  await seedExampleScoreForTest()
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
  await user.click(screen.getAllByRole('button', { name: '练习' })[0])
  await screen.findByRole('heading', { name: '看着谱，练起来' })
  return user
}

describe('所有学员的游戏化练习冒险', () => {
  beforeEach(async () => {
    await clearLocalData()
    resetServerAssetTasksForTest()
  })

  afterEach(() => {
    resetServerAssetTasksForTest()
    cleanup()
    vi.useRealTimers()
  })

  it.each(['test', 'ken'] as const)('%s 进入练习页能看到自己的练习冒险', async (username) => {
    await openPractice(username)
    const adventure = await screen.findByRole('region', { name: '练习冒险' })
    expect(within(adventure).getByText('今日冒险')).toBeInTheDocument()
    expect(within(adventure).getByText(/点击开始计时/)).toBeInTheDocument()
    expect(within(adventure).getByLabelText('冒险进度 0%')).toBeInTheDocument()
    expect(adventure.querySelector('.practice-adventure-character')).toHaveAttribute(
      'src',
      username === 'ken'
        ? '/api/v1/private-assets/avatar-yiyi-queen-20260907.webp'
        : expect.stringContaining('avatar-default-pangda'),
    )
  })

  it.each(['test', 'ken'] as const)('%s 点击开始后冒险进入运行状态且计时推进', async (username) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = await openPractice(username)
    const adventure = await screen.findByRole('region', { name: '练习冒险' })

    await user.click(screen.getByRole('button', { name: '开始计时' }))
    expect(adventure).toHaveClass('is-running')
    expect(within(adventure).queryByText(/点击开始计时/)).toBeNull()

    await vi.advanceTimersByTimeAsync(1100)
    expect(await screen.findByText('00:01')).toBeInTheDocument()
    expect(within(adventure).getByLabelText(/冒险进度 \d+%/)).toBeInTheDocument()
  })

  it('进度轨道展示 12 个带事件提示的冒险节点', async () => {
    await openPractice('test')
    const adventure = await screen.findByRole('region', { name: '练习冒险' })
    const nodes = [...adventure.querySelectorAll<HTMLElement>('.practice-adventure-node')]

    expect(nodes).toHaveLength(12)
    expect(nodes[0]).toHaveClass('is-current')
    expect(nodes.every((node) => Boolean(node.getAttribute('title')))).toBe(true)
    expect(new Set(nodes.map((node) => node.getAttribute('title'))).size).toBe(12)
  })

  it('未就绪冒险素材只保留逻辑键，图片安全使用角色回退', async () => {
    await openPractice('test')
    const adventure = await screen.findByRole('region', { name: '练习冒险' })
    const image = adventure.querySelector<HTMLImageElement>('.practice-adventure-character')

    expect(adventure).toHaveAttribute('data-adventure-asset-key', expect.stringContaining('practice-adventure/'))
    expect(image).toHaveAttribute('src', expect.not.stringContaining('practice-adventure/'))
  })

  it.each(['test', 'ken'] as const)('%s 的彩虹桥暂停/运行态保留宽幅场景，当前主角在图下陪练说明区', async (username) => {
    const sessionId = Array.from({ length: 100 }, (_, index) => `rainbow-scene-${index}`)
      .find((seed) => pickPracticeAdventureEvent(seed, 0).id === 'rainbow-bridge')!
    expect(sessionId).toBeTruthy()
    const now = Date.now()
    localStorage.setItem(`tingxian-practice-timer:${username}:seeded-example-score-key`, JSON.stringify({
      sessionId, userId: username, scoreKey: 'seeded-example-score-key',
      startedAt: new Date(now - 20_000).toISOString(), elapsedSeconds: 20,
      running: false, paused: true, saved: false, lastActiveAtMs: now,
    }))
    const user = await openPractice(username)
    const region = await screen.findByRole('region', { name: '练习冒险' })
    const scene = region.querySelector('.practice-adventure-scene')!
    const image = region.querySelector<HTMLImageElement>('.practice-adventure-copy .practice-adventure-character')!
    const source = image.getAttribute('src')

    expect(region).toHaveClass('practice-adventure-rainbow')
    expect(region).toHaveAttribute('data-adventure-event', 'rainbow-bridge')
    expect(region).toHaveAttribute('data-adventure-asset-key', expect.stringMatching(/^practice-adventure\/[^/]+\/rainbow-bridge$/))
    expect(scene).toHaveAttribute('aria-hidden', 'true')
    expect(scene.querySelector('.practice-adventure-encounter')?.tagName).toBe('SPAN')
    /* 图内仅保留独立风景，当前角色放在图下说明区。 */
    const imgs = scene.querySelectorAll('img')
    expect(imgs).toHaveLength(1)
    expect(scene.querySelector<HTMLImageElement>('.practice-adventure-scene-art')?.getAttribute('src'))
      .toContain('practice-adventure-scene-rainbow-bridge-20261003')
    expect(scene.querySelector('.practice-adventure-copy')).toBeNull()
    expect(scene.querySelector('.practice-adventure-progress')).toBeNull()
    expect(source).not.toContain('practice-adventure/')
    expect(source).toEqual(username === 'ken'
      ? '/api/v1/private-assets/avatar-yiyi-queen-20260907.webp'
      : expect.stringContaining('avatar-default-pangda'))

    await user.click(screen.getByRole('button', { name: '继续' }))
    expect(region).toHaveClass('is-running')
    expect(within(region).getByText('彩虹桥已亮起')).toBeInTheDocument()
    expect(within(region).getByText('沿着发光的节拍，前往下一站。')).toBeInTheDocument()
    expect(image).toHaveAttribute('src', source)
    await user.click(screen.getByRole('button', { name: '暂停' }))
    expect(region).not.toHaveClass('is-running')
    expect(image).toHaveAttribute('src', source)
  })

  it('没有本地世界快照时仍使用服务端当前主角的已成功动作图', async () => {
    localStorage.removeItem('tingxian-accounts')
    const characterId = 'server-char'
    const reactionVariant = pickPracticeAdventureEvent(`${characterId}:ready`, 0).reactionVariant
    const requested: string[] = []
    mockApiFetch((path, method) => {
      requested.push(`${method} ${path}`)
      if (path === `${API_BASE}/presentation` && method === 'GET') {
        return new Response(JSON.stringify({
          roster: {
            userId: 'mock-test', activeProtagonistId: characterId, activeCompanionIds: [],
            candidateCharacterIds: [], customCharacterIds: [characterId], maxCustomCharacters: 6,
            maxActiveCharacters: 6, updatedAt: '2026-09-20T00:00:00.000Z',
          },
          activeProtagonist: {
            id: characterId, userId: 'mock-test', source: 'custom', name: '果果', role: 'protagonist',
            personality: '勇敢', speciesOrType: '小熊', clothing: '练琴服', colorPalette: [], favoriteElements: [],
            promptStatus: 'queued', assetVersion: 'v1', status: 'ready', reactionAssetIds: [],
            stageStatus: 'protagonist', createdAt: '2026-09-20T00:00:00.000Z', updatedAt: '2026-09-20T00:00:00.000Z',
          },
          activeCompanions: [], candidateCharacters: [], selectedScene: null,
          approvedAsset: { characterId, assetId: 'base-task', version: 'v1', assetPath: 'test/base.jpg', assetUrl: '/media/test/base.jpg' },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (path === `${API_BASE}/world/assets/tasks` && method === 'GET') {
        return new Response(JSON.stringify({ tasks: [{
          id: 'reaction-task', worldId: 'character-roster', characterId,
          generationVersion: 'v1', kind: 'avatar-reaction', variant: reactionVariant,
          status: 'succeeded', assetPath: 'test/reaction.webp', createdAt: '2026-09-20T00:00:00.000Z',
        }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return undefined
    })

    await openPractice('test')
    await expect.poll(() => requested.filter((entry) => entry === `GET ${API_BASE}/presentation`).length).toBeGreaterThan(0)
    await expect.poll(() => requested.filter((entry) => entry === `GET ${API_BASE}/world/assets/tasks`).length).toBeGreaterThan(0)
    await expect.poll(() => document.querySelector('.duo-nav-avatar-meta b')?.textContent).toBe('果果')
    await expect.poll(() => document.querySelector<HTMLImageElement>('.practice-adventure-character')?.getAttribute('src'))
      .toBe('/media/test/reaction.webp')
  })

  it('动作图丢失时立即回退到当前主角已确认素材', async () => {
    localStorage.removeItem('tingxian-accounts')
    const characterId = 'server-char-fallback'
    const reactionVariant = pickPracticeAdventureEvent(`${characterId}:ready`, 0).reactionVariant
    const requested: string[] = []
    mockApiFetch((path, method) => {
      requested.push(`${method} ${path}`)
      if (path === `${API_BASE}/presentation` && method === 'GET') {
        return new Response(JSON.stringify({
          roster: { userId: 'mock-test', activeProtagonistId: characterId, activeCompanionIds: [], candidateCharacterIds: [], customCharacterIds: [characterId], maxCustomCharacters: 6, maxActiveCharacters: 6, updatedAt: '2026-09-20T00:00:00.000Z' },
          activeProtagonist: { id: characterId, userId: 'mock-test', source: 'custom', name: '果果', role: 'protagonist', personality: '勇敢', speciesOrType: '小熊', clothing: '练琴服', colorPalette: [], favoriteElements: [], promptStatus: 'confirmed', assetVersion: 'v1', status: 'ready', reactionAssetIds: [], stageStatus: 'protagonist', createdAt: '2026-09-20T00:00:00.000Z', updatedAt: '2026-09-20T00:00:00.000Z' },
          activeCompanions: [], candidateCharacters: [], selectedScene: null,
          approvedAsset: { characterId, assetId: 'base-task', version: 'v1', assetPath: 'test/base.webp', assetUrl: '/media/test/base.webp' },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (path === `${API_BASE}/world/assets/tasks` && method === 'GET') {
        return new Response(JSON.stringify({ tasks: [{ id: 'reaction-task', worldId: 'character-roster', characterId, generationVersion: 'v1', kind: 'avatar-reaction', variant: reactionVariant, status: 'succeeded', assetPath: 'test/reaction.webp', createdAt: '2026-09-20T00:00:00.000Z' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return undefined
    })

    await openPractice('test')
    const region = await screen.findByRole('region', { name: '练习冒险' })
    const image = () => region.querySelector<HTMLImageElement>('.practice-adventure-character')
    // The shared asset-task store is intentionally hydrated asynchronously
    // after the app shell mounts. Wait for the scoped request before asserting
    // the generated reaction; otherwise the initial approved avatar fallback
    // is a valid (but transient) render and makes this test race.
    await expect.poll(() => requested.filter((entry) => entry === `GET ${API_BASE}/world/assets/tasks`).length).toBeGreaterThan(0)
    await expect.poll(() => image()?.getAttribute('src')).toBe('/media/test/reaction.webp')
    fireEvent.error(image() as HTMLImageElement)
    await expect.poll(() => image()?.getAttribute('src')).toBe('/media/test/base.webp')
  })

  it('练习计时推进冒险节点时触发主角反应彩蛋,台词带主角名并自动收起', async () => {
    // 前面用例可能留下运行中的计时会话(localStorage 不清),先清掉保证从「开始计时」起步
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('tingxian-practice-timer:')) localStorage.removeItem(key)
    }
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = await openPractice('test')
    const adventure = await screen.findByRole('region', { name: '练习冒险' })
    // 反应触发时角色 img 按 key 原地重挂载,必须每次现查,不能缓存旧节点
    const character = () => adventure.querySelector('.practice-adventure-character')!

    await user.click(screen.getByRole('button', { name: '开始计时' }))
    expect(adventure).toHaveClass('is-running')
    expect(adventure.querySelectorAll('.practice-adventure-node')[0]).toHaveClass('is-current')
    expect(within(adventure).queryByRole('status')).toBeNull()
    // sessionElapsedSeconds 按墙钟重建时长，只推进一次刷新 interval 到第 2 个节点。
    vi.setSystemTime(Date.now() + 101_500)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(adventure.querySelectorAll('.practice-adventure-node')[0]).toHaveClass('is-passed')
    expect(adventure.querySelectorAll('.practice-adventure-node')[1]).toHaveClass('is-current')
    const reaction = await within(adventure).findByRole('status')
    const line = reaction.textContent ?? ''
    expect(line).toContain('胖哒')
    expect(line.length).toBeGreaterThanOrEqual(8)
    expect(line.length).toBeLessThanOrEqual(20)
    expect(character().className).toMatch(/stage-react-/)
    expect(character()).toHaveAttribute('data-practice-reaction', expect.stringMatching(/^reaction-/))
    // 默认主角胖哒:官方动作图已生成就用动作图,否则诚实回退静态立绘(不伪造素材)
    expect(character().getAttribute('src')).toMatch(/avatar-(?:reaction|default)-pangda/)
    // 动画时长(1800–3000ms)结束后自动收起,回静态与节点循环动画
    await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
    expect(within(adventure).queryByRole('status')).toBeNull()
    expect(character().className).not.toMatch(/stage-react-/)
  })

  it('自定义主角(一一女王)练习反应素材未就绪时诚实回退静态立绘+台词', async () => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('tingxian-practice-timer:')) localStorage.removeItem(key)
    }
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = await openPractice('ken')
    const adventure = await screen.findByRole('region', { name: '练习冒险' })
    const character = () => adventure.querySelector('.practice-adventure-character')!

    await user.click(screen.getByRole('button', { name: '开始计时' }))
    expect(adventure).toHaveClass('is-running')
    expect(adventure.querySelectorAll('.practice-adventure-node')[0]).toHaveClass('is-current')
    expect(within(adventure).queryByRole('status')).toBeNull()
    vi.setSystemTime(Date.now() + 101_500)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(adventure.querySelectorAll('.practice-adventure-node')[0]).toHaveClass('is-passed')
    expect(adventure.querySelectorAll('.practice-adventure-node')[1]).toHaveClass('is-current')
    const reaction = await within(adventure).findByRole('status')
    const line = reaction.textContent ?? ''
    expect(line).toContain('一一女王')
    expect(line.length).toBeGreaterThanOrEqual(8)
    expect(line.length).toBeLessThanOrEqual(20)
    // mock 环境没有一一女王已批准的 avatar-reaction 素材:只能用她的静态立绘
    expect(character().getAttribute('src')).toContain('avatar-yiyi-queen')
    expect(character().getAttribute('src')).not.toContain('avatar-reaction-')
    await act(async () => { await vi.advanceTimersByTimeAsync(3_200) })
    expect(within(adventure).queryByRole('status')).toBeNull()
    expect(character().className).not.toMatch(/stage-react-/)
    expect(character().getAttribute('src')).toContain('avatar-yiyi-queen')
    expect(character().getAttribute('src')).not.toContain('avatar-reaction-')
  })

  it.each(Object.entries(DEFAULT_CHARACTER_ASSETS))('默认主角 %s 在冒险中使用自己的发布素材', async (templateId, expectedAsset) => {
    localStorage.removeItem('tingxian-accounts')
    mockApiFetch((path, method) => {
      if (path === `${API_BASE}/presentation` && method === 'GET') {
        return new Response(JSON.stringify({
          roster: { userId: 'mock-test', activeProtagonistId: `mock-test|default|${templateId}`, activeCompanionIds: [], candidateCharacterIds: [], customCharacterIds: [], maxCustomCharacters: 6, maxActiveCharacters: 6, updatedAt: '2026-09-20T00:00:00.000Z' },
          activeProtagonist: { id: `mock-test|default|${templateId}`, userId: 'mock-test', source: 'default', templateId, name: templateId, role: 'protagonist', personality: '默认伙伴', speciesOrType: '默认角色', clothing: '默认服装', colorPalette: [], favoriteElements: [], promptStatus: 'confirmed', assetVersion: 'v1', status: 'fallback', reactionAssetIds: [], stageStatus: 'protagonist', createdAt: '2026-09-20T00:00:00.000Z', updatedAt: '2026-09-20T00:00:00.000Z' },
          activeCompanions: [], candidateCharacters: [], selectedScene: null, approvedAsset: null,
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (path === `${API_BASE}/world/assets/tasks` && method === 'GET') {
        return new Response(JSON.stringify({ tasks: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return undefined
    })

    await openPractice('test')
    await expect.poll(() => document.querySelector<HTMLImageElement>('.practice-adventure-character')?.getAttribute('src'))
      .toBe(expectedAsset)
  })

})
