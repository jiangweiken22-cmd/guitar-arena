import { useLayoutEffect } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Skills, SkillIllustration } from './Skills'
import { createProgress } from '../domain/progress'
import { TECHNIQUES } from '../domain/skills'
import { fetchSkillsOverview, type SkillOverviewItem } from '../lib/api/skills'
import i18n from '../i18n'

vi.mock('../lib/api/skills', async (importOriginal) => ({ ...await importOriginal<typeof import('../lib/api/skills')>(), fetchSkillsOverview: vi.fn() }))
vi.mock('../lib/api/teacher', async (importOriginal) => ({ ...await importOriginal<typeof import('../lib/api/teacher')>(), fetchReferenceVideos: vi.fn().mockResolvedValue([]) }))

const ICON = './assets/generated/prototype-skill-card-single-note-20261001-transparent'
const ILLUSTRATION = './assets/generated/prototype-skill-ill-single-note-20261001-transparent'
const DESKTOP_QUERY = '(min-width: 1024px)'
const PAD_QUERY = '(min-width: 768px) and (min-height: 501px)'
const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
type Layout = 'phone' | 'pad' | 'desktop'

function mockViewport(initial: Layout) {
  const queries = new Map<string, { matches: boolean; listeners: Set<(event: MediaQueryListEvent) => void> }>()
  let layout = initial
  const matches = (query: string) => query === DESKTOP_QUERY ? layout === 'desktop' : query === PAD_QUERY && layout !== 'phone'
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: vi.fn((query: string) => {
    if (!queries.has(query)) queries.set(query, { matches: matches(query), listeners: new Set() })
    const state = queries.get(query)!
    return {
      get matches() { return state.matches },
      media: query,
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => state.listeners.add(listener),
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => state.listeners.delete(listener),
    }
  }) })
  return (next: Layout) => act(() => {
    layout = next
    for (const [query, state] of queries) {
      const nextMatches = matches(query)
      if (state.matches === nextMatches) continue
      state.matches = nextMatches
      for (const listener of state.listeners) listener({ matches: nextMatches, media: query } as MediaQueryListEvent)
    }
  })
}

async function renderSkills() {
  const progress = { ...createProgress(), passedScoreKeysByTechnique: { 'single-note': ['old-local-pass'] } }
  const view = render(<Skills progress={progress} update={vi.fn()} onBack={vi.fn()} onVideo={vi.fn()} onTeacherBoard={vi.fn()} onFullTree={vi.fn()} />)
  await screen.findByText('单音音高', { selector: '.sd-skill-name' })
  return view
}

