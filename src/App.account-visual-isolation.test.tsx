import React from 'react'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { beginSession, updateAccount } from './domain/accounts'
import { buildPersonalWorldProfile } from './domain/world'
import { clearLocalData, putRecord } from './lib/db'
import type { GeneratedAsset } from './domain/assets'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, setMockAuthUser } from './test/mockAuth'
import { seedExampleScoreForTest } from './test/seedScore'
import { accountStoryContext, useMyAssets, usePresentation, useSquadCharacters } from './views/shared'

const defaultPresentation = {
  roster: {
    userId: 'mock-test',
    activeProtagonistId: 'pangda',
    activeCompanionIds: ['momo'],
    candidateCharacterIds: ['lili', 'aju', 'ameng', 'qiqi'],
    customCharacterIds: [],
    maxCustomCharacters: 6,
    maxActiveCharacters: 6,
    updatedAt: '2026-09-18T00:00:00.000Z',
  },
  activeProtagonist: {
    id: 'pangda', userId: 'mock-test', source: 'default', templateId: 'pangda',
    name: '胖哒', role: 'protagonist', personality: '暖心鼓励队长', speciesOrType: '胖熊猫',
    clothing: '黄卫衣', colorPalette: ['#f6c343'], favoriteElements: ['吉他'],
    promptStatus: 'confirmed', assetVersion: 'v1', status: 'fallback', reactionAssetIds: [], stageStatus: 'protagonist',
    createdAt: '2026-09-18T00:00:00.000Z', updatedAt: '2026-09-18T00:00:00.000Z',
  },
  activeCompanions: [],
  candidateCharacters: [],
  selectedScene: null,
  approvedAsset: null,
}

const kenPresentation = {
  ...defaultPresentation,
  roster: {
    ...defaultPresentation.roster,
    userId: 'mock-ken',
    activeProtagonistId: 'mock-ken|legacy|yiyi-queen',
    candidateCharacterIds: ['mock-ken|default|pangda'],
  },
  activeProtagonist: {
    ...defaultPresentation.activeProtagonist,
    id: 'mock-ken|legacy|yiyi-queen',
    userId: 'mock-ken',
    source: 'legacy' as const,
    templateId: 'yiyi-queen',
    name: '一一女王',
    personality: '勇敢温柔的魔法女王',
  },
}

function PresentationSwitchHarness() {
  const presentation = usePresentation()
  const squad = useSquadCharacters({} as never)
  return <output data-testid="presentation-switch-state">{presentation?.activeProtagonist?.name ?? '无主角'}|{squad[0]?.name ?? '无小队'}</output>
}

function AssetsSwitchHarness() {
  const assets = useMyAssets()
  return <output data-testid="assets-switch-state">{assets.map((asset) => asset.assetUrl ?? asset.id).join('|')}</output>
}

function SquadAssetHarness() {
  const squad = useSquadCharacters({} as never)
  return <output data-testid="squad-asset-state" data-character-id={squad[0]?.id}>{squad[0]?.asset ?? ''}</output>
}

