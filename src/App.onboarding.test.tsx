import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { beginSession, findAccount } from './domain/accounts'
import type { GeneratedAsset } from './domain/assets'
import { clearLocalData, getAllRecords } from './lib/db'
import { buildCharacterPromptPreview, type CharacterRoster, type CharacterView } from './lib/api/characters'
import { mockApiFetch } from './test/mockAuth'

type CharacterCall = { path: string; method: string; body: Record<string, unknown> }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function installOnboardingCharacterServer() {
  const characters: CharacterView[] = []
  const calls: CharacterCall[] = []
  const roster: CharacterRoster = {
    userId: 'mock-test',
    activeProtagonistId: 'mock-test|default|pangda',
    activeCompanionIds: [],
    candidateCharacterIds: [],
    customCharacterIds: [],
    maxCustomCharacters: 6,
    maxActiveCharacters: 6,
    updatedAt: '2026-09-20T00:00:00.000Z',
  }
  let draftCount = 0
  let placementFailuresRemaining = 0

  const syncStage = () => {
    for (const character of characters) {
      character.stageStatus = roster.activeProtagonistId === character.id
        ? 'protagonist'
        : roster.activeCompanionIds.includes(character.id) ? 'companion' : 'candidate'
      character.role = character.stageStatus === 'protagonist' ? 'protagonist' : 'companion'
    }
  }
  const byName = (name: string) => {
    const character = characters.find((item) => item.name === name)
    if (!character) throw new Error(`missing mock character: ${name}`)
    return character
  }

  mockApiFetch((path, method, body) => {
    if (!path.startsWith('/api/v1/characters')) return undefined
    calls.push({ path, method, body })

    if (path === '/api/v1/characters' && method === 'GET') {
      syncStage()
      return json({ characters, roster })
    }
    if (path === '/api/v1/characters/draft' && method === 'POST') {
      draftCount += 1
      const id = `onboarding-custom-${draftCount}`
      const input = {
        name: String(body.name ?? ''),
        speciesOrType: String(body.speciesOrType ?? ''),
        personality: String(body.personality ?? ''),
        clothing: String(body.clothing ?? ''),
        colorPalette: body.colorPalette as string[],
        favoriteElements: (body.favoriteElements as string[]) ?? [],
        extraRequest: String(body.extraRequest ?? ''),
      }
      const character: CharacterView = {
        id,
        userId: 'mock-test',
        source: 'custom',
        name: input.name,
        role: 'companion',
        personality: input.personality,
        speciesOrType: input.speciesOrType,
        clothing: input.clothing,
        colorPalette: input.colorPalette,
        favoriteElements: input.favoriteElements,
        customPrompt: buildCharacterPromptPreview(input),
        promptStatus: 'draft',
        assetVersion: 'v1',
        status: 'fallback',
        reactionAssetIds: [],
        stageStatus: 'candidate',
        createdAt: '2026-09-20T00:00:00.000Z',
        updatedAt: '2026-09-20T00:00:00.000Z',
      }
      characters.push(character)
      roster.customCharacterIds.push(id)
      roster.candidateCharacterIds.push(id)
      return json({ character }, 201)
    }

    const match = path.match(/^\/api\/v1\/characters\/([^/]+)\/(confirm-generation|regenerate|approve-asset|reject-asset|set-protagonist|set-companion)$/)
    const character = match ? characters.find((item) => item.id === match[1]) : undefined
    if (!match || !character) return json({ error: '角色不存在' }, 404)
    const action = match[2]
    if (action === 'confirm-generation' && method === 'POST') {
      character.customPrompt = String(body.prompt ?? character.customPrompt ?? '')
      character.promptStatus = 'queued'
      character.status = 'generating'
      character.generation = { status: 'queued' }
      return json({ character, taskId: `task-${character.id}` })
    }
    if (action === 'regenerate' && method === 'POST') {
      const version = Number(character.assetVersion.replace(/^v/, '')) || 1
      character.assetVersion = `v${version + 1}`
      character.status = 'generating'
      character.generation = { status: 'queued' }
      character.pendingAssetId = undefined
      character.pendingVersion = undefined
      character.pendingAsset = undefined
      return json({ character, taskId: `task-${character.id}-${character.assetVersion}` })
    }
    if (action === 'reject-asset' && method === 'POST') {
      character.pendingAssetId = undefined
      character.pendingVersion = undefined
      character.pendingAsset = undefined
      character.status = character.approvedAssetId ? 'ready' : 'fallback'
      return json({ character })
    }
    if (action === 'approve-asset' && method === 'POST') {
      if (!character.pendingAssetId || !character.pendingAsset) return json({ error: '现在没有待确认的新形象' }, 409)
      character.approvedAssetId = character.pendingAssetId
      character.approvedVersion = character.pendingVersion
      character.approvedAsset = character.pendingAsset
      character.pendingAssetId = undefined
      character.pendingVersion = undefined
      character.pendingAsset = undefined
      character.status = 'ready'
      return json({ character })
    }
    if (action === 'set-protagonist' && method === 'POST') {
      if (placementFailuresRemaining > 0) {
        placementFailuresRemaining -= 1
        return json({ error: '槽位服务暂时不可用' }, 503)
      }
      roster.activeProtagonistId = character.id
      roster.activeCompanionIds = roster.activeCompanionIds.filter((id) => id !== character.id)
      roster.candidateCharacterIds = roster.candidateCharacterIds.filter((id) => id !== character.id)
      syncStage()
      return json({ character, roster })
    }
    if (action === 'set-companion' && method === 'POST') {
      if (placementFailuresRemaining > 0) {
        placementFailuresRemaining -= 1
        return json({ error: '槽位服务暂时不可用' }, 503)
      }
      if (body.active !== false && !roster.activeCompanionIds.includes(character.id)) roster.activeCompanionIds.push(character.id)
      roster.candidateCharacterIds = roster.candidateCharacterIds.filter((id) => id !== character.id)
      syncStage()
      return json({ character, roster })
    }
    return json({ error: 'not found' }, 404)
  })

  return {
    calls,
    fail(name: string) {
      const character = byName(name)
      character.status = 'failed'
      character.generation = { status: 'failed', errorCode: 'provider-failed', fallbackPath: 'fallback/neutral-character.svg' }
    },
    succeed(name: string) {
      const character = byName(name)
      const assetPath = `mock-test/characters/${character.id}-${character.assetVersion}.webp`
      character.status = 'generating'
      character.generation = { status: 'succeeded', assetPath }
      character.pendingAssetId = `asset-${character.id}-${character.assetVersion}`
      character.pendingVersion = character.assetVersion
      character.pendingAsset = { status: 'succeeded', assetPath }
    },
    failNextPlacement() {
      placementFailuresRemaining += 1
    },
  }
}

