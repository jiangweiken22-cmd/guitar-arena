import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import i18n from './i18n'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { clearLocalData, getRecord, putRecord } from './lib/db'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'
import { createMockPracticeServer } from './test/mockPracticeServer'
import type { VideoAnalysisReport } from './lib/audio/video-analysis'

/* 视频点评视图集成测试:解码函数通过 App 的 videoDecoder prop 注入,
   分析核心 analyzePerformancePcm 整体 mock——UI 只渲染它返回的内容,不自造评语 */
vi.mock('./lib/audio/video-analysis', () => ({
  analyzePerformancePcm: vi.fn(),
}))

import { analyzePerformancePcm } from './lib/audio/video-analysis'

const mockedAnalyze = vi.mocked(analyzePerformancePcm)

const HONEST_REPORT: VideoAnalysisReport = {
  summary: '节奏很稳，音准还有进步空间',
  metrics: {
    durationSeconds: 12.4,
    voicedRatio: 0.82,
    medianCentsOff: 18,
    pitchStabilityCents: 9,
    onsetCount: 24,
    rhythmRegularity: 0.91,
    longestRunSeconds: 8.2,
    pauseCount: 1,
    targetMatched: null,
    targetTotal: null,
  },
  verdicts: [
    { kind: 'strength', title: '节奏很均匀', detail: '相邻起音间隔很稳定，继续保持。', atSeconds: 3.2 },
    { kind: 'improvement', title: '音准整体偏高', detail: '中位偏差约 +18 音分，可以对照调音器再校准。', atSeconds: 65 },
  ],
}

const SILENT_REPORT: VideoAnalysisReport = {
  summary: '这次几乎没有听清琴声',
  metrics: {
    durationSeconds: 10,
    voicedRatio: 0.02,
    medianCentsOff: null,
    pitchStabilityCents: null,
    onsetCount: 0,
    rhythmRegularity: null,
    longestRunSeconds: 0,
    pauseCount: 0,
    targetMatched: null,
    targetTotal: null,
  },
  verdicts: [
    { kind: 'improvement', title: '没有听清琴声', detail: '琴声占比只有 2%，请靠近一些再录一次。' },
  ],
}