describe('普通账号与 Ken 的首页/练习视觉隔离', () => {
  beforeEach(async () => {
    globalThis.localStorage?.removeItem('tingxian-accounts')
    await clearLocalData()
    const server = createMockPracticeServer()
    mockApiFetch(async (path, method, body, init) => {
      if (path === '/api/v1/presentation' && method === 'GET') {
        const username = globalThis.sessionStorage?.getItem('tingxian-auth')
        return username === 'test'
          ? new Response(JSON.stringify(defaultPresentation), { status: 200, headers: { 'content-type': 'application/json' } })
          : new Response(JSON.stringify({ roster: null, activeProtagonist: null, activeCompanions: [], candidateCharacters: [], selectedScene: null, approvedAsset: null }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return server.handler(path, method, body, init)
    })
    setMockAuthUser({ username: 'test', displayName: '测试学员', roles: ['learner'], learnerProfile: { dailyGoalMinutes: 20, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00.000Z' } })
    beginSession('test')
    await seedExampleScoreForTest()
  })

  afterEach(() => cleanup())

  it('练习 Hero 使用默认胖哒，不出现 Ken 旧角色素材', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByRole('heading', { name: '看着谱，练起来' })

    const hero = screen.getByRole('heading', { name: '看着谱，练起来' }).closest('section')!
    const sources = [...hero.querySelectorAll('img')].map((image) => image.getAttribute('src') ?? '')
    expect(sources.some((src) => src.includes('avatar-default-pangda'))).toBe(true)
    expect(sources.some((src) => src.includes('avatar-rainbow-kitty') || src.includes('avatar-yiyi-guitar'))).toBe(false)
  })

  it('presentation 不可用时首页展示胖哒兜底，不泄漏 Ken 旧角色素材', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(async (path, method, body, init) => {
      if (path === '/api/v1/presentation' && method === 'GET') {
        return new Response(JSON.stringify({ error: 'presentation unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } })
      }
      return server.handler(path, method, body, init)
    })

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    const stage = document.querySelector('.sd-stage-avatar')
    expect(stage).not.toBeNull()
    const src = stage?.getAttribute('src') ?? ''
    /* jsdom cannot decode/cut out the image, so the hero must stay hidden
       instead of flashing an opaque or cross-account character frame. */
    expect(stage).toHaveAttribute('data-cutout-pending', 'true')
    expect(src).toMatch(/^data:image\/gif/)
    expect(src).not.toMatch(/avatar-(?:yiyi|rainbow-kitty|yiyi-guitar)/)
  })

  it('普通账号首页、奖杯页与积分奖励展示台均不使用 Ken 私人城堡与故事资产', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    /* 2026-10-19 口径变更：默认账号首页 hero 现在渲染**自己的**默认 IP 场景
       （此前是奶油平底、不下载任何场景图，用户反馈「首页图的背景还没了」）。
       隔离要求不变：只能使用公开默认场景素材，绝不允许出现 Ken 的私有世界资产。 */
    const stage = document.querySelector<HTMLImageElement>('.sd-stage-bg')
    expect(stage).not.toBeNull()
    const stageSrc = stage?.getAttribute('src') ?? ''
    expect(stageSrc).toContain('scene-musicroom-desktop-20261108.webp')
    expect(stageSrc).not.toContain('account-cover-crystal-castle')
    expect(stageSrc).not.toContain('private-assets')
    expect(stageSrc).not.toMatch(/avatar-(?:yiyi|rainbow-kitty|yiyi-guitar)/)

    // v8 积分与奖励页展示台同样只使用默认琴房场景，不泄露 Ken 水晶城堡
    await user.click(screen.getAllByRole('button', { name: '奖励' })[0])
    await screen.findByRole('region', { name: '我的专属展示台与积分' })
    const shopStageBg = document.querySelector<HTMLImageElement>('.shp-stage-card .sd-stage-bg')?.getAttribute('src') ?? ''
    expect(shopStageBg).toContain('scene-musicroom-desktop-20261108.webp')
    expect(shopStageBg).not.toContain('account-cover-crystal-castle')
    expect(shopStageBg).not.toContain('private-assets')

    // v8 排行与奖杯页已移除故事章节横幅，且不包含任何 Ken 私有图片
    await user.click(screen.getAllByRole('button', { name: '奖杯' })[0])
    await screen.findByRole('heading', { name: '排行与奖杯' })
    expect(document.querySelector('.gw-story-art')).toBeNull()
    const growthImgs = [...document.querySelectorAll<HTMLImageElement>('.view-growth img')].map((img) => img.getAttribute('src') ?? '')
    expect(growthImgs.some((src) => /private-assets|crystal-castle|avatar-(?:yiyi|rainbow-kitty)/.test(src))).toBe(false)
  })

  it('普通账号上传曲谱页不使用 Ken 的上传 hero', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click((await screen.findAllByRole('button', { name: /上传新曲谱/ }))[0])

    const hero = await screen.findByRole('heading', { name: '拍下你的曲谱' })
    const source = hero.closest('section')?.querySelector<HTMLImageElement>('.txp-hero-art img')?.getAttribute('src') ?? ''
    expect(source).toContain('avatar-default-pangda')
    expect(source).not.toMatch(/upload-hero-yiyi|avatar-yiyi|avatar-(?:little-cloud|rainbow-kitty|phantom-kitty)/)
  })

  it('普通账号日历和视频页不使用 Ken 的私有插画', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click(await screen.findByRole('button', { name: /练习记录/ }))
    await screen.findByRole('heading', { name: /每一个练过琴的日子/ })

    const calendarSources = [...document.querySelectorAll<HTMLImageElement>('.view-calendar img')].map((image) => image.getAttribute('src') ?? '')
    expect(calendarSources.some((source) => source.includes('avatar-default-pangda'))).toBe(true)
    expect(calendarSources.some((source) => source.includes('avatar-little-cloud') || source.includes('avatar-yiyi-guitar'))).toBe(false)

    await user.click(screen.getAllByRole('button', { name: '首页' })[0])
    await user.click(await screen.findByRole('button', { name: '练习' }))
    await user.click(await screen.findByRole('button', { name: /上传弹奏视频/ }))
    await screen.findByRole('heading', { name: /上传一段弹奏视频/ })
    const videoSources = [...document.querySelectorAll<HTMLImageElement>('.view-video img')].map((image) => image.getAttribute('src') ?? '')
    expect(videoSources.some((source) => source.includes('avatar-default-aju'))).toBe(true)
    expect(videoSources.some((source) => source.includes('avatar-little-cloud') || source.includes('avatar-rainbow-kitty') || source.includes('avatar-phantom-kitty') || source.includes('avatar-yiyi'))).toBe(false)
  })

  it('普通账号带有旧 magic-queen 标记时仍只显示默认六角色', async () => {
    const world = buildPersonalWorldProfile({
      userId: 'test',
      themeId: 'custom-world',
      themeName: '我的音乐世界',
      favoriteElements: ['音乐'],
      protagonistName: '胖哒',
      protagonistPersonality: '暖心鼓励队长',
      companions: [],
      now: '2026-09-18T00:00:00.000Z',
    })
    updateAccount('test', (account) => ({
      ...account,
      profile: {
        childName: '测试学员', favorites: '', storyPackId: 'magic-queen', storyline: '默认小队故事',
        goal: { weeklySessions: 5, dailyMinutes: 20 }, onboarded: true, world: { ...world, status: 'ready' },
      },
    }))
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(accountStoryContext().storyPackId).toBe('default-six')
    expect(screen.queryAllByText(/彩虹小猫|幻影小猫|小云云|乱糟糟|一一女王/)).toHaveLength(0)
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await screen.findByRole('heading', { name: '我的个人主页与设置' })

    expect(screen.queryAllByText(/彩虹小猫|幻影小猫|小云云|乱糟糟|一一女王/)).toHaveLength(0)
    const sources = [...document.querySelectorAll<HTMLImageElement>('.view-settings img')].map((image) => image.getAttribute('src') ?? '')
    expect(sources.some((source) => source.includes('avatar-default-pangda'))).toBe(true)
    expect(sources.some((source) => /avatar-(?:yiyi|little-cloud|rainbow-kitty|phantom-kitty)|stage-crystal-castle/.test(source))).toBe(false)
  })

  it('普通账号积分与奖励页舞台背景切换不展示 Ken 私人角色目录与水晶城堡', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '奖励' })[0])
    await screen.findByRole('region', { name: '我的专属展示台与积分' })
    expect(screen.getByRole('button', { name: '更换形象' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '舞台背景切换' }))

    const bgDrawer = screen.getByRole('region', { name: '舞台背景选择' })
    expect(screen.queryByRole('region', { name: '主角换装列表' })).toBeNull()
    expect(within(bgDrawer).queryByText(/一一女王|水晶王子|彩虹小猫|幻影小猫|小云云|乱糟糟/)).toBeNull()
    expect(within(bgDrawer).queryByRole('button', { name: '选择舞台背景水晶城堡' })).toBeNull()
    expect(within(bgDrawer).getByRole('button', { name: '选择舞台背景太空' })).toBeInTheDocument()
    expect(within(bgDrawer).getByRole('button', { name: '选择舞台背景琴房' })).toBeInTheDocument()
  })

  it('积分与奖励页展示台为默认账号和 Ken 渲染各自隔离的舞台场景与主角', async () => {
    const openShopShowcase = async (direct = false) => {
      if (direct) window.history.replaceState(null, '', '#shop')
      const user = userEvent.setup()
      render(<App />)
      if (!direct) {
        await screen.findByRole('heading', { name: '每天，听见一点进步' })
        await user.click(screen.getAllByRole('button', { name: '奖励' })[0])
      }
      await screen.findByRole('region', { name: '我的专属展示台与积分' })
      return {
        bgSrc: document.querySelector<HTMLImageElement>('.shp-stage-card .sd-stage-bg')?.getAttribute('src') ?? '',
        avatarSrc: document.querySelector<HTMLImageElement>('.shp-stage-card [data-stage-protagonist]')?.getAttribute('src') ?? '',
      }
    }

    const defaultShowcase = await openShopShowcase()
    expect(defaultShowcase.bgSrc).toContain('scene-musicroom-desktop-20261108.webp')
    expect(defaultShowcase.bgSrc).not.toContain('crystal-castle')
    expect(defaultShowcase.avatarSrc).not.toContain('private-assets')

    cleanup()
    await clearLocalData()
    setMockAuthUser({ username: 'ken', displayName: 'Ken（演示）', roles: ['learner', 'admin'], learnerProfile: { dailyGoalMinutes: 30, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-08-30T00:00:00.000Z' } })
    beginSession('ken')
    await seedExampleScoreForTest()
    window.history.replaceState(null, '', '#home')

    const kenShowcase = await openShopShowcase(true)
    expect(kenShowcase.bgSrc).toContain('account-cover-crystal-castle-20261001.png')
    expect(kenShowcase.avatarSrc).toBe('/api/v1/private-assets/avatar-yiyi-queen-20260907.webp')
  })

  it('旧账号 presentation 仍在请求时切换账号不会串角色', async () => {
    const calls: string[] = []
    const resolvers = new Map<string, (response: Response) => void>()
    mockApiFetch((path, method) => {
      if (path === '/api/v1/presentation' && method === 'GET') {
        const username = globalThis.sessionStorage?.getItem('tingxian-auth') ?? 'guest'
        calls.push(username)
        return new Promise<Response>((resolve) => { resolvers.set(username, resolve) })
      }
      return undefined
    })

    const view = render(<PresentationSwitchHarness />)
    await waitFor(() => expect(calls).toContain('test'))
    await act(async () => {
      window.sessionStorage.setItem('tingxian-auth', 'ken')
      view.rerender(<PresentationSwitchHarness />)
      await Promise.resolve()
    })
    const requestedKen = calls.includes('ken')
    await act(async () => {
      resolvers.get('test')?.(new Response(JSON.stringify(defaultPresentation), { status: 200, headers: { 'content-type': 'application/json' } }))
      resolvers.get('ken')?.(new Response(JSON.stringify(kenPresentation), { status: 200, headers: { 'content-type': 'application/json' } }))
      await Promise.resolve()
    })

    expect(requestedKen).toBe(true)
    await waitFor(() => expect(screen.getByTestId('presentation-switch-state')).toHaveTextContent('一一女王|一一女王'))
  })

  it('Ken 首页只展示原型的女王小队，不把六默认候选角色带上台', async () => {
    cleanup()
    await clearLocalData()
    mockApiFetch(async (path, method, body, init) => {
      if (path === '/api/v1/presentation' && method === 'GET') {
        return new Response(JSON.stringify({
          ...kenPresentation,
          activeCompanions: [
            { ...defaultPresentation.activeProtagonist, id: 'mock-ken|legacy|rainbow-kitty', source: 'legacy', templateId: 'rainbow-kitty', name: '彩虹小猫', stageStatus: 'companion' },
            { ...defaultPresentation.activeProtagonist, id: 'mock-ken|legacy|phantom-kitty', source: 'legacy', templateId: 'phantom-kitty', name: '幻影小猫', stageStatus: 'companion' },
            { ...defaultPresentation.activeProtagonist, id: 'mock-ken|legacy|little-cloud', source: 'legacy', templateId: 'little-cloud', name: '小云云', stageStatus: 'companion' },
            { ...defaultPresentation.activeProtagonist, id: 'mock-ken|legacy|messy-cloud', source: 'legacy', templateId: 'messy-cloud', name: '乱糟糟', stageStatus: 'companion' },
          ],
          candidateCharacters: [{ ...defaultPresentation.activeProtagonist, id: 'mock-ken|default|pangda', templateId: 'pangda', name: '胖哒', stageStatus: 'candidate' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return undefined
    })
    setMockAuthUser({ username: 'ken', displayName: 'Ken（演示）', roles: ['learner', 'admin'], learnerProfile: { dailyGoalMinutes: 30, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-08-30T00:00:00.000Z' } })
    beginSession('ken')
    await seedExampleScoreForTest()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(screen.queryByText('胖哒')).toBeNull()
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await screen.findByRole('heading', { name: '我的个人主页与设置' })
    await waitFor(() => expect(screen.getByRole('region', { name: /我的陪练小队/ })).toHaveTextContent('乱糟糟'))
    const squad = screen.getByRole('region', { name: /我的陪练小队/ })
    expect(squad).toHaveTextContent('一一女王')
    expect(squad).toHaveTextContent('彩虹小猫')
    expect(squad).toHaveTextContent('幻影小猫')
    expect(squad).toHaveTextContent('小云云')
    expect(squad).toHaveTextContent('乱糟糟')
    expect(squad).not.toHaveTextContent('胖哒')
  })

  it('异步加载素材时切换账号不会短暂展示旧账号动作素材', async () => {
    const makeAsset = (id: string, userId: string, assetUrl: string): GeneratedAsset => ({
      id, userId, worldId: `world-${userId}`, kind: 'avatar-reaction', variant: 'wave', status: 'ready', assetUrl,
      sourcePromptHash: id, generationVersion: 'v1', retryCount: 0,
      createdAt: '2026-09-18T00:00:00.000Z', updatedAt: '2026-09-18T00:00:00.000Z',
    })
    await putRecord('assets', makeAsset('reaction-test', 'test', '/media/test-reaction.png'))
    const view = render(<AssetsSwitchHarness />)
    await waitFor(() => expect(screen.getByTestId('assets-switch-state')).toHaveTextContent('/media/test-reaction.png'))

    beginSession('ken')
    await putRecord('assets', makeAsset('reaction-ken', 'ken', '/media/ken-reaction.png'))
    view.rerender(<AssetsSwitchHarness />)
    await waitFor(() => expect(screen.getByTestId('assets-switch-state')).toHaveTextContent('/media/ken-reaction.png'))
    expect(screen.getByTestId('assets-switch-state')).not.toHaveTextContent('/media/test-reaction.png')
  })

  it('自定义世界在 presentation 返回前也不展示 Ken 私有角色，返回后尊重已确认素材', async () => {
    const world = buildPersonalWorldProfile({
      userId: 'test', themeId: 'custom-world', themeName: '我的音乐世界',
      favoriteElements: ['音乐'], protagonistName: '我的角色', protagonistPersonality: '热爱音乐',
      companions: [], now: '2026-09-18T00:00:00.000Z',
    })
    updateAccount('test', (account) => ({
      ...account,
      profile: {
        childName: '测试学员', favorites: '', storyPackId: 'custom-world', storyline: '',
        goal: { weeklySessions: 5, dailyMinutes: 20 }, onboarded: true, world,
      },
    }))
    const resolvers: Array<(response: Response) => void> = []
    mockApiFetch((path, method) => path === '/api/v1/presentation' && method === 'GET'
      ? new Promise<Response>((resolve) => { resolvers.push(resolve) })
      : undefined)

    render(<SquadAssetHarness />)
    expect(screen.getByTestId('squad-asset-state')).toHaveTextContent('character-placeholder-20260918.svg')
    expect(screen.getByTestId('squad-asset-state')).not.toHaveTextContent('avatar-yiyi')
    const approvedPresentation = {
      ...defaultPresentation,
      activeProtagonist: {
        ...defaultPresentation.activeProtagonist, id: world.protagonist.id, source: 'custom',
        templateId: undefined, name: world.protagonist.name,
        approvedAsset: { assetPath: 'test/approved-character.png', version: 'v1' },
      },
      approvedAsset: { assetPath: 'test/approved-character.png', version: 'v1' },
    }
    await act(async () => {
      for (const resolve of resolvers) resolve(new Response(JSON.stringify(approvedPresentation), { status: 200, headers: { 'content-type': 'application/json' } }))
    })
    await waitFor(() => expect(screen.getByTestId('squad-asset-state')).toHaveTextContent('/media/test/approved-character.png'))
  })

  it('学员小队不展示生成失败任务的 fallbackPath', async () => {
    const failedPresentation = {
      ...defaultPresentation,
      activeProtagonist: {
        ...defaultPresentation.activeProtagonist,
        generation: { status: 'failed' as const, fallbackPath: 'private/failed-character.png' },
      },
    }
    mockApiFetch(async (path, method, body, init) => {
      if (path === '/api/v1/presentation' && method === 'GET') {
        return new Response(JSON.stringify(failedPresentation), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return undefined
    })

    render(<SquadAssetHarness />)
    await waitFor(() => expect(screen.getByTestId('squad-asset-state')).toHaveAttribute('data-character-id', 'pangda'))
    expect(screen.getByTestId('squad-asset-state')).not.toHaveTextContent('/media/private/failed-character.png')
    expect(screen.getByTestId('squad-asset-state')).toHaveTextContent('avatar-default-pangda')
  })
})
