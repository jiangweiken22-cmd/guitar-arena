import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Skills, SkillTreeFullPage, TeacherBoard } from './Skills'
import { createProgress } from '../domain/progress'
import { fetchSkillsOverview, type SkillGrowthState, type SkillOverviewItem } from '../lib/api/skills'
import { TECHNIQUES } from '../domain/skills'
import { SKILL_CARDS } from '../domain/skillChart'
import i18n from '../i18n'
import { fetchReferenceVideos } from '../lib/api/teacher'

vi.mock('../lib/api/skills', async (importOriginal) => ({ ...await importOriginal<typeof import('../lib/api/skills')>(), fetchSkillsOverview: vi.fn() }))
vi.mock('../lib/api/teacher', async (importOriginal) => ({ ...await importOriginal<typeof import('../lib/api/teacher')>(), fetchReferenceVideos: vi.fn().mockResolvedValue([]) }))

function skills(state: SkillGrowthState): SkillOverviewItem[] {
  return TECHNIQUES.map((technique) => ({ id: technique.id, name: technique.name, description: technique.description, group: technique.group, branch: technique.branch, isComposite: false, verification: 'pending-confirm', involved: state === 'involved', practicing: state === 'practicing', mastered: state === 'mastered', state, tier: state === 'mastered' ? 'D' : null, teacherTier: state === 'mastered' ? 'D' : null, selfTier: null, practice: { count: 0, sessionCount: 0, evidenceCount: 0, minutes: 0 }, nextTier: null, lastEvidence: null, prerequisites: [], prerequisitesMet: true }))
}

