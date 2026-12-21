/**
 * P14 海报页组件测试:主题渲染、摘要默认文案、无照片生成、有照片合成、
 * 失败重试、版权提示、P13 演出预选、历史海报。
 * canvas 合成拆成了「纯函数(compose.test.ts 覆盖) + 薄渲染层」;这里 mock 薄渲染层,
 * 历史 SVG 与新位图经 mockNonApiFetch 提供(mock 的 /media/*),generate/list 走内存版服务端。
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockApiFetch, mockNonApiFetch } from '../../test/mockAuth'
import { createMockPracticeServer } from '../../test/mockPracticeServer'
import { putRecord } from '../../lib/db'
import { createProgress } from '../../domain/progress'

const composeMock = vi.hoisted(() => ({ composePosterPng: vi.fn() }))

vi.mock('../../lib/poster/compose', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/poster/compose')>(),
  composePosterPng: composeMock.composePosterPng,
}))

import { PosterPage } from './PosterPage'

const FAKE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1536 1024"><rect width="1536" height="1024" fill="#f7e9f5"/></svg>'
const FAKE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])

function shanghaiToday(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
}

function setup(options: Parameters<typeof createMockPracticeServer>[0] = {}) {
  const server = createMockPracticeServer(options)
  mockApiFetch(server.handler)
  mockNonApiFetch(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith('/media/') && url.endsWith('.jpg')) return new Response(FAKE_JPEG, { headers: { 'content-type': 'image/jpeg' } })
    if (url.startsWith('/media/')) return new Response(FAKE_SVG, { headers: { 'content-type': 'image/svg+xml' } })
    throw new TypeError('fetch failed（mock: 未知非 /api 请求）')
  })
  return server
}

describe('P14 海报页', () => {
  beforeEach(() => {
    window.sessionStorage.setItem('tingxian-auth', 'ken')
    window.localStorage.setItem('tingxian-active-account', 'ken')
    composeMock.composePosterPng.mockReset()
    composeMock.composePosterPng.mockResolvedValue(new Blob(['png'], { type: 'image/png' }))
  })

  afterEach(() => cleanup())

  it('渲染 13 个主题卡片,默认选中第一个,可切换', async () => {
    setup()
    render(<PosterPage progress={createProgress()} />)

    expect(await screen.findByRole('heading', { name: '把今天的练习，做成一张海报' })).toBeInTheDocument()
    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(13)
    expect(screen.getByRole('radio', { name: /彩色小马幻想/ })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: /东方神话/ })).toHaveAttribute('aria-checked', 'false')

    await userEvent.setup().click(screen.getByRole('radio', { name: /海洋探险/ }))
    expect(screen.getByRole('radio', { name: /海洋探险/ })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: /彩色小马幻想/ })).toHaveAttribute('aria-checked', 'false')
  })

  it('摘要默认文案:无数据时诚实兜底;有 AI 简评时带进评语', async () => {
    setup()
    const { unmount } = render(<PosterPage progress={createProgress()} />)
    /* 无练习记录:评分区诚实「未自动评分」,评语是兜底文案 */
    expect(await screen.findByText('计时自记录，未自动评分')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('评语摘要')).toHaveValue('今天完成了一次练习打卡。'))
    unmount()

    /* 今日视频 AI 点评(daily-best):最高分与简评进入评语默认值 */
    const today = shanghaiToday()
    await putRecord('settings', { id: `daily-best-${today}`, score: 92, summary: '节奏很稳，继续加油' })
    render(<PosterPage progress={createProgress()} />)
    await waitFor(() => {
      expect(screen.getByLabelText('评语摘要')).toHaveValue('今天完成了一次练习打卡，今日最高分 92 分。AI 简评：节奏很稳，继续加油')
    })
    expect(screen.getByText('92 分')).toBeInTheDocument()
  })

  it('无照片生成:走服务端 generate,合成无照片版,出现保存/分享', async () => {
    const server = setup()
    const user = userEvent.setup()
    render(<PosterPage progress={createProgress()} />)

    await user.click(await screen.findByRole('button', { name: /生成单卡兼容海报/ }))
    expect(await screen.findByRole('img', { name: /彩色小马幻想主题练习海报/ })).toBeInTheDocument()

    const generateCall = server.calls.find((call) => call.path === '/api/v1/posters/generate')
    expect(generateCall).toBeTruthy()
    expect(generateCall!.method).toBe('POST')
    expect(generateCall!.idempotencyKey).toBeTruthy()
    expect(generateCall!.body).toMatchObject({ theme: 'rainbow-pony', title: '今日吉他练习' })
    expect(generateCall!.body).not.toHaveProperty('specialRequest')

    /* 合成:新海报是 MiniMax 位图,无照片(主角形象占位)。 */
    expect(composeMock.composePosterPng).toHaveBeenCalledTimes(1)
    const composeInput = composeMock.composePosterPng.mock.calls[0][0]
    expect(composeInput.decoration?.constructor?.name).toBe('Blob')
    expect(typeof composeInput.decoration?.arrayBuffer).toBe('function')
    expect(composeInput.decoration.type).toBe('image/jpeg')
    expect(composeInput.photo).toBeNull()
    expect(composeInput.themeName).toBe('彩色小马幻想')

    expect(screen.getByRole('button', { name: /保存到相册/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /分享/ })).toBeInTheDocument()
    /* 生成记录进入历史 */
    expect(await screen.findByText('今日吉他练习')).toBeInTheDocument()
  })

  it('有照片合成:上传预览 → 删除重选 → 合成带上照片;照片不上传服务端', async () => {
    const server = setup()
    const user = userEvent.setup()
    render(<PosterPage progress={createProgress()} />)

    const file = new File(['fake-image-bytes'], 'practice.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('选择照片'), { target: { files: [file] } })
    expect(await screen.findByRole('img', { name: '已上传的练琴照片预览' })).toBeInTheDocument()

    /* 删除重选 */
    await user.click(screen.getByRole('button', { name: /删除重选/ }))
    expect(screen.queryByRole('img', { name: '已上传的练琴照片预览' })).toBeNull()

    fireEvent.change(screen.getByLabelText('选择照片'), { target: { files: [file] } })
    await screen.findByRole('img', { name: '已上传的练琴照片预览' })
    await user.click(screen.getByRole('button', { name: /生成单卡兼容海报/ }))
    await screen.findByRole('img', { name: /主题练习海报/ })

    expect(composeMock.composePosterPng.mock.calls[0][0].photo).toBe(file)
    /* 照片只进 canvas,generate 请求体不含任何照片字段 */
    const generateCall = server.calls.find((call) => call.path === '/api/v1/posters/generate')
    expect(JSON.stringify(generateCall!.body)).not.toContain('fake-image-bytes')
    expect(screen.getByText(/原始照片只在这台设备上短暂使用/)).toBeInTheDocument()
  })

  it('失败重试:Kimi 不可用诚实提示,恢复后可重试成功', async () => {
    setup({ posterUnavailable: true })
    const user = userEvent.setup()
    render(<PosterPage progress={createProgress()} />)

    await user.click(await screen.findByRole('button', { name: /生成单卡兼容海报/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('海报服务暂时不可用')
    /* 失败也落生成记录(诚实,不伪造素材),历史里可见原因 */
    expect(await screen.findByText(/没有生成成功：KIMI_UNAVAILABLE/)).toBeInTheDocument()
    expect(composeMock.composePosterPng).not.toHaveBeenCalled()

    /* 服务恢复:换新内存服务端(等价新幂等键重试) */
    setup()
    await user.click(screen.getByRole('button', { name: /重试一次/ }))
    expect(await screen.findByRole('img', { name: /主题练习海报/ })).toBeInTheDocument()
    expect(composeMock.composePosterPng).toHaveBeenCalledTimes(1)
  })

  it('版权提示:输入受保护角色名只提示不阻断,泛化在服务端完成', async () => {
    const server = setup()
    const user = userEvent.setup()
    render(<PosterPage progress={createProgress()} />)

    await user.type(await screen.findByLabelText(/海报特别要求/), '我想要小马宝莉的风格')
    expect(await screen.findByText('小伙伴会提取你喜欢的颜色和氛围，画成原创的样子哦')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /生成单卡兼容海报/ }))
    await screen.findByRole('img', { name: /主题练习海报/ })

    /* UI 不阻断:请求体保留原文;服务端泛化:sanitized=true,落库文案已剔除 */
    const generateCall = server.calls.find((call) => call.path === '/api/v1/posters/generate')
    expect(generateCall!.body.specialRequest).toBe('我想要小马宝莉的风格')
    const stored = [...server.state.posters.values()][0]
    expect(stored.specialRequest).not.toContain('小马宝莉')
    expect(screen.getByText('小伙伴会提取你喜欢的颜色和氛围，画成原创的样子哦')).toBeInTheDocument()
  })

  it('P13 演出预选:preset 作为自由主题选中并发送', async () => {
    const server = setup()
    const user = userEvent.setup()
    render(<PosterPage progress={createProgress()} presetTheme="本周小演出 · 坚持的一周" />)

    const preset = await screen.findByRole('radio', { name: /本周小演出 · 坚持的一周/ })
    expect(preset).toHaveAttribute('aria-checked', 'true')
    expect(screen.getAllByRole('radio')).toHaveLength(14)

    await user.click(screen.getByRole('button', { name: /生成单卡兼容海报/ }))
    await screen.findByRole('img', { name: /本周小演出 · 坚持的一周主题练习海报/ })
    const generateCall = server.calls.find((call) => call.path === '/api/v1/posters/generate')
    expect(generateCall!.body.theme).toBe('本周小演出 · 坚持的一周')

    /* 点回 13 主题即取消预选 */
    await user.click(screen.getByRole('radio', { name: /魔法学院/ }))
    expect(screen.getByRole('radio', { name: /本周小演出 · 坚持的一周/ })).toHaveAttribute('aria-checked', 'false')
  })

  it('历史海报:缩略展示 + 失败原因 + 重新下载 PNG', async () => {
    const server = setup()
    server.seedPoster({ title: '海洋探险海报', theme: 'ocean-adventure', createdAt: '2026-09-06T09:00:00.000Z' })
    server.seedPoster({ title: '失败的那张', status: 'failed', assetPath: null, modelVersion: null, errorMessage: 'KIMI_BAD_OUTPUT: 缺少 svg', createdAt: '2026-09-05T09:00:00.000Z' })
    const user = userEvent.setup()
    render(<PosterPage progress={createProgress()} />)

    expect(await screen.findByText('海洋探险海报')).toBeInTheDocument()
    expect(screen.getByText('失败的那张')).toBeInTheDocument()
    expect(screen.getByText(/没有生成成功：KIMI_BAD_OUTPUT/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /下载 PNG/ }))
    await waitFor(() => expect(composeMock.composePosterPng).toHaveBeenCalledTimes(1))
    /* 重新下载:原始照片不在服务端,用主角形象占位重新合成 */
    expect(composeMock.composePosterPng.mock.calls[0][0].photo).toBeNull()
    expect(composeMock.composePosterPng.mock.calls[0][0].decoration?.constructor?.name).toBe('Blob')
    expect(typeof composeMock.composePosterPng.mock.calls[0][0].decoration?.arrayBuffer).toBe('function')
    expect(composeMock.composePosterPng.mock.calls[0][0].decoration.type).toBe('image/svg+xml')
  })
})
