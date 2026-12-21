/**
 * P7 海报双卡工作区测试:双卡渲染、文字卡字段齐全、角色切换、502 诚实占位、
 * 分别/合并下载、历史列表快照冻结(换主角后旧海报仍显示旧角色)。
 * Canvas 合成与 PosterPage.test 同策略:mock 薄渲染层,字段渲染用真实 textCardValues。
 * 服务端用文件内 mock(不动共享 mockPracticeServer),POST 断言幂等键。
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockApiFetch, mockNonApiFetch } from '../../test/mockAuth'
import type { PosterBundle } from '../../lib/api/posterBundle'

const composeMock = vi.hoisted(() => ({
  composeVisualCardPng: vi.fn(),
  composeTextCardPng: vi.fn(),
  composeBundleCardsPng: vi.fn(),
}))

vi.mock('./bundleCompose', async (importOriginal) => ({
  ...await importOriginal<typeof import('./bundleCompose')>(),
  composeVisualCardPng: composeMock.composeVisualCardPng,
  composeTextCardPng: composeMock.composeTextCardPng,
  composeBundleCardsPng: composeMock.composeBundleCardsPng,
}))

import { PosterBundleWorkspace } from './PosterBundleWorkspace'

const FAKE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1536 1024"><rect width="1536" height="1024" fill="#f7e9f5"/></svg>'

const CHARACTERS = [
  {
    id: 'char-pangda', name: '胖哒', role: 'protagonist', stageStatus: 'protagonist',
    personality: '暖心鼓励队长', colorPalette: ['#F3B73F'], assetVersion: 'v3',
    generation: { status: 'ready', assetPath: 'characters/pangda.svg' },
  },
  {
    id: 'char-momo', name: '墨墨', role: 'companion', stageStatus: 'companion',
    personality: '傲娇摇滚', colorPalette: ['#7D6FC4'], assetVersion: 'v1',
    generation: { status: 'ready', assetPath: 'characters/momo.svg' },
  },
  {
    id: 'char-aji', name: '阿橘', role: 'companion', stageStatus: 'candidate',
    personality: '元气催练', colorPalette: ['#E8873A'], assetVersion: 'v2',
  },
]

const ROSTER = { activeProtagonistId: 'char-pangda', activeCompanionIds: ['char-momo'], candidateCharacterIds: ['char-aji'] }

type CreateCall = { body: Record<string, unknown>; idempotencyKey: string | null }

function fullTextCard(theme: string, avatar: string | null) {
  return {
    date: '2026-09-15',
    nickname: 'Ken（演示）',
    scoreTitle: '小星星变奏曲',
    minutesToday: 30,
    streakDays: 5,
    commentSummary: '节奏很稳，继续保持',
    strengths: ['和弦转换干净', '每天坚持'],
    nextFocus: 'C→G 再慢一点',
    currentSkills: ['基础和弦', '交替拨弦'],
    protagonistAvatar: avatar,
    themeColor: '#5B67D8',
    theme,
  }
}

function setup(options: { unavailable?: boolean; seedBundles?: PosterBundle[]; characters?: unknown[]; retryUnavailable?: boolean } = {}) {
  const state = { unavailable: options.unavailable === true }
  const bundles: PosterBundle[] = [...(options.seedBundles ?? [])]
  const createCalls: CreateCall[] = []
  let counter = 0

  mockApiFetch((path, method, body, init) => {
    if (path === '/api/v1/characters' && method === 'GET') {
      return new Response(JSON.stringify({ characters: options.characters ?? CHARACTERS, roster: ROSTER }),
        { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (path === '/api/v1/posters/bundle' && method === 'POST') {
      const headers = (init?.headers ?? {}) as Record<string, string>
      createCalls.push({ body, idempotencyKey: headers['idempotency-key'] ?? null })
      if (body.sourceBundleId && options.retryUnavailable) {
        return new Response(JSON.stringify({ error: '原角色版本的参考图不可用，历史文字卡仍可下载' }), { status: 409 })
      }
      counter += 1
      const character = (options.characters ?? CHARACTERS).find((row) => (row as { id: string }).id === body.characterId)
        ?? CHARACTERS[0]
      const record = character as (typeof CHARACTERS)[number]
      const assetUrl = 'generation' in record && record.generation ? `/media/${record.generation.assetPath}` : null
      const theme = typeof body.theme === 'string' ? body.theme : 'rainbow-pony'
      const themeName = theme === 'rainbow-pony' ? '彩色小马幻想' : theme === 'ocean-adventure' ? '海洋探险' : theme
      const bundle: PosterBundle = {
        id: `bundle-${counter}`,
        theme: themeName,
        status: state.unavailable ? 'failed' : 'generated',
        ...(state.unavailable ? {} : { visualAssetPath: `poster-bundles/bundle-${counter}.svg` }),
        textCardData: fullTextCard(themeName, assetUrl),
        characterSnapshot: {
          characterId: record.id,
          characterVersion: record.assetVersion,
          name: record.name,
          role: record.role,
          assetUrl,
        },
        promptHash: 'mock-hash',
        ...(state.unavailable ? { errorMessage: 'KIMI_UNAVAILABLE: mock 无 Key' } : {}),
        createdAt: '2026-09-15T09:00:00.000Z',
      }
      const source = bundles.find((item) => item.id === body.sourceBundleId)
      if (source) Object.assign(bundle, {
        title: source.title,
        theme: source.theme,
        characterSnapshot: source.characterSnapshot,
        textCardData: source.textCardData,
      })
      bundles.unshift(bundle)
      if (state.unavailable) {
        return new Response(JSON.stringify({ error: '海报视觉素材生成失败，请稍后重试', code: 'KIMI_UNAVAILABLE', bundle, sanitized: false }),
          { status: 502, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ bundle, sanitized: false }),
        { status: 201, headers: { 'content-type': 'application/json' } })
    }
    if (path === '/api/v1/posters/bundles' && method === 'GET') {
      return new Response(JSON.stringify({ bundles }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return undefined
  })
  mockNonApiFetch(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith('/media/')) return new Response(FAKE_SVG, { headers: { 'content-type': 'image/svg+xml' } })
    throw new TypeError('fetch failed（mock: 未知非 /api 请求）')
  })
  return { state, bundles, createCalls }
}

describe('P7 海报双卡工作区', () => {
  beforeEach(() => {
    window.localStorage.clear() // 含海报标题登记簿(tingxian-poster-bundle-titles),用例间不串
    window.sessionStorage.setItem('tingxian-auth', 'ken')
    window.localStorage.setItem('tingxian-active-account', 'ken')
    composeMock.composeVisualCardPng.mockReset()
    composeMock.composeTextCardPng.mockReset()
    composeMock.composeBundleCardsPng.mockReset()
    composeMock.composeVisualCardPng.mockResolvedValue(new Blob(['visual'], { type: 'image/png' }))
    composeMock.composeTextCardPng.mockResolvedValue(new Blob(['text'], { type: 'image/png' }))
    composeMock.composeBundleCardsPng.mockResolvedValue(new Blob(['bundle'], { type: 'image/png' }))
  })

  afterEach(() => cleanup())

  it('首次打开时文字排版卡不会空白,只显示诚实占位字段', async () => {
    setup()
    render(<PosterBundleWorkspace />)

    const card = await screen.findByTestId('text-card')
    expect(card).toHaveTextContent('《彩色小马幻想》练习纪念')
    expect(card).toHaveTextContent('暂无点评摘要')
    expect(card).toHaveTextContent('还没选当前曲目')
    expect(card).toHaveTextContent('0 分钟')
  })

  it('双卡渲染:生成后视觉卡出图,文字卡 11 项字段齐全', async () => {
    const server = setup()
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)

    await user.click(await screen.findByRole('button', { name: /生成双卡海报/ }))

    /* 视觉卡:Kimi 素材出图 + 前端标题排版 */
    const visual = await screen.findByRole('img', { name: /彩色小马幻想主题视觉海报/ })
    expect(visual).toHaveAttribute('src', '/media/poster-bundles/bundle-1.svg')
    expect(screen.getByText('每一步都算数')).toBeInTheDocument()

    /* 文字卡:日期/昵称/曲目/分钟/连续天数/点评摘要/做得好/下次重点/当前技能/头像/主题色 */
    const textCard = screen.getByTestId('text-card')
    expect(textCard).toHaveTextContent('2026年9月15日')
    expect(textCard).toHaveTextContent('Ken（演示）')
    expect(textCard).toHaveTextContent('小星星变奏曲')
    expect(textCard).toHaveTextContent('30 分钟')
    expect(textCard).toHaveTextContent('5 天')
    expect(textCard).toHaveTextContent('节奏很稳，继续保持')
    expect(textCard).toHaveTextContent('和弦转换干净、每天坚持')
    expect(textCard).toHaveTextContent('C→G 再慢一点')
    expect(textCard).toHaveTextContent('基础和弦、交替拨弦')
    expect(textCard.querySelector('.pbw-text-who img')).toHaveAttribute('src', '/media/characters/pangda.svg')
    expect(textCard.style.getPropertyValue('--pbw-theme')).toBe('#5B67D8')

    /* 幂等 + 契约:POST 带幂等键,body 带主题与主题色板,默认不指定角色(服务端用当前主角) */
    expect(server.createCalls).toHaveLength(1)
    expect(server.createCalls[0].idempotencyKey).toBeTruthy()
    expect(server.createCalls[0].body.theme).toBe('rainbow-pony')
    expect(server.createCalls[0].body.title).toBe('每一步都算数')
    expect(server.createCalls[0].body.palette).toEqual(['#b579c9', '#f7e9f5', '#54386e'])
    expect(server.createCalls[0].body).not.toHaveProperty('characterId')

    /* 生成记录进入历史 */
    expect(await screen.findByTestId('history-item')).toHaveTextContent('彩色小马幻想')
  })

  it('角色切换:选择配角后生成带 characterId,文字卡出场角色随之变化', async () => {
    const server = setup()
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)

    /* 默认选中当前主角胖哒 */
    expect(await screen.findByRole('radio', { name: /胖哒/ })).toHaveAttribute('aria-checked', 'true')

    await user.click(screen.getByRole('radio', { name: /墨墨/ }))
    expect(screen.getByRole('radio', { name: /墨墨/ })).toHaveAttribute('aria-checked', 'true')

    await user.click(screen.getByRole('button', { name: /生成双卡海报/ }))
    await screen.findByRole('img', { name: /主题视觉海报/ })

    expect(server.createCalls[0].body.characterId).toBe('char-momo')
    expect(screen.getByTestId('text-card')).toHaveTextContent('出场：墨墨')
  })

  it('生成服务不可用:显示终态失败,文字卡仍渲染,按原记录重试成功', async () => {
    const server = setup({ unavailable: true })
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)

    await user.click(await screen.findByRole('button', { name: /生成双卡海报/ }))

    const visualCard = await screen.findByTestId('visual-card')
    await waitFor(() => expect(visualCard).toHaveTextContent('视觉卡生成失败'))
    expect(visualCard).toHaveTextContent('素材生成服务暂时不可用')
    expect(visualCard.querySelector('img')).toBeNull()
    /* 文字卡不受视觉失败影响(服务端照常返回文字卡数据) */
    expect(screen.getByTestId('text-card')).toHaveTextContent('节奏很稳，继续保持')
    /* 没有素材时视觉卡/合并下载禁用,文字卡仍可下载(按钮已迁入卡头,文案对齐参考图) */
    expect(screen.getByRole('button', { name: /下载主题海报/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /保存两张卡/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /下载文字排版卡/ })).toBeEnabled()

    /* 服务恢复:换新幂等键重试成功 */
    server.state.unavailable = false
    await user.click(screen.getByRole('button', { name: /按原记录重试视觉卡/ }))
    await screen.findByRole('img', { name: /主题视觉海报/ })
    expect(server.createCalls).toHaveLength(2)
    expect(server.createCalls[1].body).toEqual({ sourceBundleId: 'bundle-1' })
    expect(server.createCalls[1].idempotencyKey).not.toBe(server.createCalls[0].idempotencyKey)
  })

  it('历史海报快照冻结:当前主角已是墨墨,旧海报仍显示当时的阿橘;载入工作区仍是阿橘', async () => {
    const frozen: PosterBundle = {
      id: 'bundle-old',
      theme: '海洋探险',
      status: 'generated',
      visualAssetPath: 'poster-bundles/old.svg',
      textCardData: { ...fullTextCard('海洋探险', '/media/characters/aji-v2.svg'), nickname: 'Ken（演示）' },
      characterSnapshot: { characterId: 'char-aji', characterVersion: 'v2', name: '阿橘', role: 'protagonist', assetUrl: '/media/characters/aji-v2.svg' },
      promptHash: 'old-hash',
      createdAt: '2026-09-01T09:00:00.000Z',
    }
    /* 花名册里当前主角已经不是阿橘(阿橘退到候选),历史海报仍冻结显示阿橘 v2 */
    setup({ seedBundles: [frozen] })
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)

    const item = await screen.findByTestId('history-item')
    expect(item).toHaveTextContent('出场：阿橘 · v2')
    expect(item).toHaveTextContent('海洋探险')
    /* 角色选择器以花名册为准:主角仍是胖哒,不受历史影响 */
    expect(screen.getByRole('radio', { name: /胖哒/ })).toHaveAttribute('aria-checked', 'true')

    await user.click(screen.getByRole('button', { name: /载入工作区/ }))
    const textCard = screen.getByTestId('text-card')
    await waitFor(() => expect(textCard).toHaveTextContent('出场：阿橘'))
    expect(textCard.querySelector('.pbw-text-who img')).toHaveAttribute('src', '/media/characters/aji-v2.svg')
    expect(screen.getByText(/角色造型已冻结/)).toBeInTheDocument()

    /* 返回新海报草稿 */
    await user.click(screen.getByRole('button', { name: /返回新海报/ }))
    expect(screen.queryByText(/角色造型已冻结/)).toBeNull()
  })

  it.each(['success', 'reference-unavailable', 'generation-failed'])('历史失败卡重试不使用新草稿或新主角，原卡文字始终可读 (%s)', async (outcome) => {
    const retryUnavailable = outcome === 'reference-unavailable'
    const frozen: PosterBundle = {
      id: 'failed-old', title: '旧标题', theme: '海洋探险', status: 'failed',
      textCardData: { ...fullTextCard('海洋探险', null), date: '2020-01-02', minutesToday: 37 },
      characterSnapshot: { characterId: 'char-aji', characterVersion: 'v2', name: '阿橘', role: 'protagonist', assetUrl: null },
      createdAt: '2020-01-02T09:00:00.000Z',
    }
    const server = setup({ seedBundles: [frozen], retryUnavailable, unavailable: outcome === 'generation-failed' })
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)
    await user.click(await screen.findByRole('button', { name: '查看双卡' }))
    await user.click(screen.getByRole('radio', { name: /墨墨/ }))
    await user.clear(screen.getByRole('textbox', { name: '海报标题' }))
    await user.type(screen.getByRole('textbox', { name: '海报标题' }), '新草稿标题')
    await user.click(screen.getByRole('button', { name: '按原记录重试视觉卡' }))
    await waitFor(() => expect(server.createCalls).toHaveLength(1))
    expect(server.createCalls[0].body).toEqual({ sourceBundleId: 'failed-old' })
    await waitFor(() => expect(screen.getByRole('button', { name: '下载文字排版卡' })).toBeEnabled())
    const textCard = screen.getByTestId('text-card')
    expect(textCard).toHaveTextContent('海洋探险')
    expect(textCard).toHaveTextContent('出场：阿橘')
    expect(textCard).toHaveTextContent('37 分钟')
    expect(textCard).toHaveTextContent('2020年1月2日')
    if (retryUnavailable) {
      expect(screen.getByTestId('visual-card')).toHaveTextContent('原角色版本的参考图不可用')
      expect(screen.getByRole('button', { name: '保存两张卡' })).toBeDisabled()
    } else if (outcome === 'generation-failed') {
      expect(screen.getByTestId('visual-card')).toHaveTextContent('视觉卡生成失败')
      await user.click(screen.getByRole('button', { name: '下载文字排版卡' }))
      await waitFor(() => expect(composeMock.composeTextCardPng).toHaveBeenCalled())
      expect(composeMock.composeTextCardPng.mock.calls[0][0].id).toBe('bundle-1')
      expect(server.bundles.find((item) => item.id === 'failed-old')).toEqual(frozen)
    } else {
      expect(await screen.findByRole('img', { name: /海洋探险主题视觉海报/ })).toBeInTheDocument()
      expect(screen.getByTestId('visual-card')).toHaveTextContent('旧标题')
    }
  })

  it('历史双卡的旧点评称呼在预览中性化，原有曲目与练习数据保留', async () => {
    const legacy: PosterBundle = {
      id: 'bundle-age-neutral',
      theme: '海洋探险',
      status: 'generated',
      visualAssetPath: 'poster-bundles/legacy.svg',
      textCardData: {
        ...fullTextCard('海洋探险', null),
        commentSummary: '宝贝，你把《欢乐颂》弹得很稳。',
        strengths: ['你的节奏很稳。'],
        nextFocus: '孩子，下一次试试 80 BPM。',
      },
      characterSnapshot: { characterId: 'char-pangda', characterVersion: 'v3', name: '胖哒', role: 'protagonist', assetUrl: null },
      createdAt: '2026-09-01T09:00:00.000Z',
    }
    setup({ seedBundles: [legacy] })
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)

    await user.click(await screen.findByRole('button', { name: /载入工作区/ }))
    const card = screen.getByTestId('text-card')
    expect(card).toHaveTextContent('你把《欢乐颂》弹得很稳。')
    expect(card).toHaveTextContent('你的节奏很稳。')
    expect(card).toHaveTextContent('下一次试试 80 BPM。')
    expect(card).toHaveTextContent('小星星变奏曲')
    expect(card).toHaveTextContent('30 分钟')
    expect(card).not.toHaveTextContent(/宝贝|小朋友|小主角|孩子/)
  })

  it('历史视觉素材失效时仍显示可操作占位,并可载入文字卡', async () => {
    const legacy: PosterBundle = {
      id: 'bundle-missing-visual',
      theme: '星光练习',
      status: 'generated',
      visualAssetPath: 'poster-bundles/missing.jpg',
      textCardData: fullTextCard('星光练习', null),
      characterSnapshot: { characterId: 'char-pangda', characterVersion: 'v3', name: '胖哒', role: 'protagonist', assetUrl: null },
      createdAt: '2026-09-01T09:00:00.000Z',
    }
    setup({ seedBundles: [legacy] })
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)

    const item = await screen.findByTestId('history-item')
    const image = item.querySelector('img')
    expect(image).not.toBeNull()
    fireEvent.error(image!)
    expect(await screen.findByLabelText('视觉卡不可用')).toHaveTextContent('视觉卡待重试')

    await user.click(screen.getByRole('button', { name: '载入工作区' }))
    expect(screen.getByTestId('text-card')).toHaveTextContent('星光练习')
    expect(screen.getByTestId('text-card')).toHaveTextContent('节奏很稳，继续保持')
  })

  it('分别下载与合并下载:文字卡纯前端排版,视觉卡取回素材合成,合并走双卡合成', async () => {
    setup()
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)

    await user.click(await screen.findByRole('button', { name: /生成双卡海报/ }))
    await screen.findByRole('img', { name: /主题视觉海报/ })

    await user.click(screen.getByRole('button', { name: /下载文字排版卡/ }))
    await waitFor(() => expect(composeMock.composeTextCardPng).toHaveBeenCalledTimes(1))
    expect(composeMock.composeVisualCardPng).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /下载主题海报/ }))
    await waitFor(() => expect(composeMock.composeVisualCardPng).toHaveBeenCalledTimes(1))
    expect(composeMock.composeVisualCardPng.mock.calls[0][1]).toMatchObject({ title: '每一步都算数', themeName: '彩色小马幻想' })

    await user.click(screen.getByRole('button', { name: /保存两张卡/ }))
    await waitFor(() => expect(composeMock.composeBundleCardsPng).toHaveBeenCalledTimes(1))
    /* 合并合成收到两张卡各自的 PNG */
    expect(composeMock.composeVisualCardPng).toHaveBeenCalledTimes(2)
    expect(composeMock.composeTextCardPng).toHaveBeenCalledTimes(2)
  })

  it('分享双卡:不支持系统文件分享时诚实退回下载', async () => {
    setup()
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)

    await user.click(await screen.findByRole('button', { name: /生成双卡海报/ }))
    await screen.findByRole('img', { name: /主题视觉海报/ })
    await user.click(screen.getByRole('button', { name: /分享海报/ }))

    expect(await screen.findByRole('status')).toHaveTextContent('不支持直接分享')
    expect(composeMock.composeBundleCardsPng).toHaveBeenCalledTimes(1)
  })

  it('标题持久化(审查 P0):下载历史海报用记录自己的标题,不用当前草稿标题', async () => {
    setup()
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)

    /* 生成一张:默认标题「每一步都算数」随 bundle-1 登记 */
    await user.click(await screen.findByRole('button', { name: /生成双卡海报/ }))
    await screen.findByRole('img', { name: /主题视觉海报/ })

    /* 把草稿改成别的(为下一张准备),再从历史列表下载刚生成的那张 */
    const titleInput = screen.getByRole('textbox', { name: '海报标题' })
    await user.clear(titleInput)
    await user.type(titleInput, '草稿新标题')

    await user.click(screen.getByRole('button', { name: '下载' }))
    await waitFor(() => expect(composeMock.composeVisualCardPng).toHaveBeenCalledTimes(1))
    /* 旧插画必须配它自己的标题,不是「草稿新标题」 */
    expect(composeMock.composeVisualCardPng.mock.calls[0][1]).toMatchObject({ title: '每一步都算数' })
  })

  it('标题持久化(审查 P0):自定义标题生成后登记;载入历史回填输入框,预览冻结在记录标题', async () => {
    setup()
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)

    const titleInput = await screen.findByRole('textbox', { name: '海报标题' })
    await user.clear(titleInput)
    await user.type(titleInput, '海浪之歌')
    await user.click(screen.getByRole('button', { name: /生成双卡海报/ }))
    await screen.findByRole('img', { name: /主题视觉海报/ })

    /* 生成后再改草稿:预览仍冻结在这张海报自己的标题上(与下载口径一致) */
    await user.clear(titleInput)
    await user.type(titleInput, '别的草稿')
    expect(screen.getByTestId('visual-card')).toHaveTextContent('海浪之歌')

    await user.click(screen.getByRole('button', { name: /下载主题海报/ }))
    await waitFor(() => expect(composeMock.composeVisualCardPng).toHaveBeenCalledTimes(1))
    expect(composeMock.composeVisualCardPng.mock.calls[0][1]).toMatchObject({ title: '海浪之歌' })

    /* 从历史载入:输入框回填这张海报自己的标题 */
    await user.click(screen.getByRole('button', { name: /载入工作区/ }))
    await waitFor(() => expect((screen.getByRole('textbox', { name: '海报标题' }) as HTMLInputElement).value).toBe('海浪之歌'))
  })

  it('标题持久化(审查 P0):存量无 title 旧记录回填默认标题,下载/预览口径一致', async () => {
    const legacy: PosterBundle = {
      id: 'bundle-legacy',
      theme: '海洋探险',
      status: 'generated',
      visualAssetPath: 'poster-bundles/legacy.svg',
      textCardData: fullTextCard('海洋探险', null),
      characterSnapshot: { characterId: 'char-pangda', characterVersion: 'v3', name: '胖哒', role: 'protagonist', assetUrl: '/media/characters/pangda.svg' },
      promptHash: 'legacy-hash',
      createdAt: '2026-09-01T09:00:00.000Z',
    }
    setup({ seedBundles: [legacy] })
    const user = userEvent.setup()
    render(<PosterBundleWorkspace />)

    /* 载入旧记录:输入框回填默认标题,预览同样显示默认标题 */
    await user.click(await screen.findByRole('button', { name: /载入工作区/ }))
    await waitFor(() => expect((screen.getByRole('textbox', { name: '海报标题' }) as HTMLInputElement).value).toBe('每一步都算数'))
    expect(screen.getByTestId('visual-card')).toHaveTextContent('每一步都算数')

    /* 下载这张旧海报:印的也是回填后的默认标题 */
    await user.click(screen.getByRole('button', { name: /下载主题海报/ }))
    await waitFor(() => expect(composeMock.composeVisualCardPng).toHaveBeenCalledTimes(1))
    expect(composeMock.composeVisualCardPng.mock.calls[0][1]).toMatchObject({ title: '每一步都算数', themeName: '海洋探险' })
  })
})
