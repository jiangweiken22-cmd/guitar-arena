import { describe, expect, it, vi } from 'vitest'

import { buildPosterCopy, composePracticePoster, POSTER_SIZE } from './composer'

type MockContext = CanvasRenderingContext2D & {
  fillText: ReturnType<typeof vi.fn>
  strokeRect: ReturnType<typeof vi.fn>
  drawImage: ReturnType<typeof vi.fn>
}

function createMockContext(): MockContext {
  return {
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    measureText: (text: string) => ({ width: String(text).length }),
    set fillStyle(_: string) {},
    set strokeStyle(_: string) {},
    set lineWidth(_: number) {},
    set font(_: string) {},
    set globalAlpha(_: number) {},
    set textAlign(_: string) {},
    set textBaseline(_: string) {},
  } as unknown as MockContext
}

async function withMockCanvas(context: MockContext, run: () => Promise<void>): Promise<void> {
  const previousDocument = globalThis.document
  const previousBitmap = globalThis.createImageBitmap
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => ({ width: 0, height: 0, getContext: () => context, toBlob: (done: BlobCallback) => done(new Blob()) }) },
  })
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async () => ({ width: 720, height: 1280, close: vi.fn() }) })
  try {
    await run()
  } finally {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument })
    if (previousBitmap) Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: previousBitmap })
    else delete (globalThis as { createImageBitmap?: typeof createImageBitmap }).createImageBitmap
  }
}

const drawnTexts = (context: MockContext) => context.fillText.mock.calls.map((call) => String(call[0]))

describe('poster composer', () => {
  it('keeps the fixed reference size and readable practice copy', () => {
    expect(POSTER_SIZE).toEqual({ width: 1440, height: 2560 })
    expect(buildPosterCopy({ theme: '疯狂动物城', date: '2026年8月22日', score: 86, accuracy: 88 })).toMatchObject({
      title: '今日吉他练习',
      theme: '疯狂动物城',
      themeTag: '《疯狂动物城》主题',
      score: 86,
      accuracy: 88,
      scoreLabel: '最终评分 86 分',
      accuracyLabel: '准确率 88%',
    })
  })

  it('clamps invalid scores instead of allowing broken poster text', () => {
    expect(buildPosterCopy({ theme: '哪吒', date: '今天', score: 140, accuracy: -4 })).toMatchObject({
      score: 100,
      accuracy: 0,
      scoreLabel: '最终评分 100 分',
      accuracyLabel: '准确率 0%',
    })
  })

  it('labels a deliberately unscored session instead of inventing zero', () => {
    expect(buildPosterCopy({ theme: '哪吒', date: '今天', score: null, accuracy: null })).toMatchObject({
      score: null,
      accuracy: null,
      scoreLabel: '最终评分 待补充',
      accuracyLabel: '准确率 待补充',
    })
  })

  it('labels the evidence source without implying unsupported guitar recognition', () => {
    expect(buildPosterCopy({ theme: '哪吒', date: '今天', score: 88, accuracy: 90, evidenceLabel: '自动分析：单音音高与旋律衔接' })).toMatchObject({
      evidenceLabel: '自动分析：单音音高与旋律衔接',
    })
    expect(buildPosterCopy({ theme: '哪吒', date: '今天', score: null, accuracy: null, evidenceLabel: '用户自记录，未自动评分' })).toMatchObject({
      evidenceLabel: '用户自记录，未自动评分',
    })
  })

  it('keeps long feedback copy intact for the canvas line wrapper', () => {
    const long = '第 4 小节的节奏略快，请回到这里放慢速度，先确保每个音都清晰，再逐步恢复原速度。'
    expect(buildPosterCopy({ theme: '冰雪奇缘', date: '今天', score: 80, accuracy: 90, summary: long }).summary).toBe(long)
  })

  it('derives the next-goal line from advice and never fabricates one', () => {
    expect(buildPosterCopy({ theme: '哪吒', date: '今天', score: null, accuracy: null, advice: '保持均匀节奏。' }).goal)
      .toBe('下次试试：保持均匀节奏。')
    expect(buildPosterCopy({ theme: '哪吒', date: '今天', score: null, accuracy: null, advice: '下次先慢速过一遍。' }).goal)
      .toBe('下次先慢速过一遍。')
    expect(buildPosterCopy({ theme: '哪吒', date: '今天', score: 70, accuracy: 80, goal: '把《小星星》第一段连起来。' }).goal)
      .toBe('把《小星星》第一段连起来。')
    expect(buildPosterCopy({ theme: '哪吒', date: '今天', score: null, accuracy: null }).goal)
      .toBe('下次试试：放慢一点，给每个音留出准备时间。')
  })

  it('derives the weekday for the date plaque and tolerates unparseable dates', () => {
    expect(buildPosterCopy({ theme: '哪吒', date: '2026年8月25日', score: null, accuracy: null }).weekday).toBe('星期二')
    expect(buildPosterCopy({ theme: '哪吒', date: '2026-08-24', score: null, accuracy: null }).weekday).toBe('星期一')
    expect(buildPosterCopy({ theme: '哪吒', date: '今天', score: null, accuracy: null }).weekday).toBe('')
  })

  it('draws the template layout with plaques, panel copy and the equipped star frame', async () => {
    const context = createMockContext()
    await withMockCanvas(context, async () => {
      await composePracticePoster(new Blob(), { theme: '疯狂动物城', date: '2026年8月25日', score: 90, accuracy: 90, starFrame: true })
    })
    const texts = drawnTexts(context)
    expect(texts).toContain('今日吉他练习')
    expect(texts).toContain('《疯狂动物城》主题')
    expect(texts).toContain('2026年8月25日')
    expect(texts).toContain('星期二')
    expect(texts).toContain('♪ 今日表现')
    expect(texts).toContain('★ 需要改进')
    expect(texts).toContain('⌖ 下次目标')
    expect(texts).toContain('最终评分')
    expect(texts).toContain('90')
    expect(texts).toContain('分')
    expect(texts).toContain('准确率')
    expect(texts).toContain('90%')
    expect(texts).toContain('用户自记录，未自动评分')
    expect(context.strokeRect).toHaveBeenNthCalledWith(1, 16, 16, POSTER_SIZE.width - 32, POSTER_SIZE.height - 32)
    expect(context.strokeRect).toHaveBeenNthCalledWith(2, 50, 50, POSTER_SIZE.width - 100, POSTER_SIZE.height - 100)
  })

  it('shows 待补充 for missing score and accuracy instead of inventing numbers', async () => {
    const context = createMockContext()
    await withMockCanvas(context, async () => {
      await composePracticePoster(new Blob(), { theme: '哪吒', date: '今天', score: null, accuracy: null })
    })
    const texts = drawnTexts(context)
    expect(texts.filter((text) => text === '待补充')).toHaveLength(2)
    expect(texts).not.toContain('0')
    expect(context.strokeRect).not.toHaveBeenCalled()
  })
})