async function reachCharacterStep(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('姓名或昵称'), '小琴')
  await user.click(screen.getByRole('button', { name: '下一步' }))
  await user.click(await screen.findByRole('button', { name: '下一步' }))
  await screen.findByRole('heading', { name: '创建角色' })
}

describe('四步引导(个性化世界档案)', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.removeItem('tingxian-auth')
    beginSession('test')
  })

  afterEach(() => cleanup())

  it('第一步使用原型的聊天式引导语，不重复同义副标题', async () => {
    render(<App />)

    await screen.findByRole('heading', { name: '认识你' })
    expect(screen.getByText('先和我聊聊你吧，让我们一起定制专属的音乐之旅～')).toBeInTheDocument()
    expect(screen.queryByText(/欢迎来到练吉他练琴王国/)).not.toBeInTheDocument()
    expect(screen.queryByText('让我们更了解你，为你定制专属的音乐之旅～')).not.toBeInTheDocument()
  })

  it('创建角色步骤沿用原型的专属小队表达', async () => {
    const user = userEvent.setup()
    render(<App />)

    await reachCharacterStep(user)
    expect(screen.getByText('和我一起，组建专属练琴小队吧～')).toBeInTheDocument()
    expect(screen.queryByText('给主角起个名字，再叫上几个好伙伴～')).not.toBeInTheDocument()
  })

  it('新账号走统一四步引导,生成的世界档案持久化且不出现 ken 专属角色', async () => {
    const characterServer = installOnboardingCharacterServer()
    const user = userEvent.setup()
    render(<App />)

    // 第一步:认识你
    await screen.findByRole('heading', { name: '认识你' })
    await user.type(screen.getByLabelText('姓名或昵称'), '小明')
    await user.click(screen.getByRole('button', { name: '7–9 岁' }))
    await user.click(screen.getByRole('button', { name: '正在学习和弦' }))
    await user.click(screen.getByRole('button', { name: '20 分钟' }))
    await user.click(screen.getByRole('button', { name: '下一步' }))

    // 第二步:选择世界(没有 ken 的魔法女王故事包)
    await screen.findByRole('heading', { name: '选择一个属于你的音乐世界' })
    expect(screen.queryByText('魔法女王与水晶王国')).toBeNull()
    expect(screen.queryByText('一一女王')).toBeNull()
    await user.click(screen.getByRole('button', { name: /星际旅行/ }))
    await user.click(screen.getByRole('button', { name: '太空' }))
    await user.click(screen.getByRole('button', { name: '下一步' }))

    // 第三步:创建角色
    await screen.findByRole('heading', { name: '创建角色' })
    const protagonistInput = screen.getByLabelText('主角名字')
    await user.clear(protagonistInput)
    await user.type(protagonistInput, '小明船长')
    await user.click(screen.getByRole('button', { name: '勇敢' }))
    await user.click(screen.getByRole('button', { name: '5 个' }))
    await user.type(screen.getByLabelText('伙伴1的名字'), '团团')
    await user.type(screen.getByLabelText('伙伴2的名字'), '豆豆')
    await user.type(screen.getByLabelText('伙伴3的名字'), '皮皮')
    await user.type(screen.getByLabelText('伙伴4的名字'), '星星')
    await user.type(screen.getByLabelText('伙伴5的名字'), '乐乐')
    expect(screen.getAllByLabelText(/的角色提示词$/)).toHaveLength(6)
    await user.click(screen.getByRole('button', { name: '确认提示词并生成' }))

    // 第四步:确认我的世界
    await screen.findByRole('heading', { name: '确认我的世界' })
    expect(screen.getAllByText('小明船长').length).toBeGreaterThan(0)
    expect(screen.getAllByText('星际旅行').length).toBeGreaterThan(0)
    expect(screen.getAllByText('团团').length).toBeGreaterThan(0)
    expect(screen.queryByText('彩虹小猫')).toBeNull()
    await user.click(screen.getByRole('button', { name: '进入我的世界' }))

    // 引导完成后:世界档案持久化;test 首次无谱自动进入结构化《欢乐颂》练习
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(await getAllRecords<{ title: string; sourceFileName?: string }>('scores')).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Beethoven · 欢乐颂', sourceFileName: 'builtin-structured-score' }),
    ]))
    const profile = findAccount('test')?.profile
    expect(profile?.onboarded).toBe(true)
    expect(profile?.childName).toBe('小明')
    expect(profile?.storyPackId).toBe('default-six')
    expect(profile?.ageGroup).toBe('7–9 岁')
    expect(profile?.skillStage).toBe('正在学习和弦')
    expect(profile?.goal.dailyMinutes).toBe(20)
    expect(profile?.world?.protagonist.name).toBe('小明船长')
    expect(profile?.world?.companions.map((item) => item.name)).toEqual(['团团', '豆豆', '皮皮', '星星', '乐乐'])
    expect(profile?.world?.world.theme).toBe('星际旅行')
    // 角色生成改走已有角色审批 API；世界已有发布 fallback，不再启动第二套本地素材队列。
    expect(profile?.world?.status).toBe('ready')
    expect(profile?.storyline).toContain('小明船长')
    expect(profile?.characterNames?.['speaker:胖哒']).toBe('小明船长')
    expect(profile?.characterNames?.['speaker:外星访客']).toBeUndefined()
    expect(await getAllRecords<GeneratedAsset>('assets')).toEqual([])
    const mutations = characterServer.calls.filter((call) => call.method !== 'GET')
    expect(mutations.filter((call) => call.path === '/api/v1/characters/draft')).toHaveLength(6)
    expect(mutations.filter((call) => call.path.endsWith('/confirm-generation'))).toHaveLength(6)
  })

  it('第二步按原型重建:三主世界大卡 + 更多世界次级区 + 故事主线手填写入既有 storyline 字段', async () => {
    const user = userEvent.setup()
    render(<App />)

    await user.type(await screen.findByLabelText('姓名或昵称'), '小琴')
    await user.click(screen.getByRole('button', { name: '下一步' }))

    // 标题无「第 N 步:」前缀;三主世界大卡(guitar-theme 三主题),其余六世界进「更多世界」次级区
    await screen.findByRole('heading', { name: '选择一个属于你的音乐世界' })
    const mainCards = document.querySelectorAll('.ob-packs-main > button')
    expect([...mainCards].map((card) => card.textContent)).toEqual([
      expect.stringContaining('光之守护者'),
      expect.stringContaining('彩虹小马幻想'),
      expect.stringContaining('积木星际冒险'),
    ])
    expect(document.querySelectorAll('.ob-packs-more > button')).toHaveLength(6)
    expect(screen.getByRole('region', { name: '更多世界' })).toBeInTheDocument()
    // 手机端选中大卡(DOM 恒定渲染,显隐由 CSS 控制):已选择徽章 + 当前默认世界压图文字
    const hero = document.querySelector('.ob-world-hero')!
    expect(hero).toHaveTextContent('已选择')
    expect(hero).toHaveTextContent('星光森林')
    // 主色在原型底栏「主题颜色自定义」面板;次色/元素/关键词收进次级折叠区
    expect(screen.getByRole('radiogroup', { name: '世界主色' }).closest('.ob-color-panel')).not.toBeNull()
    expect(screen.getByRole('radiogroup', { name: '世界次色' }).closest('details.ob-extra')).not.toBeNull()
    expect(screen.getByLabelText('自定义关键词').closest('details.ob-extra')).not.toBeNull()

    // 故事主线:手填优先(原型 0/50 计数口径)
    await user.type(screen.getByLabelText('我的世界故事主线'), '在森林里开一场音乐会')
    expect(screen.getByText('10/50')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '下一步' }))
    await screen.findByRole('heading', { name: '创建角色' })
    await user.click(screen.getByRole('button', { name: '确认描述并生成' }))
    await screen.findByRole('heading', { name: '确认我的世界' })
    await user.click(screen.getByRole('button', { name: '进入我的世界' }))

    expect(findAccount('test')?.profile?.storyline).toBe('在森林里开一场音乐会')
  })

  it('第二步故事主线留空时仍按世界档案自动生成', async () => {
    const user = userEvent.setup()
    render(<App />)

    await user.type(await screen.findByLabelText('姓名或昵称'), '小琴')
    await user.click(screen.getByRole('button', { name: '下一步' }))
    await screen.findByRole('heading', { name: '选择一个属于你的音乐世界' })
    expect(screen.getByLabelText('我的世界故事主线')).toHaveValue('')

    await user.click(screen.getByRole('button', { name: '下一步' }))
    await screen.findByRole('heading', { name: '创建角色' })
    await user.click(screen.getByRole('button', { name: '确认描述并生成' }))
    await screen.findByRole('heading', { name: '确认我的世界' })
    await user.click(screen.getByRole('button', { name: '进入我的世界' }))

    const storyline = findAccount('test')?.profile?.storyline ?? ''
    expect(storyline).toContain('胖哒')
    expect(storyline).toContain('星光森林')
  })

  it('test 可跳过引导直接进入练习，且稍后可继续设置', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '认识你' })
    await user.click(screen.getByRole('button', { name: '稍后设置' }))

    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(screen.getByText('练琴世界还没设置好')).toBeInTheDocument()
    expect(await getAllRecords<{ title: string; sourceFileName?: string }>('scores')).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Beethoven · 欢乐颂', sourceFileName: 'builtin-structured-score' }),
    ]))
    expect(screen.queryByRole('heading', { name: '认识你' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '继续完成引导' }))
    expect(await screen.findByRole('heading', { name: '认识你' })).toBeInTheDocument()
  })

  it('普通新账号可直接使用默认六人小队，不必逐个填写伙伴', async () => {
    const characterServer = installOnboardingCharacterServer()
    const user = userEvent.setup()
    render(<App />)

    await user.type(await screen.findByLabelText('姓名或昵称'), '小琴')
    await user.click(screen.getByRole('button', { name: '下一步' }))
    await user.click(await screen.findByRole('button', { name: '下一步' }))

    await screen.findByRole('heading', { name: '创建角色' })
    expect(screen.getByLabelText('主角名字')).toHaveValue('胖哒')
    expect(screen.getByLabelText('伙伴1的名字')).toHaveValue('墨墨')
    expect(screen.getByLabelText('伙伴5的名字')).toHaveValue('奇奇')
    expect(screen.getByRole('button', { name: '确认描述并生成' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '确认描述并生成' }))

    await screen.findByRole('heading', { name: '确认我的世界' })
    expect(screen.getByText('6 位伙伴已就位')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '进入我的世界' }))
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(await getAllRecords<{ title: string; sourceFileName?: string }>('scores')).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Beethoven · 欢乐颂', sourceFileName: 'builtin-structured-score' }),
    ]))
    expect(await getAllRecords<GeneratedAsset>('assets')).toEqual([])
    expect(characterServer.calls.filter((call) => call.method !== 'GET')).toEqual([])
  })

  it('自定义主角复用审批 API：确认提示词、失败重试、预览拒绝、批准后替换主角槽位', async () => {
    const characterServer = installOnboardingCharacterServer()
    const user = userEvent.setup()
    render(<App />)
    await reachCharacterStep(user)

    fireEvent.change(screen.getByLabelText('主角名字'), { target: { value: '星星' } })
    const prompt = await screen.findByLabelText('星星的角色提示词')
    fireEvent.change(prompt, { target: { value: '生成原创吉他主角星星，蓝色演出服，完整全身，透明背景。' } })
    expect(characterServer.calls.filter((call) => call.method !== 'GET')).toEqual([])

    await user.click(screen.getByRole('button', { name: '确认提示词并生成' }))
    await screen.findByRole('heading', { name: '确认我的世界' })
    expect(characterServer.calls.filter((call) => call.method !== 'GET').map((call) => call.path)).toEqual([
      '/api/v1/characters/draft',
      '/api/v1/characters/onboarding-custom-1/confirm-generation',
    ])
    expect(characterServer.calls.find((call) => call.path.endsWith('/confirm-generation'))?.body.prompt)
      .toBe('生成原创吉他主角星星，蓝色演出服，完整全身，透明背景。')

    characterServer.fail('星星')
    await user.click(screen.getByRole('button', { name: '刷新生成状态' }))
    expect(await screen.findByText('生成失败，可重试')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '星星主角形象' })).toHaveAttribute(
      'src',
      './assets/generated/avatar-default-pangda-20260918-transparent-1024.webp',
    )
    await user.click(screen.getByRole('button', { name: '重新生成' }))

    characterServer.succeed('星星')
    await user.click(screen.getByRole('button', { name: '刷新生成状态' }))
    expect(await screen.findByRole('img', { name: '星星的新形象预览' })).toHaveAttribute('src', '/media/mock-test/characters/onboarding-custom-1-v2.webp')
    await user.click(screen.getByRole('button', { name: '暂不使用' }))
    expect(await screen.findByText('已保留默认形象，可重新生成')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '重新生成' }))
    characterServer.succeed('星星')
    await user.click(screen.getByRole('button', { name: '刷新生成状态' }))
    await user.click(await screen.findByRole('button', { name: '使用这个形象并替换主角' }))
    expect(await screen.findByText('已批准并替换主角槽位')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '星星主角形象' })).toHaveAttribute(
      'src',
      '/media/mock-test/characters/onboarding-custom-1-v3.webp',
    )

    const paths = characterServer.calls.filter((call) => call.method !== 'GET').map((call) => call.path)
    expect(paths).toContain('/api/v1/characters/onboarding-custom-1/reject-asset')
    expect(paths.filter((path) => path === '/api/v1/characters/onboarding-custom-1/regenerate')).toHaveLength(2)
    expect(paths.slice(-2)).toEqual([
      '/api/v1/characters/onboarding-custom-1/approve-asset',
      '/api/v1/characters/onboarding-custom-1/set-protagonist',
    ])
  })

  it('形象批准后槽位请求失败时保留批准结果，并可直接重试设为主角', async () => {
    const characterServer = installOnboardingCharacterServer()
    const user = userEvent.setup()
    render(<App />)
    await reachCharacterStep(user)

    fireEvent.change(screen.getByLabelText('主角名字'), { target: { value: '小星' } })
    await user.click(screen.getByRole('button', { name: '确认提示词并生成' }))
    await screen.findByRole('heading', { name: '确认我的世界' })
    characterServer.succeed('小星')
    await user.click(screen.getByRole('button', { name: '刷新生成状态' }))
    characterServer.failNextPlacement()
    await user.click(await screen.findByRole('button', { name: '使用这个形象并替换主角' }))

    expect(await screen.findByText('形象已保留；若尚未加入小队，请直接重试设置槽位。')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '小星主角形象' })).toHaveAttribute(
      'src',
      '/media/mock-test/characters/onboarding-custom-1-v1.webp',
    )
    expect(screen.getByRole('button', { name: '重试设为主角' })).toBeEnabled()
    expect(characterServer.calls.filter((call) => call.path.endsWith('/approve-asset'))).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: '重试设为主角' }))
    expect(await screen.findByText('已替换主角槽位')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试设为主角' })).not.toBeInTheDocument()
    expect(characterServer.calls.filter((call) => call.path.endsWith('/approve-asset'))).toHaveLength(1)
    expect(characterServer.calls.filter((call) => call.path.endsWith('/set-protagonist'))).toHaveLength(2)
  })

  it('ken 登录后自动迁移出普通世界档案(一一女王与四伙伴),不经过引导', async () => {
    window.sessionStorage.removeItem('tingxian-auth')
    beginSession('ken')
    render(<App />)
    // ken 已引导:直接到首谱引导或首页,不出现四步引导
    expect(await screen.findByText(/先上传一张你正在练的曲谱照片|每天，听见一点进步/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '认识你' })).toBeNull()
    const world = findAccount('ken')?.profile?.world
    expect(world?.protagonist.name).toBe('一一女王')
    expect(world?.companions.map((item) => item.name)).toEqual(['彩虹小猫', '幻影小猫', '小云云', '乱糟糟'])
    expect(world?.status).toBe('ready')
  })
})
