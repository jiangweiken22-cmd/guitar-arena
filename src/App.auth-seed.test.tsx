import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { clearLocalData, getRecord, getRecordAny, putRecord } from './lib/db'
import { BEETHOVEN_9_MEASURES, BEETHOVEN_9_TARGETS } from './data/beethoven9'
import { beginSession } from './domain/accounts'
import { seedCurrentScoreForTest } from './test/seedScore'
import { seedExampleScoreIfNeeded } from './views/shared'

type SeededScoreRecord = {
  id: string
  title: string
  sourceFileName: string
  sourceImage?: Blob
  createdAt: string
  scoreKey?: string
  detectedTechniqueIds?: string[]
  verifiableTechniqueIds?: string[]
  reviewHistory?: unknown[]
  confirmedFingerings?: Record<string, unknown>
  draft: {
    title: string
    tuning: string
    notation?: string
    tempoBpm?: number
    beatsPerBar?: number
    provenance?: { providerId: string; modelVersion?: string; inputHash: string }
    events: Array<{ id: string; bar: number; beat: number; kind: string; strings: number[] | null; frets: number[] | null; reviewState?: string; durationBeats?: number }>
  }
}

describe('登录门', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.removeItem('tingxian-auth')
  })

  afterEach(() => cleanup())

  it('未登录时只渲染登录页，看不到主界面', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '练吉他' })).toBeInTheDocument()
    expect(screen.getByLabelText('用户名')).toBeInTheDocument()
    expect(screen.getByLabelText('密码')).toBeInTheDocument()
    expect(screen.queryByText('今天，听见一点进步')).toBeNull()
  })

  it('错误密码给出中文提示并留在登录页', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '练吉他' })

    await user.type(screen.getByLabelText('用户名'), 'ken')
    await user.type(screen.getByLabelText('密码'), '000000')
    await user.click(screen.getByRole('button', { name: '登录' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('用户名或密码不对，再试一次吧。')
    expect(screen.queryByText('今天，听见一点进步')).toBeNull()
    expect(window.sessionStorage.getItem('tingxian-auth')).toBeNull()
  })

  it('ken / 123456 放行并写入 sessionStorage；无曲谱时与其他账号一样先见首谱引导', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '练吉他' })

    await user.type(screen.getByLabelText('用户名'), 'ken')
    await user.type(screen.getByLabelText('密码'), '123456')
    await user.click(screen.getByRole('button', { name: '登录' }))

    // 统一规则：任何没有曲谱的学员账号（含 ken）都先看到首谱引导，无账号特判
    expect(await screen.findByText(/先上传一张你正在练的曲谱照片/)).toBeInTheDocument()
    expect(window.sessionStorage.getItem('tingxian-auth')).toBe('ken')
  })

  it('sessionStorage 已有登录标记时直接放行，不再要求输入', async () => {
    beginSession('ken')
    await seedCurrentScoreForTest()
    render(<App />)

    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(screen.queryByLabelText('密码')).toBeNull()
  })

  it('退出登录清除标记并回到登录页', async () => {
    beginSession('ken')
    await seedCurrentScoreForTest()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    // P12:退出登录移到设置页底部（账户与偏好设置 Tab 内）
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    await user.click(await screen.findByRole('button', { name: '退出登录' }))

    expect(await screen.findByRole('heading', { name: '练吉他' })).toBeInTheDocument()
    expect(window.sessionStorage.getItem('tingxian-auth')).toBeNull()
  })
})