async function openVideoReview(decoder: (file: File) => Promise<{ samples: Float32Array; sampleRate: number }>) {
  const user = userEvent.setup()
  render(<App videoDecoder={decoder} />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
  await user.click(screen.getAllByRole('button', { name: '练习' })[0])
  const entry = await screen.findByRole('button', { name: /上传弹奏视频/ })
  await user.click(entry)
  await screen.findByRole('heading', { name: '上传一段弹奏视频，听听看' })
  return user
}

function uploadVideo(name = 'take.mp4') {
  const input = screen.getByLabelText('选择弹奏视频')
  fireEvent.change(input, { target: { files: [new File([new Uint8Array(1024)], name, { type: 'video/mp4' })] } })
}

async function putFiveNoteScore(scoreKey = 'reviewed-score-key') {
  await putRecord('scores', {
    id: 'current',
    title: '视频对照练习',
    sourceFileName: 'reviewed.png',
    scoreKey,
    detectedTechniqueIds: ['single-note', 'string-change'],
    verifiableTechniqueIds: ['single-note', 'string-change'],
    createdAt: '2026-09-12T00:00:00.000Z',
    draft: {
      schemaVersion: 2,
      title: '视频对照练习',
      tuning: 'standard',
      notation: 'tab',
      tempoBpm: 60,
      beatsPerBar: 4,
      provenance: { providerId: 'test', inputHash: scoreKey },
      warnings: [],
      events: Array.from({ length: 5 }, (_, index) => ({
        id: `n${index + 1}`,
        bar: index < 4 ? 1 : 2,
        beat: index < 4 ? index + 1 : 1,
        durationBeats: 1,
        kind: 'note',
        strings: [index % 2 === 0 ? 6 : 5],
        frets: [index],
        confidence: 1,
        reviewState: 'confirmed',
      })),
    },
  })
}

describe('视频点评', () => {
  let fetcher: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.setItem("tingxian-auth", "ken")
    window.localStorage.setItem("tingxian-active-account", "ken")
    // 本组用例聚焦视频点评本身:写入种子完成标志,避免首开种子写入 scores/current 带来 targets
    await putRecord('settings', { id: 'seeded-example-score', version: 1 })
    await putRecord('scores', {
      id: 'current',
      title: 'Beethoven · 欢乐颂',
      sourceFileName: 'photo-only.png',
      scoreKey: 'photo-only-score',
      detectedTechniqueIds: [],
      verifiableTechniqueIds: [],
      createdAt: '2026-09-12T00:00:00.000Z',
      draft: {
        title: 'Beethoven · 欢乐颂',
        tuning: 'standard',
        notation: 'tab',
        events: [],
        provenance: { providerId: 'manual-photo', inputHash: 'photo-only' },
        warnings: [],
      },
    })
    mockedAnalyze.mockReset()
    // K3 桥接默认不可达;成功链路在各自用例里单独打桩(应用 API 仍走全局 mock 服务端)
    fetcher = vi.fn(() => Promise.reject(new Error('bridge-offline')))
    mockNonApiFetch(fetcher)
  })

  afterEach(async () => {
    cleanup()
    await i18n.changeLanguage('zh')
  })

  it('选择页返回入口回到归属的目标与指导页而不是首页', async () => {
    const decoder = vi.fn(async () => ({ samples: new Float32Array(8), sampleRate: 44100 }))
    const user = await openVideoReview(decoder)

    expect(screen.queryByRole('button', { name: '回到首页' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '返回练习' }))

    expect(window.location.hash).toBe('#teacherBoard')
    expect(await screen.findByRole('heading', { name: '老师对你说' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '上传一段弹奏视频，听听看' })).toBeNull()
  })

  it('选择页返回文案跟随语言切换，仍回到同一目标与指导页', async () => {
    const decoder = vi.fn(async () => ({ samples: new Float32Array(8), sampleRate: 44100 }))
    const user = await openVideoReview(decoder)

    await act(async () => { await i18n.changeLanguage('en') })
    await user.click(screen.getByRole('button', { name: 'Back to practice' }))
    expect(window.location.hash).toBe('#teacherBoard')
  })

  it('选择文件后经过分步进度，渲染表扬与改进两个分区', async () => {
    let releaseDecode: ((value: { samples: Float32Array; sampleRate: number }) => void) | undefined
    const decoder = vi.fn(() => new Promise<{ samples: Float32Array; sampleRate: number }>((resolve) => { releaseDecode = resolve }))
    mockedAnalyze.mockReturnValue(HONEST_REPORT)
    await openVideoReview(decoder)

    uploadVideo()
    // 解码尚未返回时停留在「正在解析视频…」
    expect(await screen.findByText('正在解析视频…')).toBeInTheDocument()
    releaseDecode?.({ samples: new Float32Array(2048), sampleRate: 44100 })

    // 报告页:summary 木牌 + 表扬/改进分区 + 时间点徽标
    expect(await screen.findByRole('heading', { name: '节奏很稳，音准还有进步空间' })).toBeInTheDocument()
    expect(screen.getByText('K3 点评和 AI 分析仅供练习参考，不是老师的结论；老师评语会单独标注。')).toBeVisible()
    expect(screen.getByText('弹得好的地方')).toBeInTheDocument()
    expect(screen.getByText('下次可以更好')).toBeInTheDocument()
    expect(screen.getByText('节奏很均匀')).toBeInTheDocument()
    expect(screen.getByText('音准整体偏高')).toBeInTheDocument()
    expect(screen.getByText('1:05')).toBeInTheDocument()
    // 指标 chips 来自 metrics;无 targets 时不展示命中目标
    expect(screen.getByText('音准偏差')).toBeInTheDocument()
    expect(screen.getByText('+18 音分')).toBeInTheDocument()
    expect(screen.queryByText('命中目标')).toBeNull()
    // PCM 原样传给分析核心,未传 targets
    expect(mockedAnalyze).toHaveBeenCalledWith(expect.objectContaining({ sampleRate: 44100 }))
    expect(mockedAnalyze.mock.calls[0][0]).not.toHaveProperty('targets')

    // 底部两个出口都在
    expect(screen.getByRole('button', { name: /再评一个视频/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '回到练习' })).toBeInTheDocument()
  })

  it('用已校对六线谱复核视频，首次可靠达到 80% 后点亮本曲可验证技巧', async () => {
    await putFiveNoteScore()
    mockedAnalyze.mockReturnValue({
      ...HONEST_REPORT,
      metrics: { ...HONEST_REPORT.metrics, targetMatched: 4, targetTotal: 5 },
    })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44_100 }))

    await openVideoReview(decoder)
    uploadVideo('reviewed.mp4')
    expect(await screen.findByText(/首次通过，已点亮/)).toHaveTextContent('单音音高')

    expect(mockedAnalyze).toHaveBeenCalledWith(expect.objectContaining({
      targets: expect.arrayContaining([
        expect.objectContaining({ id: 'n1', string: 6, fret: 0 }),
        expect.objectContaining({ id: 'n2', string: 5, fret: 1 }),
      ]),
    }))
    expect(mockedAnalyze.mock.calls[0][0].targets).toHaveLength(5)
    await expect.poll(async () => getRecord<{ passedScoreKeysByTechnique: Record<string, string[]> }>('progress', 'current')).toMatchObject({
      passedScoreKeysByTechnique: {
        'single-note': ['reviewed-score-key'],
        'string-change': ['reviewed-score-key'],
      },
    })
  })

  it('低信号不消耗首次机会，清晰重传达到 80% 后仍可点亮', async () => {
    await putFiveNoteScore('low-signal-retry')
    mockedAnalyze
      .mockReturnValueOnce({
        ...SILENT_REPORT,
        metrics: { ...SILENT_REPORT.metrics, voicedRatio: 0.07, onsetCount: 5, targetMatched: 5, targetTotal: 5 },
      })
      .mockReturnValueOnce({
        ...HONEST_REPORT,
        metrics: { ...HONEST_REPORT.metrics, onsetCount: 5, targetMatched: 4, targetTotal: 5 },
      })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44_100 }))
    const user = await openVideoReview(decoder)

    uploadVideo('too-quiet.mp4')
    await screen.findByRole('heading', { name: '这次几乎没有听清琴声' })
    expect(screen.queryByText(/首次通过，已点亮/)).toBeNull()
    await expect.poll(async () => (await getRecord<{ evaluatedScoreKeys: string[] }>('progress', 'current'))?.evaluatedScoreKeys ?? []).toEqual([])

    await user.click(screen.getByRole('button', { name: /再评一个视频/ }))
    uploadVideo('clear-retry.mp4')
    expect(await screen.findByText(/首次通过，已点亮/)).toHaveTextContent('单音音高')
    await expect.poll(async () => getRecord<{ evaluatedScoreKeys: string[]; passedScoreKeysByTechnique: Record<string, string[]> }>('progress', 'current')).toMatchObject({
      evaluatedScoreKeys: ['low-signal-retry'],
      passedScoreKeysByTechnique: { 'single-note': ['low-signal-retry'] },
    })
  })

  it('可靠首次低分后高分重传不改写首次结果，也不重复发奖', async () => {
    await putFiveNoteScore('first-low-score')
    mockedAnalyze
      .mockReturnValueOnce({
        ...HONEST_REPORT,
        metrics: { ...HONEST_REPORT.metrics, onsetCount: 5, targetMatched: 3, targetTotal: 5 },
      })
      .mockReturnValueOnce({
        ...HONEST_REPORT,
        metrics: { ...HONEST_REPORT.metrics, onsetCount: 5, targetMatched: 5, targetTotal: 5 },
      })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44_100 }))
    const user = await openVideoReview(decoder)

    uploadVideo('first-low.mp4')
    expect(await screen.findByText(/本曲首次谱面命中率 60%/)).toBeInTheDocument()
    await expect.poll(async () => getRecord<{ evaluatedScoreKeys: string[]; points: number; inventory: string[] }>('progress', 'current')).toMatchObject({
      evaluatedScoreKeys: ['first-low-score'],
      points: 0,
      inventory: [],
    })

    await user.click(screen.getByRole('button', { name: /再评一个视频/ }))
    uploadVideo('retry-high.mp4')
    await screen.findByRole('heading', { name: '节奏很稳，音准还有进步空间' })
    expect(screen.queryByText(/首次通过，已点亮|技能已升级/)).toBeNull()
    await expect.poll(async () => getRecord<{ evaluatedScoreKeys: string[]; passedScoreKeysByTechnique: Record<string, string[]>; points: number; inventory: string[] }>('progress', 'current')).toMatchObject({
      evaluatedScoreKeys: ['first-low-score'],
      passedScoreKeysByTechnique: {},
      points: 0,
      inventory: [],
    })
  })

  it('79.5% 不得四舍五入为达到 80% 并错误点亮技能', async () => {
    await putFiveNoteScore('rounding-boundary')
    mockedAnalyze.mockReturnValue({
      ...HONEST_REPORT,
      metrics: { ...HONEST_REPORT.metrics, onsetCount: 200, targetMatched: 159, targetTotal: 200 },
    })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44_100 }))
    await openVideoReview(decoder)

    uploadVideo('79-point-5.mp4')
    await screen.findByRole('heading', { name: '节奏很稳，音准还有进步空间' })
    expect(screen.queryByText(/首次通过，已点亮|技能已升级/)).toBeNull()
    await expect.poll(async () => (await getRecord<{ passedScoreKeysByTechnique: Record<string, string[]> }>('progress', 'current'))?.passedScoreKeysByTechnique ?? {}).toEqual({})
  })

  it('解码失败时给出中文友好错误，可重新选择', async () => {
    const decoder = vi.fn(async () => { throw new Error('decode failed') })
    await openVideoReview(decoder)

    uploadVideo('take.mov')
    expect(await screen.findByRole('alert')).toHaveTextContent('本机分析暂时读不了')
    // 回到选择态,不会渲染任何编造的报告
    expect(screen.getByRole('heading', { name: '上传一段弹奏视频，听听看' })).toBeInTheDocument()
    expect(mockedAnalyze).not.toHaveBeenCalled()
  })

  it('超过 200MB 的视频在上传前就被拦下', async () => {
    const decoder = vi.fn(async () => ({ samples: new Float32Array(8), sampleRate: 44100 }))
    await openVideoReview(decoder)

    const big = new File([new Uint8Array(8)], 'big.mp4', { type: 'video/mp4' })
    Object.defineProperty(big, 'size', { value: 201 * 1024 * 1024 })
    fireEvent.change(screen.getByLabelText('选择弹奏视频'), { target: { files: [big] } })

    expect(await screen.findByRole('alert')).toHaveTextContent('200MB')
    expect(decoder).not.toHaveBeenCalled()
    expect(mockedAnalyze).not.toHaveBeenCalled()
  })

  it('无琴声报告如实展示诚实结论，null 指标不出现', async () => {
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    mockedAnalyze.mockReturnValue(SILENT_REPORT)
    await openVideoReview(decoder)

    uploadVideo()
    expect(await screen.findByRole('heading', { name: '这次几乎没有听清琴声' })).toBeInTheDocument()
    expect(screen.getByText('没有听清琴声')).toBeInTheDocument()
    // 诚实原则:证据不足的指标不展示,也不硬凑表扬分区
    expect(screen.queryByText('音准偏差')).toBeNull()
    expect(screen.queryByText('节奏稳定度')).toBeNull()
    expect(screen.queryByText('弹得好的地方')).toBeNull()
  })

  /* ── P4b 云端任务链路:建档→流式上传→点评任务→轮询;浏览器不再直连 Moonshot,也没有填 Key 入口 ── */

  const CLOUD_REVIEW = {
    summary: '整体很认真，左手按弦还可以更稳。',
    strengths: [{ title: '右手拨弦很放松', detail: '0:03 起拨弦动作自然，没有耸肩。' }],
    improvements: [{ title: '左手按弦靠近品丝', detail: '0:41 处音有点闷，手指再往品丝方向挪一点。' }],
  }

  it('云端任务链路:建档→上传→任务→轮询出细评，浏览器不直连 Moonshot、无填 Key 入口', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.setAutoVideoReview({ kind: 'succeed', review: CLOUD_REVIEW })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    mockedAnalyze.mockReturnValue(HONEST_REPORT)
    await openVideoReview(decoder)

    uploadVideo()
    const k3Section = await screen.findByRole('region', { name: 'K3 老师细评' }, { timeout: 8000 })
    expect(k3Section).toHaveTextContent('整体很认真，左手按弦还可以更稳。')
    expect(k3Section).toHaveTextContent('右手拨弦很放松')
    expect(k3Section).toHaveTextContent('0:41 处音有点闷')
    // 本地报告仍在;浏览器一次都没有直连 Moonshot
    expect(screen.getByRole('heading', { name: '节奏很稳，音准还有进步空间' })).toBeInTheDocument()
    expect(fetcher).not.toHaveBeenCalled()
    // 新链路请求序列:POST /videos(clientUploadId 建档) → PUT 媒体 → POST reviews 任务 → GET 轮询
    const posts = server.calls.filter((call) => call.method === 'POST' && call.path === '/api/v1/videos')
    expect(posts).toHaveLength(1)
    expect(String(posts[0].body.clientUploadId)).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(server.calls.some((call) => call.method === 'PUT' && /^\/api\/v1\/videos\/[^/]+\/media$/.test(call.path))).toBe(true)
    expect(server.calls.some((call) => call.method === 'POST' && /^\/api\/v1\/videos\/[^/]+\/reviews$/.test(call.path))).toBe(true)
    // 页面上没有「去设置填 Key」入口
    expect(screen.queryByText(/Kimi Key/)).toBeNull()
    expect(screen.queryByText(/去设置/)).toBeNull()
  })

  it('本机解码失败后的纯云端报告也说明 AI 不是老师结论，并保留视频与原始点评', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.setAutoVideoReview({ kind: 'succeed', review: CLOUD_REVIEW })
    const decoder = vi.fn(async () => { throw new Error('unsupported local format') })
    await openVideoReview(decoder)

    uploadVideo('cloud-only.mov')
    const k3Section = await screen.findByRole('region', { name: 'K3 老师细评' }, { timeout: 8000 })
    expect(k3Section).toHaveTextContent('整体很认真，左手按弦还可以更稳。')
    expect(screen.getByText('K3 点评和 AI 分析仅供练习参考，不是老师的结论；老师评语会单独标注。')).toBeVisible()
    expect(screen.getByRole('region', { name: '练习视频' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '练习数据概览' })).toBeNull()
    expect(mockedAnalyze).not.toHaveBeenCalled()

    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByText('K3 feedback and AI analysis are practice suggestions, not a teacher’s assessment. Teacher comments are labeled separately.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Back to practice' })).toBeInTheDocument()
    expect(screen.getByText('整体很认真，左手按弦还可以更稳。', { selector: '.sd-video-k3-summary' })).toBeInTheDocument()
  })

  it('同一文件重选打开同一档案:重评=新版本，不新增卡片、不重复上传媒体', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.setAutoVideoReview({ kind: 'succeed', review: CLOUD_REVIEW })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    mockedAnalyze.mockReturnValue(HONEST_REPORT)
    const user = await openVideoReview(decoder)

    const file = new File([new Uint8Array(1024)], 'take.mp4', { type: 'video/mp4', lastModified: 1_700_000_000_000 })
    fireEvent.change(screen.getByLabelText('选择弹奏视频'), { target: { files: [file] } })
    await screen.findByRole('region', { name: 'K3 老师细评' }, { timeout: 8000 })

    await user.click(screen.getByRole('button', { name: /再评一个视频/ }))
    fireEvent.change(screen.getByLabelText('选择弹奏视频'), { target: { files: [file] } })
    await screen.findByRole('region', { name: 'K3 老师细评' }, { timeout: 8000 })

    // 同一 clientUploadId → 同一档案(重评=第二版),媒体只上传一次
    expect(server.state.videoArchives.size).toBe(1)
    const archive = [...server.state.videoArchives.values()][0]
    expect(archive.reviews).toHaveLength(2)
    expect(server.calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
  })

  it('任务排队中可「取消点评」:取消后诚实提示，本地报告不受影响', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    mockedAnalyze.mockReturnValue(HONEST_REPORT)
    const user = await openVideoReview(decoder)

    uploadVideo()
    await screen.findByRole('button', { name: '取消点评' }, { timeout: 8000 })
    await expect.poll(() => [...server.state.videoArchives.values()][0]?.jobs.length ?? 0).toBe(1)
    await user.click(screen.getByRole('button', { name: '取消点评' }))

    expect(await screen.findByText(/已停止等待 K3 老师的细评/, {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '节奏很稳，音准还有进步空间' })).toBeInTheDocument()
    const archive = [...server.state.videoArchives.values()][0]
    expect(archive.jobs[0].status).toBe('cancelled')
  })

  it('任务执行中按钮变为「停止等待」:停止后提示结果会保存在记录里，任务不承诺取消', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    mockedAnalyze.mockReturnValue(HONEST_REPORT)
    const user = await openVideoReview(decoder)

    uploadVideo()
    await screen.findByRole('button', { name: '取消点评' }, { timeout: 8000 })
    await expect.poll(() => [...server.state.videoArchives.values()][0]?.jobs.length ?? 0).toBe(1)
    const job = [...server.state.videoArchives.values()][0].jobs[0]
    server.runVideoReviewJob(job.id)

    const stopButton = await screen.findByRole('button', { name: '停止等待' }, { timeout: 8000 })
    await user.click(stopButton)
    expect(await screen.findByText('已停止等待 K3 老师的细评；结果出来后会在「练习点评记录」里更新。', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '节奏很稳，音准还有进步空间' })).toBeInTheDocument()
    // running 任务不承诺取消:任务仍在服务端执行
    expect([...server.state.videoArchives.values()][0].jobs[0].status).toBe('running')
  }, 30000)

  it('任务失败时原样展示服务端说明，本地报告不受影响', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.setAutoVideoReview({ kind: 'fail', errorCode: 'outcome-unknown', errorMessage: '点评结果未知：用量可能已消耗，请稍后在记录里确认或重新提交' })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    mockedAnalyze.mockReturnValue(HONEST_REPORT)
    await openVideoReview(decoder)

    uploadVideo()
    expect(await screen.findByText('点评结果未知：用量可能已消耗，请稍后在记录里确认或重新提交', {}, { timeout: 8000 })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '节奏很稳，音准还有进步空间' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'K3 老师细评' })).toBeNull()
  })

  it('云端连不上(建档失败)时降级为一行弱提示，本地报告不受影响，且不提示填 Key', async () => {
    // 不安装 mock 服务端:POST /videos 走默认路由 404 → 云端不可用
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    mockedAnalyze.mockReturnValue(HONEST_REPORT)
    await openVideoReview(decoder)

    uploadVideo()
    expect(await screen.findByText('K3 老师现在不在线，下面是练吉他本地分析的结果')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '节奏很稳，音准还有进步空间' })).toBeInTheDocument()
    expect(screen.getByText('弹得好的地方')).toBeInTheDocument()
    expect(screen.queryByText(/Kimi Key|去设置/)).toBeNull()
  })

  it('超过 100MB 的视频跳过云端存档与 K3，直接给出本地分析', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    mockedAnalyze.mockReturnValue(HONEST_REPORT)
    await openVideoReview(decoder)

    const big = new File([new Uint8Array(8)], 'long-take.mp4', { type: 'video/mp4' })
    Object.defineProperty(big, 'size', { value: 101 * 1024 * 1024 })
    fireEvent.change(screen.getByLabelText('选择弹奏视频'), { target: { files: [big] } })

    expect(await screen.findByText('K3 老师现在不在线，下面是练吉他本地分析的结果')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '节奏很稳，音准还有进步空间' })).toBeInTheDocument()
    // 100MB 以上不建档、不上传、不提交任务
    expect(server.calls.filter((call) => call.path.startsWith('/api/v1/videos') && call.method !== 'GET')).toHaveLength(0)
    expect(mockedAnalyze).toHaveBeenCalledTimes(1)
  })

  it('刷新恢复:记录卡显示「AI 点评中…」，任务落终态后自动更新为点评结果', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    mockedAnalyze.mockReturnValue(HONEST_REPORT)
    const user = await openVideoReview(decoder)

    uploadVideo()
    await screen.findByRole('button', { name: '取消点评' }, { timeout: 8000 })
    await expect.poll(() => [...server.state.videoArchives.values()][0]?.jobs.length ?? 0).toBe(1)
    const job = [...server.state.videoArchives.values()][0].jobs[0]

    // 模拟刷新:卸载后重渲染(P12 hash 路由刷新保留当前页,直接落回视频点评页)
    cleanup()
    render(<App videoDecoder={decoder} />)
    const section = await screen.findByRole('region', { name: '练习点评记录' }, { timeout: 8000 })
    expect(section.textContent).toContain('AI 点评中…')

    server.succeedVideoReviewJob(job.id, CLOUD_REVIEW)
    await screen.findByText('AI 已点评', {}, { timeout: 8000 })
    expect(section.textContent).toContain('整体很认真，左手按弦还可以更稳。')
  })

  it('练习点评记录:服务端历史跨设备可见,unknown 状态与点评弹窗', async () => {
    /* 换设备场景:本机没有任何存档,历史完全来自服务端 video_reviews(2026-09-14 需求)。
       P1:filePath=null 且 mediaState=unknown(旧版只存了评语)→ 显示「本记录只保存了点评」,
       绝不显示「已超过 7 天被自动清理」(那是错误推断)。 */
    mockApiFetch((path, method) => {
      if (path === '/api/v1/videos' && method === 'GET') {
        return new Response(JSON.stringify({ videos: [{
          id: 'srv-v1', title: 'cloud-take.mp4', status: 'submitted', filePath: null,
          aiComment: '这一遍弹得很投入',
          aiReview: {
            summary: '这一遍弹得很投入',
            strengths: [{ title: '节奏很稳', detail: '00:12 起全程节奏稳定，没有抢拍。' }],
            improvements: [{ title: '左手再靠近品丝', detail: '00:30 的按弦位置偏远，靠近品丝声音会更亮。' }],
          },
          teacherComment: '有进步，继续加油',
          mediaState: 'unknown',
          mediaCleanedAt: null,
          learnerReadAt: null,
          createdAt: '2026-09-10T08:00:00.000Z',
        }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return undefined
    })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    await openVideoReview(decoder)

    // 服务端历史出现在「练习点评记录」:文件名(去扩展名展示)、老师评语、unknown 精确状态
    const section = await screen.findByRole('region', { name: '练习点评记录' })
    expect(section.textContent).toContain('cloud-take')
    expect(section.textContent).not.toContain('cloud-take.mp4')
    expect(section.textContent).toContain('本记录只保存了点评')
    expect(section.textContent).not.toContain('已超过 7 天')
    expect(section.textContent).toContain('老师评语：有进步，继续加油')
    expect(section.textContent).toContain('老师已点评')
    // 政策说明只在顶部出现一次
    expect(section.textContent?.match(/云端视频默认保留 7 天，点评继续保存。/g)).toHaveLength(1)

    // 「查看点评」弹窗:标题「本次练习点评」+ 文件名日期 + 全量内容;正文点击不关闭
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '查看点评' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('本次练习点评')
    expect(dialog.textContent).toContain('cloud-take')
    expect(dialog.textContent).not.toContain('cloud-take.mp4')
    expect(dialog.textContent).toContain('这一遍弹得很投入')
    expect(dialog.textContent).toContain('节奏很稳')
    expect(dialog.textContent).toContain('00:12 起全程节奏稳定，没有抢拍。')
    expect(dialog.textContent).toContain('左手再靠近品丝')
    expect(dialog.textContent).toContain('00:30 的按弦位置偏远，靠近品丝声音会更亮。')
    expect(dialog.textContent).toContain('老师评语')
    expect(within(dialog).getByText('K3 点评和 AI 分析仅供练习参考，不是老师的结论；老师评语会单独标注。')).toBeVisible()
    expect(within(dialog).getByRole('heading', { name: '老师评语' }).parentElement).toHaveTextContent('有进步，继续加油')

    // 正文点击不关闭;关闭按钮 44×44 可关
    await user.click(screen.getByText('00:30 的按弦位置偏远，靠近品丝声音会更亮。'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '关闭点评' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('练习点评记录:expired 与 unknown 精确区分;待老师点评三态;新点评已读去重', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/videos' && method === 'GET') {
        return new Response(JSON.stringify({ videos: [
          {
            id: 'srv-exp', title: 'week-ago.mp4', status: 'submitted', filePath: null,
            aiComment: '上周的练习', aiReview: null, teacherComment: null,
            mediaState: 'expired', mediaCleanedAt: '2026-09-08T00:00:00.000Z', learnerReadAt: null,
            createdAt: '2026-09-01T08:00:00.000Z',
          },
          {
            id: 'srv-old', title: 'legacy.mp4', status: 'submitted', filePath: null,
            aiComment: '旧版只有评语', aiReview: null, teacherComment: null,
            mediaState: 'unknown', mediaCleanedAt: null, learnerReadAt: null,
            createdAt: '2026-08-20T08:00:00.000Z',
          },
        ] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (path === '/api/v1/videos/srv-exp/read' && method === 'POST') {
        return new Response(JSON.stringify({ video: { id: 'srv-exp', learnerReadAt: '2026-09-15T01:00:00.000Z' } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return undefined
    })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    await openVideoReview(decoder)

    const section = await screen.findByRole('region', { name: '练习点评记录' })
    expect(section.textContent).toContain('云端视频已到期')
    expect(section.textContent).toContain('本记录只保存了点评')
    expect(section.textContent).not.toContain('已超过 7 天')
    // 已提交但未点评 → 待老师点评(不再逐条「老师还没写,再等等哦」)
    expect(section.textContent).toContain('待老师点评')
    expect(section.textContent).not.toContain('再等等哦')
    // 未读 → 新点评角标;打开详情标记已读后该卡角标消失(另一条未读仍保留)
    expect(section.textContent?.match(/新点评/g)).toHaveLength(2)
    const user = userEvent.setup()
    await user.click(screen.getAllByRole('button', { name: '查看点评' })[0])
    await screen.findByRole('dialog')
    await user.click(screen.getByRole('button', { name: '关闭点评' }))
    await screen.findByText('旧版只有评语')
    expect(section.textContent?.match(/新点评/g)).toHaveLength(1)
  })

  it('练习点评记录:本机存档与服务端记录按 serverId 合并为一张卡', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/videos' && method === 'GET') {
        return new Response(JSON.stringify({ videos: [{
          id: 'srv-merge', title: 'merge-take.mp4', status: 'submitted', filePath: null,
          aiComment: '合并记录摘要', aiReview: null, teacherComment: null,
          mediaState: 'expired', mediaCleanedAt: '2026-09-08T00:00:00.000Z', learnerReadAt: null,
          createdAt: '2026-09-01T08:00:00.000Z',
        }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return undefined
    })
    // 本机 IndexedDB 里的同一视频(已回写 serverId):两张卡必须合并成一张
    await putRecord('videos', {
      id: 'u:ken:local-v1', kind: 'practice', fileName: 'merge-take.mp4', mimeType: 'video/mp4',
      uploadedAt: '2026-09-01T08:00:00.000Z', sizeBytes: 1024,
      video: new Blob([new Uint8Array(8)], { type: 'video/mp4' }),
      serverId: 'srv-merge',
    })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    await openVideoReview(decoder)

    const section = await screen.findByRole('region', { name: '练习点评记录' })
    expect(section.textContent?.match(/merge-take/g)).toHaveLength(1)
    expect(section.textContent).not.toContain('.mp4')
    // 本机仍可播放 + 云端到期补充说明
    expect(section.textContent).toContain('云端视频已到期，本机仍可播放')
  })

  it('练习点评记录:默认 10 条,加载更多', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({
      id: `srv-page-${index}`, title: `take-${String(index).padStart(2, '0')}.mp4`, status: 'submitted', filePath: null,
      aiComment: `第 ${index} 条摘要`, aiReview: null, teacherComment: null,
      mediaState: 'unknown', mediaCleanedAt: null, learnerReadAt: '2026-09-01T00:00:00.000Z',
      createdAt: `2026-09-${String(index + 1).padStart(2, '0')}T08:00:00.000Z`,
    }))
    mockApiFetch((path, method) => {
      if (path === '/api/v1/videos' && method === 'GET') {
        return new Response(JSON.stringify({ videos: rows }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return undefined
    })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    const user = await openVideoReview(decoder)

    const section = await screen.findByRole('region', { name: '练习点评记录' })
    expect(section.textContent).toContain('take-11')
    expect(section.textContent).not.toContain('take-00')
    await user.click(screen.getByRole('button', { name: /加载更多/ }))
    expect(section.textContent).toContain('take-00')
  })

  it('贝司/失真连续音频自动触发云端五维专业简评卡，无双卡纪念按钮，支持一键带明日微练习去练习室', async () => {
    const bassReview = {
      instrument: 'bass' as const,
      playGrade: 'effective_play' as const,
      isValidPlay: true,
      overallScore: 86,
      summary: '0:04 低频轮指律动稳健，左手一指一品展开清晰。',
      dimensions: [
        { key: 'posture_hands' as const, score: 4, label: '一指一品较规整' },
        { key: 'intonation' as const, score: 5, label: '根音落点扎实' },
        { key: 'rhythm_groove' as const, score: 4, label: '低频律动稳健' },
        { key: 'tone_clean' as const, score: 4, label: '护弦消音干净' },
        { key: 'fluency' as const, score: 4, label: '换弦衔接自然' },
      ],
      strengths: [{ title: '右手轮指均匀', detail: '0:08 连续八分音符颗粒一致。' }],
      improvements: [{ title: '收紧空弦护弦', detail: '0:15 换弦时用食指指腹贴住低音弦消音。' }],
      tomorrowDrill: { bpm: 64, durationMin: 4, drill: '四分音符护弦轮拨' },
    }
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.setAutoVideoReview({ kind: 'succeed', review: bassReview })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    // 模拟贝司/失真视频：本机单音起音检测为 0，但有明显持续声音活动(voicedRatio=0.62)
    mockedAnalyze.mockReturnValue({
      ...SILENT_REPORT,
      metrics: {
        ...SILENT_REPORT.metrics,
        durationSeconds: 11.2,
        voicedRatio: 0.62,
        onsetCount: 0,
        longestRunSeconds: 7.4,
      },
    })
    const user = await openVideoReview(decoder)

    uploadVideo('bass-groove.mp4')
    const k3Section = await screen.findByRole('region', { name: 'K3 老师细评' }, { timeout: 8000 })
    expect(k3Section).toHaveTextContent('电贝司')
    expect(k3Section).toHaveTextContent('86')
    expect(k3Section).toHaveTextContent('持琴与手型')
    expect(k3Section).toHaveTextContent('音准')
    expect(k3Section).toHaveTextContent('节奏律动')
    expect(k3Section).toHaveTextContent('音色干净度')
    expect(k3Section).toHaveTextContent('连贯性')
    expect(k3Section).toHaveTextContent('一指一品较规整')
    expect(within(k3Section).getByRole('button', { name: '▶ 0:08' })).toBeInTheDocument()
    expect(within(k3Section).getByRole('button', { name: '▶ 0:15' })).toBeInTheDocument()
    expect(k3Section).toHaveTextContent('明日微练习 · 64 BPM · 4 分钟')
    expect(k3Section).toHaveTextContent('四分音符护弦轮拨')
    // 需求 1 下线双卡纪念入口：视频报告页不再出现「生成双卡纪念」按钮
    expect(screen.queryByRole('button', { name: /生成双卡纪念/ })).toBeNull()

    // 一键「去练习室开练」：写入 preset 并带入练习室
    await user.click(within(k3Section).getByRole('button', { name: '去练习室开练' }))
    expect(window.location.hash).toBe('#practice')
    expect(await screen.findByText(/四分音符护弦轮拨.*64 BPM.*4 分钟/)).toBeInTheDocument()
  })

  it('防幻觉 UI:no_play 无效弹奏诚实展示「未检测到有效弹奏」，不展示分数/五维/表扬', async () => {
    const noPlayReview = {
      instrument: 'unknown' as const,
      playGrade: 'no_play' as const,
      isValidPlay: false,
      overallScore: 95, // 故意夹带脏分测试前端清洗防线
      summary: '未检测到有效弹奏，视频中未出现按弦与稳定琴声。',
      dimensions: [{ key: 'intonation' as const, score: 5, label: '不应展示' }],
      strengths: [{ title: '编造表扬', detail: '0:03 不应展示' }],
      improvements: [{ title: '调整镜头重录', detail: '0:01 将左右手完整入镜并弹奏 10 秒以上。' }],
      tomorrowDrill: { bpm: 70, durationMin: 5, drill: '不应展示' },
    }
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.setAutoVideoReview({ kind: 'succeed', review: noPlayReview })
    const decoder = vi.fn(async () => { throw new Error('mov decode skipped') })
    await openVideoReview(decoder)

    uploadVideo('empty-room.mov')
    const k3Section = await screen.findByRole('region', { name: 'K3 老师细评' }, { timeout: 8000 })
    expect(k3Section).toHaveTextContent('未检测到有效弹奏')
    expect(k3Section).not.toHaveTextContent('95')
    expect(k3Section).not.toHaveTextContent('值得表扬')
    expect(k3Section).not.toHaveTextContent('不应展示')
    expect(within(k3Section).queryByRole('button', { name: '去练习室开练' })).toBeNull()
    expect(screen.queryByRole('button', { name: /生成双卡纪念/ })).toBeNull()
  })

  it('练习点评记录:历史卡直接展示乐器徽章、评分与一句话简评，弹窗完整展示五维评估与明日微练习', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/videos' && method === 'GET') {
        return new Response(JSON.stringify({ videos: [{
          id: 'srv-elec', title: 'riff-take.mp4', status: 'submitted', filePath: null,
          aiComment: '0:05 拨片交替清晰，清音干净利落。',
          aiReview: {
            instrument: 'electric_guitar',
            playGrade: 'effective_play',
            isValidPlay: true,
            overallScore: 89,
            summary: '0:05 拨片交替清晰，清音干净利落。',
            dimensions: [
              { key: 'posture_hands', score: 5, label: '拨片角度稳定' },
              { key: 'intonation', score: 4, label: '揉弦音准稳' },
              { key: 'rhythm_groove', score: 5, label: '切分律动紧凑' },
              { key: 'tone_clean', score: 4, label: '失真护弦干净' },
              { key: 'fluency', score: 4, label: '把位切换连贯' },
            ],
            strengths: [{ title: '清音颗粒清晰', detail: '0:05 交替拨弦力度均衡。' }],
            improvements: [{ title: '收住尾音杂音', detail: '0:12 换把前先轻触低音弦止音。' }],
            tomorrowDrill: { bpm: 76, durationMin: 3, drill: '清音交替拨弦护弦练习' },
          },
          teacherComment: null,
          mediaState: 'unknown',
          mediaCleanedAt: null,
          learnerReadAt: '2026-09-10T09:00:00.000Z',
          createdAt: '2026-09-10T08:00:00.000Z',
        }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return undefined
    })
    const decoder = vi.fn(async () => ({ samples: new Float32Array(2048), sampleRate: 44100 }))
    const user = await openVideoReview(decoder)

    const section = await screen.findByRole('region', { name: '练习点评记录' })
    expect(section.textContent).toContain('⚡ 电吉他')
    expect(section.textContent).toContain('89 / 100')
    expect(section.textContent).toContain('0:05 拨片交替清晰，清音干净利落。')

    await user.click(screen.getByRole('button', { name: '查看点评' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('电吉他')
    expect(dialog.textContent).toContain('89')
    expect(dialog.textContent).toContain('拨片角度稳定')
    expect(dialog.textContent).toContain('明日微练习 · 76 BPM · 3 分钟')
    expect(within(dialog).getByRole('button', { name: '去练习室开练' })).toBeInTheDocument()
  })
})