describe('技能图谱服务端四态', () => {
  beforeEach(async () => { vi.clearAllMocks(); await i18n.changeLanguage('zh'); window.sessionStorage.setItem('tingxian-auth', 'ken'); window.localStorage.setItem('tingxian-active-account', 'ken') })
  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it.each<SkillGrowthState>(['none', 'involved', 'practicing', 'mastered'])('uses %s from GET skills for all eight tracked nodes and preserves preview nodes', async (state) => {
    vi.mocked(fetchSkillsOverview).mockResolvedValue({ skills: skills(state), currentScore: null })
    const local = { ...createProgress(), passedScoreKeysByTechnique: { 'single-note': ['old-a', 'old-b', 'old-c'] }, craftedTechniqueIds: ['melody-flow'] as const }
    const user = userEvent.setup()
    render(<SkillTreeFullPage progress={{ ...local, craftedTechniqueIds: [...local.craftedTechniqueIds] }} update={vi.fn()} onBack={vi.fn()} onVideo={vi.fn()} />)
    const groups = [
      ['基础单音', ['音阶旋律']], ['基础指力', ['独立性']], ['基础和弦', ['开放和弦', '开放转换']], ['运指速度', ['分解']], ['手臂弹性 × 手腕弹性', ['下扫', '上扫', '复合扫弦']],
    ] as const
    let tracked = 0
    for (const [branch, names] of groups) {
      await user.click(screen.getByRole('button', { name: `展开${branch}完整分支` }))
      for (const name of names) {
        const node = await screen.findByRole('button', { name: `${name} 技能详情` })
        expect(node).toHaveAttribute('data-progress-state', state)
        expect(node.classList.contains('is-lit')).toBe(state === 'mastered')
        tracked += 1
      }
      expect(screen.getByRole('region', { name: branch }).querySelectorAll('[data-progress-state="preview"]').length).toBeGreaterThan(0)
      await user.click(screen.getByRole('button', { name: '返回技能树总览' }))
    }
    expect(tracked).toBe(8)
  })

  it('shows unsynced when GET fails instead of granting mastery from local progress', async () => {
    vi.mocked(fetchSkillsOverview).mockRejectedValue(new Error('offline'))
    const user = userEvent.setup()
    render(<SkillTreeFullPage progress={{ ...createProgress(), passedScoreKeysByTechnique: { 'single-note': ['old-a'] } }} update={vi.fn()} onBack={vi.fn()} onVideo={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '展开基础单音完整分支' }))
    const node = screen.getByRole('button', { name: '音阶旋律 技能详情' })
    expect(node).toHaveAttribute('data-progress-state', 'unsynced')
    expect(node).not.toHaveClass('is-lit')
  })

  it('shows the server teacher rating in details even without a local rating cache', async () => {
    vi.mocked(fetchSkillsOverview).mockResolvedValue({ skills: skills('mastered'), currentScore: null })
    const user = userEvent.setup()
    render(<SkillTreeFullPage progress={createProgress()} update={vi.fn()} onBack={vi.fn()} onVideo={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '展开基础单音完整分支' }))
    await user.click(screen.getByRole('button', { name: '音阶旋律 技能详情' }))
    const detail = screen.getByRole('dialog', { name: '音阶旋律技能详情' })
    expect(within(detail).queryByText(/暂无评级记录/)).not.toBeInTheDocument()
    expect(detail.querySelector('.sk-side-rating-line')).toHaveTextContent('D')
    expect(within(detail).getAllByText('已掌握').length).toBeGreaterThan(0)
  })

  it('keeps the learner landing view to current, next and mastered summaries until the full tree is requested', async () => {
    const overview = skills('none')
    const setState = (id: string, state: SkillGrowthState) => {
      const index = overview.findIndex((item) => item.id === id)
      overview[index] = {
        ...overview[index], state,
        involved: state === 'involved', practicing: state === 'practicing', mastered: state === 'mastered',
        tier: state === 'mastered' ? 'D' : null, teacherTier: state === 'mastered' ? 'D' : null,
      }
    }
    setState('single-note', 'practicing')
    setState('chord-change', 'involved')
    setState('chord', 'mastered')
    vi.mocked(fetchSkillsOverview).mockResolvedValue({ skills: overview, currentScore: { id: 'mine', title: '当前练习曲', techniqueCandidates: ['single-note', 'chord-change'] } })
    const user = userEvent.setup()
    render(<Skills progress={createProgress()} update={vi.fn()} onBack={vi.fn()} onVideo={vi.fn()} onTeacherBoard={vi.fn()} onFullTree={vi.fn()} />)

    const summary = screen.getByRole('region', { name: '学习路径摘要' })
    await within(summary).findByText('正在学习')
    expect(within(summary).getByText('正在学习')).toBeInTheDocument()
    expect(within(summary).getByText('下一步')).toBeInTheDocument()
    expect(summary.compareDocumentPosition(screen.getByRole('region', { name: '技能等级说明' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(summary).getByText('已掌握')).toBeInTheDocument()
    expect(within(summary).getByText('单音音高')).toBeInTheDocument()
    expect(within(summary).getByText('和弦弹奏')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '技能成长树' })).not.toBeInTheDocument()

    await user.click(screen.getByText('查看完整技能成长树'))
    expect(await screen.findByRole('heading', { name: '技能成长树' })).toBeInTheDocument()
  })

  it('keeps loading and failed skill summaries distinct from a confirmed empty path, and retries', async () => {
    let rejectOverview!: (reason: Error) => void
    vi.mocked(fetchSkillsOverview).mockReturnValueOnce(new Promise((_, reject) => { rejectOverview = reject }))
      .mockResolvedValue({ skills: skills('none'), currentScore: null })
    const user = userEvent.setup()
    render(<Skills progress={createProgress()} update={vi.fn()} onBack={vi.fn()} onVideo={vi.fn()} onTeacherBoard={vi.fn()} onFullTree={vi.fn()} />)
    const summary = screen.getByRole('region', { name: '学习路径摘要' })
    expect(within(summary).getByRole('status')).toHaveTextContent('正在读取技能状态…')
    expect(within(summary).queryByText('还没有正在练的技巧。')).not.toBeInTheDocument()
    expect(within(summary).queryByText('0')).not.toBeInTheDocument()

    await act(async () => { rejectOverview(new Error('offline')) })
    expect(await within(summary).findByRole('alert')).toHaveTextContent('技能状态暂时无法读取，请重试。')
    expect(within(summary).queryByText('正在读取技能状态…')).not.toBeInTheDocument()
    expect(within(summary).queryByText('还没有正在练的技巧。')).not.toBeInTheDocument()
    await user.click(within(summary).getByRole('button', { name: '重新读取技能状态' }))
    expect(await within(summary).findByText('还没有正在练的技巧。')).toBeInTheDocument()
    expect(fetchSkillsOverview).toHaveBeenCalledTimes(2)
  })

  it('translates every branch and node without changing topology, selection or the server teacher rating', async () => {
    vi.mocked(fetchSkillsOverview).mockResolvedValue({ skills: skills('mastered'), currentScore: null })
    const user = userEvent.setup()
    const { container } = render(<SkillTreeFullPage progress={createProgress()} update={vi.fn()} onBack={vi.fn()} onVideo={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '展开基础单音完整分支' }))
    const originalNode = await screen.findByRole('button', { name: '音阶旋律 技能详情' })
    const calls = vi.mocked(fetchSkillsOverview).mock.calls.length
    await user.click(originalNode)
    const originalDialog = screen.getByRole('dialog', { name: '音阶旋律技能详情' })
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('dialog', { name: 'Scale melodies skill details' })).toBe(originalDialog)
    expect(screen.getByRole('region', { name: 'Single-note basics full skill route' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Scale melodies skill details' })).toBe(originalNode)
    expect(originalNode).toHaveAttribute('data-progress-state', 'mastered')
    expect(originalDialog.querySelector('.sk-side-rating-line')).toHaveTextContent('Bronze D')
    expect(within(originalDialog).getAllByText('Mastered').length).toBeGreaterThan(0)
    expect(within(originalDialog).getByText('How is mastery confirmed?')).toBeInTheDocument()
    expect(originalDialog).toHaveTextContent('Play scale-based melodies accurately and smoothly')
    expect(fetchSkillsOverview).toHaveBeenCalledTimes(calls)
    await user.click(within(originalDialog).getByRole('button', { name: 'Close' }))
    await user.click(screen.getByRole('button', { name: 'Back to skill tree overview' }))
    expect(screen.getByText('62 skill nodes · 63 branch connections')).toBeInTheDocument()
    const english = i18n.getFixedT('en', 'skills')
    let nodes = 0; let edges = 0
    for (const card of SKILL_CARDS) {
      const title = String(english(card.title, { keySeparator: false, nsSeparator: false }))
      await user.click(screen.getByRole('button', { name: `Open full ${title} branch` }))
      const chart = screen.getByRole('region', { name: title })
      nodes += chart.querySelectorAll('.skill-chart-node').length
      edges += chart.querySelectorAll('.sk-mobile-connections g').length
      expect(chart.textContent).not.toMatch(/[\u3400-\u9fff]/u)
      await user.click(screen.getByRole('button', { name: 'Back to skill tree overview' }))
    }
    expect(nodes).toBe(62); expect(edges).toBe(63)
    expect(container.textContent).not.toMatch(/English translation unavailable/u)
    await user.type(screen.getByRole('textbox', { name: 'Search skills' }), 'hammer-on')
    expect(screen.getByRole('region', { name: 'Single-note basics full skill route' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hammer-ons skill details' })).toHaveClass('is-match')
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(screen.getByRole('textbox', { name: '搜索技能' })).toHaveValue('hammer-on')
    expect(screen.getByRole('region', { name: '基础单音完整技能路线' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '锤音 技能详情' })).toHaveClass('is-match')
    expect(fetchSkillsOverview).toHaveBeenCalledTimes(calls)
  })

  it('shows the two newest teacher updates regardless of skill order', async () => {
    const overview = skills('practicing')
    for (const [index, createdAt] of ['2026-10-17T19:00:00Z', '2026-10-18T02:00:00Z', '2026-10-18T03:00:00Z'].entries()) {
      overview[index] = { ...overview[index], teacherTier: 'D', lastEvidence: { type: 'teacher', stage: null, scoreId: null, teacherId: 'teacher-1', modelVersion: null, createdAt, tier: 'D' } }
    }
    vi.mocked(fetchSkillsOverview).mockResolvedValue({ skills: overview, currentScore: null })
    render(<Skills progress={createProgress()} update={vi.fn()} onBack={vi.fn()} onVideo={vi.fn()} onTeacherBoard={vi.fn()} onFullTree={vi.fn()} />)
    const feedback = await screen.findByLabelText('最近反馈')
    const items = within(feedback).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent(overview[2].name)
    expect(items[1]).toHaveTextContent(overview[1].name)
    expect(feedback).not.toHaveTextContent(overview[0].name)
  })

  it('translates the hero and practice hints while preserving the user score title', async () => {
    const overview = skills('practicing')
    overview[0] = { ...overview[0], teacherTier: 'D', lastEvidence: { type: 'teacher', stage: null, scoreId: null, teacherId: 'teacher-1', modelVersion: null, createdAt: '2026-10-17T00:00:00Z', tier: 'D' } }
    vi.mocked(fetchSkillsOverview).mockResolvedValue({ skills: overview, currentScore: { id: 'mine', title: '我的练习曲：技能', techniqueCandidates: ['single-note'] } })
    const update = vi.fn()
    render(<Skills progress={createProgress()} update={update} onBack={vi.fn()} onVideo={vi.fn()} onTeacherBoard={vi.fn()} onFullTree={vi.fn()} />)
    await screen.findAllByText('我的练习曲：技能')
    const calls = vi.mocked(fetchSkillsOverview).mock.calls.length
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('heading', { name: 'My practice skills' })).toBeInTheDocument()
    expect(screen.getAllByText('我的练习曲：技能').length).toBeGreaterThan(0)
    expect(screen.getByText('Single-note pitch', { selector: '.sd-skill-name' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'View Single-note pitch skill details' })).toBeInTheDocument()
    expect(screen.getByText('Play the written single-note pitches accurately. Identified in this piece. Upload a performance video for AI or teacher review.')).toBeInTheDocument()
    expect(screen.getByText('Single-note pitch · Teacher rating D')).toBeInTheDocument()
    /* 2026-10-22 需求：hero 不再渲染方向选择（指弹/古典/民谣），原位显示本曲在练技法 chips */
    expect(screen.queryByRole('heading', { name: 'Choose a playing style' })).toBeNull()
    expect(update).not.toHaveBeenCalled()
    expect(fetchSkillsOverview).toHaveBeenCalledTimes(calls)
  })

  it('translates teacher-board labels and preserves the draft and custom reference title', async () => {
    vi.mocked(fetchSkillsOverview).mockResolvedValue({ skills: skills('mastered'), currentScore: null })
    vi.mocked(fetchReferenceVideos).mockResolvedValue([{ id: 'ref', title: '老师的原文：技能', techniqueId: 'single-note', filePath: '/media/ref.mp4', createdAt: '2026-10-17T00:00:00Z' }] as Awaited<ReturnType<typeof fetchReferenceVideos>>)
    const user = userEvent.setup()
    render(<TeacherBoard onBack={vi.fn()} />)
    await screen.findByText('老师的原文：技能')
    await user.type(screen.getByRole('textbox', { name: '给老师留言' }), '技能：请保留我的原文')
    const calls = vi.mocked(fetchSkillsOverview).mock.calls.length
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('heading', { name: 'From your teacher' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Message your teacher' })).toHaveValue('技能：请保留我的原文')
    expect(screen.getByText('老师的原文：技能')).toBeInTheDocument()
    expect(screen.getAllByText('Bronze D').length).toBeGreaterThan(0)
    expect(screen.getByText('Single-note pitch')).toBeInTheDocument()
    expect(fetchSkillsOverview).toHaveBeenCalledTimes(calls)
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Message saved on this device.'))
    expect(screen.getByText('技能：请保留我的原文')).toBeInTheDocument()
  })
})