describe('内置示例谱公共入口', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('ken')
  })

  afterEach(() => cleanup())

  it('没有曲谱的学员账号（含 ken）统一先看到首谱引导，而不是直接进首页', async () => {
    render(<App />)

    expect(await screen.findByText(/先上传一张你正在练的曲谱照片/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '先用《欢乐颂》示例谱开始' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '每天，听见一点进步' })).toBeNull()
  })

  it('结构化示例不依赖外部谱面图片即可进入首页', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: '先用《欢乐颂》示例谱开始' }))
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
  })

  it('seed 尚未落盘时切换账号，不会把示例曲谱写入任一错误账号', async () => {
    const pending = seedExampleScoreIfNeeded('ken')
    beginSession('test')
    await pending

    expect(await getRecord('scores', 'current')).toBeUndefined()
    expect(await getRecord('settings', 'seeded-example-score')).toBeUndefined()
    expect(await getRecordAny<SeededScoreRecord>('scores', 'u:test:current')).toBeUndefined()
    expect(await getRecordAny<SeededScoreRecord>('scores', 'u:ken:current')).toBeUndefined()
  })

  it('选择示例谱后写入一条与真实确认结构一致的《欢乐颂》曲目记录', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: '先用《欢乐颂》示例谱开始' }))
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    const record = await vi.waitFor(async () => {
      const saved = await getRecord<SeededScoreRecord>('scores', 'current')
      expect(saved).toBeDefined()
      return saved!
    })

    // 与真实「上传→识谱→确认」完全相同的字段结构
    expect(record.id).toBe('u:ken:current')
    expect(record.title).toBe('Beethoven · 欢乐颂')
    expect(record.sourceFileName).toBe('builtin-structured-score')
    expect(record.sourceImage).toBeUndefined()
    expect(typeof record.createdAt).toBe('string')
    expect(record.scoreKey).toMatch(/^[a-f0-9]{64}$/)
    expect(record.reviewHistory).toEqual([])
    expect(record.confirmedFingerings).toEqual({})

    // draft 为 V2 已确认谱面:17 小节、标准调弦、全部 confirmed
    expect(record.draft.title).toBe('Beethoven · 欢乐颂')
    expect(record.draft.tuning).toBe('standard')
    expect(record.draft.tempoBpm).toBe(120)
    expect(record.draft.beatsPerBar).toBe(4)
    expect(record.draft.provenance?.providerId).toBe('seeded-example')
    expect(record.draft.events.length).toBe(BEETHOVEN_9_TARGETS.length)
    expect(record.draft.events.every((event) => event.reviewState === 'confirmed' && event.kind === 'note')).toBe(true)
    expect(Math.max(...record.draft.events.map((event) => event.bar))).toBe(BEETHOVEN_9_MEASURES)

    // 技巧推断与真实确认流程同源
    expect(record.detectedTechniqueIds).toContain('single-note')
    expect(record.detectedTechniqueIds).toContain('open-string')
    expect(record.detectedTechniqueIds).toContain('string-change')
    expect(record.verifiableTechniqueIds).toEqual(['single-note', 'string-change'])

    // 版本标志:保证只种子一次
    await vi.waitFor(async () => {
      expect(await getRecord('settings', 'seeded-example-score')).toMatchObject({ id: 'u:ken:seeded-example-score', version: 1 })
    })
  })

  it('已有真实曲目时不显示首谱引导，也不覆盖用户记录', async () => {
    // 模拟“用户后来真实导入并确认”的曲目
    const userScore = {
      id: 'current',
      title: '我的真实导入曲',
      sourceFileName: 'mine.png',
      scoreKey: 'user-real-score',
      detectedTechniqueIds: ['single-note'],
      verifiableTechniqueIds: [],
      draft: {
        schemaVersion: 2,
        title: '我的真实导入曲', tuning: 'standard', notation: 'tab',
        provenance: { providerId: 'openai', inputHash: 'sha256:user' }, warnings: [],
        events: [{ id: 'n1', bar: 1, beat: 1, durationBeats: 1, kind: 'note', strings: [1], frets: [3], confidence: .95, reviewState: 'confirmed' }],
      },
      createdAt: '2026-08-30T00:00:00.000Z',
    }
    await putRecord('scores', userScore)
    await putRecord('settings', { id: 'seeded-example-score', version: 1 })

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(screen.queryByText(/先上传一张你正在练的曲谱照片/)).toBeNull()

    // 给种子逻辑足够的时间窗口,确认它确实没有改写用户记录
    await new Promise((resolve) => setTimeout(resolve, 200))
    const saved = await getRecord<SeededScoreRecord>('scores', 'current')
    expect(saved?.title).toBe('我的真实导入曲')
    expect(saved?.scoreKey).toBe('user-real-score')
    expect(saved?.draft.provenance?.providerId).toBe('openai')
  })
})