describe('技能页按视口挂载图片与原图回退', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await i18n.changeLanguage('zh')
    window.sessionStorage.setItem('tingxian-auth', 'ken')
    window.localStorage.setItem('tingxian-active-account', 'ken')
    const technique = TECHNIQUES[0]
    const skill: SkillOverviewItem = {
      ...technique, isComposite: false, verification: 'pending-confirm', involved: false, practicing: true,
      mastered: false, state: 'practicing', tier: null, teacherTier: null, selfTier: null,
      practice: { count: 2, sessionCount: 2, evidenceCount: 0, minutes: 10 }, nextTier: null,
      lastEvidence: null, prerequisites: [], prerequisitesMet: true,
    }
    vi.mocked(fetchSkillsOverview).mockResolvedValue({ skills: [skill], currentScore: { id: 'current', title: '图片回归练习曲', techniqueCandidates: ['single-note'] } })
  })

  afterEach(() => {
    cleanup()
    if (matchMediaDescriptor) Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
    else Reflect.deleteProperty(window, 'matchMedia')
  })

  it('手机只挂载一份192px技能图标，不请求隐藏插画或入口图，掌握仍以服务端状态为准', async () => {
    mockViewport('phone')
    const { container } = await renderSkills()
    const node = container.querySelector('.sd-skill-node')!
    expect(node.querySelectorAll('img')).toHaveLength(1)
    expect(node.querySelector('.sd-skill-icon')).toHaveAttribute('src', `${ICON}-192.webp`)
    expect(container.querySelector('.sk-node-ill')).toBeNull()
    expect(container.querySelector('.sk-entry-art')).toBeNull()
    expect(node).toHaveAttribute('data-progress-state', 'practicing')
    expect(node).not.toHaveClass('is-lit')
    expect(node).toHaveTextContent('上传演奏视频后由 AI 或老师复核')
    expect(screen.getByText('识别仅作练习提示，点亮与升级以演奏视频分析或老师复核为准。')).toBeInTheDocument()
  })

  it('Pad只挂载一份响应式技能插画，不挂载手机图标或桌面入口图', async () => {
    mockViewport('pad')
    const { container } = await renderSkills()
    const node = container.querySelector('.sd-skill-node')!
    const illustration = node.querySelector('.sk-node-ill')!
    expect(node.querySelectorAll('img')).toHaveLength(1)
    expect(node.querySelector('.sd-skill-icon')).toBeNull()
    expect(illustration).toHaveAttribute('src', `${ILLUSTRATION}-768.webp`)
    expect(illustration.getAttribute('srcset')).toContain(`${ILLUSTRATION}-384.webp 384w`)
    expect(illustration.getAttribute('srcset')).toContain(`${ILLUSTRATION}-768.webp 768w`)
    expect(illustration.getAttribute('sizes')).toBeTruthy()
    expect(container.querySelector('.sk-entry-art')).toBeNull()
  })

  it('桌面挂载一份响应式插画和两张lazy入口WebP', async () => {
    mockViewport('desktop')
    const { container } = await renderSkills()
    const node = container.querySelector('.sd-skill-node')!
    expect(node.querySelectorAll('img')).toHaveLength(1)
    expect(node.querySelector('.sd-skill-icon')).toBeNull()
    expect(node.querySelector('.sk-node-ill')).toHaveAttribute('src', `${ILLUSTRATION}-768.webp`)
    const entries = Array.from(container.querySelectorAll('.sk-entry-art'))
    expect(entries.map((image) => image.getAttribute('src'))).toEqual([
      './assets/generated/skills-tree-card-20260930-448.webp',
      './assets/generated/skills-teacher-card-20260930-448.webp',
    ])
    for (const image of entries) expect(image).toHaveAttribute('loading', 'lazy')
  })

  it('断点change会切换图片挂载，同时保留技能状态且无需重新读取服务端', async () => {
    const resize = mockViewport('phone')
    const { container } = await renderSkills()
    const node = container.querySelector('.sd-skill-node')!
    const calls = vi.mocked(fetchSkillsOverview).mock.calls.length
    resize('desktop')
    expect(node.querySelectorAll('img')).toHaveLength(1)
    expect(node.querySelector('.sd-skill-icon')).toBeNull()
    expect(node.querySelector('.sk-node-ill')).toBeInTheDocument()
    expect(container.querySelectorAll('.sk-entry-art')).toHaveLength(2)
    resize('pad')
    expect(node.querySelector('.sk-node-ill')).toBeInTheDocument()
    expect(container.querySelector('.sk-entry-art')).toBeNull()
    resize('phone')
    expect(node.querySelectorAll('img')).toHaveLength(1)
    expect(node.querySelector('.sd-skill-icon')).toHaveAttribute('src', `${ICON}-192.webp`)
    expect(node.querySelector('.sk-node-ill')).toBeNull()
    expect(container.querySelector('.sk-entry-art')).toBeNull()
    expect(node).toHaveAttribute('data-progress-state', 'practicing')
    expect(node).not.toHaveClass('is-lit')
    expect(fetchSkillsOverview).toHaveBeenCalledTimes(calls)
  })

  it('图标派生WebP失败时依次回到原透明PNG和旧版图片', async () => {
    mockViewport('phone')
    const { container } = await renderSkills()
    const icon = container.querySelector('.sd-skill-icon')!
    fireEvent.error(icon)
    expect(icon).toHaveAttribute('src', `${ICON}.png`)
    fireEvent.error(icon)
    expect(icon).toHaveAttribute('src', './assets/generated/skill-single-note-20260907.webp')
  })

  it('插画派生WebP失败后清除srcSet并保留原图、旧版及入口图回退链', async () => {
    mockViewport('desktop')
    const { container } = await renderSkills()
    const illustration = container.querySelector('.sk-node-ill')!
    fireEvent.error(illustration)
    expect(illustration).toHaveAttribute('src', `${ILLUSTRATION}.png`)
    expect(illustration.getAttribute('srcset')).toBeFalsy()
    fireEvent.error(illustration)
    expect(illustration).toHaveAttribute('src', './assets/generated/prototype-skill-ill-single-note-20261001.png')
    fireEvent.error(illustration)
    expect(illustration).toHaveAttribute('src', './assets/generated/ill-skill-single-note-20260910.webp')
    const [tree, teacher] = Array.from(container.querySelectorAll('.sk-entry-art'))
    fireEvent.error(tree)
    fireEvent.error(teacher)
    expect(tree).toHaveAttribute('src', './assets/generated/skills-tree-card-20260930.png')
    expect(teacher).toHaveAttribute('src', './assets/generated/skills-teacher-card-20260930.png')
  })

  it('插画在挂载 passive effect 前失败时仍清除派生srcSet', () => {
    function FailDuringCommit() {
      useLayoutEffect(() => {
        document.querySelector<HTMLImageElement>('.sk-node-ill')!.dispatchEvent(new Event('error'))
      }, [])
      return <SkillIllustration className="sk-node-ill" srcs={[`${ILLUSTRATION}.png`]} sizes="45vw" alt="" />
    }
    const { container } = render(<FailDuringCommit />)
    const illustration = container.querySelector('.sk-node-ill')!
    expect(illustration).toHaveAttribute('src', `${ILLUSTRATION}.png`)
    expect(illustration.getAttribute('srcset')).toBeFalsy()
  })
})
