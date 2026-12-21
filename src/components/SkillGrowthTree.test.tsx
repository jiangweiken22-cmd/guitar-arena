import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from '../App'
import i18n from '../i18n'
import { SkillGrowthTree } from './SkillGrowthTree'
import { beginSession } from '../domain/accounts'
import { clearLocalData, putRecord } from '../lib/db'
import { confirmSkillSuggestion, fetchSkillsOverview, postSkillPracticeEvidence } from '../lib/api/skills'
import { createMockPracticeServer } from '../test/mockPracticeServer'
import { mockApiFetch } from '../test/mockAuth'
import { seedCurrentScoreForTest } from '../test/seedScore'

/* P6 技能树三态 UI:四态渲染 / 顶部当前曲谱涉及技能 / 节点详情 / 诚实边界(待确认、无准确率断言)/
   practice-evidence 与 confirm 接线(幂等、3 首升级发奖)。
   服务端由 test/mockPracticeServer.ts 内存模拟(契约对齐 server/routes-skills.mjs)。 */

const nodeButton = (name: string) => screen.getByRole('button', { name: `${name} 技能详情` })

describe('P6 技能成长树(三态 UI)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh')
    await clearLocalData()
    beginSession('ken')
  })

  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('按服务端三态渲染四色节点，顶部显示当前曲谱涉及技能，评级徽章共存', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const score = server.seedScore({ title: '成长练习曲', scoreKey: 'p6-grow', isCurrent: true, draft: { techniques: ['single-note', 'chord-change'] } })
    // 练习中:一次相关练习证据(计时只记次数/分钟,不产出准确率)
    await postSkillPracticeEvidence('single-note', { scoreId: score.id })
    // 已掌握:老师评级 B(黄金)
    server.seedSkillRating('chord', 'B')

    render(<SkillGrowthTree />)

    // 硬性要求 1:顶部「当前曲谱涉及技能」
    expect(await screen.findByText('当前曲谱涉及技能')).toBeInTheDocument()
    expect(screen.getByText('成长练习曲')).toBeInTheDocument()
    expect(screen.getByText('单音音高 · 和弦转换')).toBeInTheDocument()

    // 硬性要求 2:四态配色类(灰/浅蓝/金/发光)
    await waitFor(() => expect(nodeButton('单音音高')).toHaveClass('p6-state-practicing'))
    expect(nodeButton('和弦转换')).toHaveClass('p6-state-involved')
    expect(nodeButton('和弦弹奏')).toHaveClass('p6-state-mastered')
    expect(nodeButton('空弦控制')).toHaveClass('p6-state-none')
    expect(nodeButton('单音音高')).toHaveClass('is-practicing')
    expect(nodeButton('和弦弹奏')).toHaveClass('is-mastered')

    // 老师评级徽章叠在节点角落(两套维度共存)
    expect(within(nodeButton('和弦弹奏')).getByText('黄金 B')).toBeInTheDocument()
    // 练习中只显示次数/分钟
    expect(within(nodeButton('单音音高')).getByText('已练 1 次 · 0 分钟')).toBeInTheDocument()
  })

  it('节点详情:需要练什么/推荐曲谱/最近证据/老师评语/下一等级 x/3,组合技带前置要求', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const score = server.seedScore({ title: '细节练习曲', scoreKey: 'p6-detail', isCurrent: true, draft: { techniques: ['single-note'] } })
    server.seedSkillSuggestion('single-note', score.id)
    // 本地曲谱库(推荐曲谱来源)与老师评语(既有本地评级体系,与三态并存)
    await seedCurrentScoreForTest({ title: '细节练习曲', serverId: score.id, detectedTechniqueIds: ['single-note', 'melody-flow'] })
    await putRecord('settings', { id: 'skill-ratings', ratings: { 'single-note': { tier: 'D', note: '节奏稳多了', ratedAt: '2026-09-10T08:00:00.000Z' } } })

    const user = userEvent.setup()
    render(<SkillGrowthTree />)

    await user.click(await screen.findByRole('button', { name: '单音音高 技能详情' }))
    const dialog = await screen.findByRole('dialog', { name: '单音音高技能详情' })

    expect(within(dialog).getByText('需要练什么')).toBeInTheDocument()
    expect(within(dialog).getByText('稳定命中谱面单音音高。')).toBeInTheDocument()
    expect(within(dialog).getByText('推荐曲谱')).toBeInTheDocument()
    expect(within(dialog).getAllByText(/细节练习曲/).length).toBeGreaterThan(0)
    // Kimi 视频点评只能显示「建议掌握度」
    expect(within(dialog).getByText(/Kimi 视频点评 · 建议掌握度/)).toBeInTheDocument()
    expect(within(dialog).getByText('节奏稳多了')).toBeInTheDocument()
    // 硬性要求 5:下一等级 + x/3 进度
    expect(within(dialog).getByText('下一等级')).toBeInTheDocument()
    expect(within(dialog).getByText('青铜 D')).toBeInTheDocument()
    expect(within(dialog).getByText(/确认进度 0\/3/)).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    await user.click(screen.getByRole('button', { name: '旋律连贯 技能详情' }))
    const composite = await screen.findByRole('dialog', { name: '旋律连贯技能详情' })
    expect(within(composite).getByText('前置技能')).toBeInTheDocument()
    expect(within(composite).getByText(/单音音高 ≥ 白银 C/)).toBeInTheDocument()
    expect(within(composite).getByText(/旋律衔接 ≥ 白银 C/)).toBeInTheDocument()
    expect(within(composite).getAllByText(/还没达成/).length).toBe(2)
  })

  it('诚实边界:待确认chip、只讲练习时长、无准确率断言、鼓励式文案', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.seedScore({ title: '和弦练习曲', scoreKey: 'p6-chord', isCurrent: true, draft: { techniques: ['chord'] } })
    await postSkillPracticeEvidence('chord', {})

    const user = userEvent.setup()
    render(<SkillGrowthTree />)

    // 面板说明即诚实口径:计时只记练习时长,不评判准确率
    expect(await screen.findByText(/计时只记练习时长，不评判准确率/)).toBeInTheDocument()

    // 和弦类技能在老师确认前恒显「待确认」
    const chordNode = await screen.findByRole('button', { name: '和弦弹奏 技能详情' })
    expect(within(chordNode).getByText('待确认')).toBeInTheDocument()

    await user.click(chordNode)
    const dialog = await screen.findByRole('dialog', { name: '和弦弹奏技能详情' })
    expect(within(dialog).getByText(/待确认 · 老师确认后点亮/)).toBeInTheDocument()
    expect(within(dialog).getByText(/计时只说明练习时长，不代表准确率/)).toBeInTheDocument()
    // 红线:绝不出现仪器级准确率断言;不出现冻结/扣除等惩罚文案
    expect(screen.queryByText(/准确率 ?\d+%/)).not.toBeInTheDocument()
    expect(screen.queryByText(/冻结|扣除/)).not.toBeInTheDocument()
    // 硬性要求 6:鼓励式文案
    expect(within(dialog).getByText(/继续练就会点亮/)).toBeInTheDocument()
  })

  it('练过一次记一笔:POST practice-evidence(带幂等键)并把节点点亮为练习中', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const score = server.seedScore({ title: '记一笔练习曲', scoreKey: 'p6-mark', isCurrent: true, draft: { techniques: ['single-note'] } })

    const user = userEvent.setup()
    render(<SkillGrowthTree />)

    await user.click(await screen.findByRole('button', { name: '单音音高 技能详情' }))
    const dialog = await screen.findByRole('dialog', { name: '单音音高技能详情' })
    await user.click(within(dialog).getByRole('button', { name: '练过一次，记一笔' }))

    expect(await within(dialog).findByText(/已记下这次练习/)).toBeInTheDocument()
    expect(server.state.skillEvidence.some((row) => row.techniqueId === 'single-note' && row.type === 'self-practice' && row.scoreId === score.id)).toBe(true)
    const call = server.calls.find((entry) => entry.path.endsWith('/skills/single-note/practice-evidence'))
    expect(call?.method).toBe('POST')
    expect(call?.idempotencyKey).toBeTruthy()
    // 状态即时升级为练习中(金)
    await waitFor(() => expect(nodeButton('单音音高')).toHaveClass('p6-state-practicing'))
  })

  it('确认 Kimi 建议:满 3 首不同曲谱升到青铜 D 并发奖,重复确认不重复发奖', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const s1 = server.seedScore({ title: '确认曲一', scoreKey: 'p6-c1', isCurrent: true, draft: { techniques: ['single-note'] } })
    const s2 = server.seedScore({ title: '确认曲二', scoreKey: 'p6-c2', draft: { techniques: ['single-note'] } })
    const s3 = server.seedScore({ title: '确认曲三', scoreKey: 'p6-c3', draft: { techniques: ['single-note'] } })
    server.seedSkillSuggestion('single-note', s1.id)
    server.seedSkillSuggestion('single-note', s2.id)
    server.seedSkillSuggestion('single-note', s3.id)
    // Keep the first UI confirmation deterministic: all three suggestions can
    // otherwise share a millisecond timestamp and the latest row is undefined.
    const suggestionTimes: Record<string, string> = {
      [s1.id]: '2026-01-03T00:00:00.000Z',
      [s2.id]: '2026-01-02T00:00:00.000Z',
      [s3.id]: '2026-01-01T00:00:00.000Z',
    }
    for (const evidence of server.state.skillEvidence) {
      if (evidence.type === 'kimi-video' && evidence.stage === 'suggestion' && evidence.scoreId) evidence.createdAt = suggestionTimes[evidence.scoreId] ?? evidence.createdAt
    }

    const user = userEvent.setup()
    const { unmount } = render(<SkillGrowthTree />)

    // 第一首:UI 确认
    await user.click(await screen.findByRole('button', { name: '单音音高 技能详情' }))
    const dialog = await screen.findByRole('dialog', { name: '单音音高技能详情' })
    await user.click(within(dialog).getByRole('button', { name: '确认 Kimi 建议掌握度' }))
    expect(await within(dialog).findByText(/同一技能确认满 3 首不同曲谱就会升级/)).toBeInTheDocument()
    expect(server.state.skillEvidence.filter((row) => row.techniqueId === 'single-note' && row.stage === 'confirmed' && row.scoreId === s1.id)).toHaveLength(1)

    // 第二、三首:同一类型化客户端(逻辑级);第三首触发 D 级发奖
    await confirmSkillSuggestion('single-note', { scoreId: s2.id })
    const third = await confirmSkillSuggestion('single-note', { scoreId: s3.id })
    expect(third.awarded).toEqual({ tier: 'D', points: 50, referenceId: 'skill:single-note:D' })

    // 幂等:同键重放返回同一结果;新键重复确认 alreadyConfirmed;都不重复发奖
    await confirmSkillSuggestion('single-note', { scoreId: s3.id }, { idempotencyKey: 'confirm-replay' })
    const replay = await confirmSkillSuggestion('single-note', { scoreId: s3.id }, { idempotencyKey: 'confirm-replay' })
    expect(replay.confirm.alreadyConfirmed).toBe(true)
    expect(replay.awarded).toBeNull()
    expect(server.state.ledger.filter((entry) => entry.type === 'skill-upgrade')).toHaveLength(1)
    expect(server.state.skillEvidence.filter((row) => row.techniqueId === 'single-note' && row.stage === 'confirmed')).toHaveLength(3)

    const overview = await fetchSkillsOverview()
    const single = overview.skills.find((skill) => skill.id === 'single-note')!
    expect(single.state).toBe('mastered')
    expect(single.tier).toBe('D')

    // 重新挂载:发光态 + 青铜 D 徽章
    unmount()
    render(<SkillGrowthTree />)
    await waitFor(() => expect(nodeButton('单音音高')).toHaveClass('p6-state-mastered'))
    expect(within(nodeButton('单音音高')).getByText('青铜 D')).toBeInTheDocument()
  })

  it('switches fixed interface and curriculum copy without changing the selected detail, rating or user content', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const score = server.seedScore({ title: '我的曲名：单音音高', scoreKey: 'p6-locale', isCurrent: true, draft: { techniques: ['single-note'] } })
    server.seedSkillRating('single-note', 'D')
    server.seedSkillSuggestion('single-note', score.id)
    for (const evidence of server.state.skillEvidence) evidence.createdAt = '2000-01-01T00:00:00.000Z'
    await seedCurrentScoreForTest({ title: score.title, serverId: score.id, detectedTechniqueIds: ['single-note'] })
    await putRecord('settings', { id: 'skill-ratings', ratings: { 'single-note': { tier: 'D', note: '老师原文：需要练什么', ratedAt: '2026-09-10T08:00:00.000Z' } } })
    const user = userEvent.setup()
    const { container } = render(<SkillGrowthTree />)
    const originalNode = await screen.findByRole('button', { name: '单音音高 技能详情' })
    await user.click(originalNode)
    const originalDialog = screen.getByRole('dialog', { name: '单音音高技能详情' })
    const calls = server.calls.length
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('button', { name: 'Single-note pitch skill details' })).toBe(originalNode)
    expect(screen.getByRole('dialog', { name: 'Single-note pitch skill details' })).toBe(originalDialog)
    expect(originalNode).toHaveClass('p6-state-mastered')
    expect(within(originalDialog).getByText('Bronze D')).toBeInTheDocument()
    expect(within(originalDialog).getByText('Teacher comment')).toBeInTheDocument()
    expect(within(originalDialog).getByText('老师原文：需要练什么')).toBeInTheDocument()
    expect(within(originalDialog).getByText('Play the written single-note pitches accurately.')).toBeInTheDocument()
    expect(within(originalDialog).getByText(/Teacher rating · Bronze D/)).toBeInTheDocument()
    expect(within(originalDialog).getByText(score.title)).toBeInTheDocument()
    expect(within(originalDialog).getByText(/Kimi video suggestion confirmations 0\/3/)).toHaveTextContent('3 different scores')
    expect(screen.getAllByText(score.title).length).toBeGreaterThan(0)
    expect(container.querySelectorAll('.p6-skill-node')).toHaveLength(9)
    expect(container.querySelector('.p6-growth-head')).not.toHaveTextContent(/[\u3400-\u9fff]/u)
    for (const node of container.querySelectorAll('.p6-skill-node')) expect(node).not.toHaveTextContent(/[\u3400-\u9fff]/u)
    expect(server.calls).toHaveLength(calls)
  })

  it('preserves an in-flight confirmation across language changes and localizes the awarded result at render time', async () => {
    const server = createMockPracticeServer()
    const scores = [1, 2, 3].map((number) => server.seedScore({ title: `保留原曲名 ${number}`, scoreKey: `p6-pending-${number}`, isCurrent: number === 3, draft: { techniques: ['single-note'] } }))
    for (const score of scores) server.seedSkillSuggestion('single-note', score.id)
    mockApiFetch(server.handler)
    await confirmSkillSuggestion('single-note', { scoreId: scores[0].id })
    await confirmSkillSuggestion('single-note', { scoreId: scores[1].id })
    // Keep the unconfirmed third suggestion the latest evidence without relying on wall-clock ties.
    for (const evidence of server.state.skillEvidence) evidence.createdAt = evidence.scoreId === scores[2].id ? '2026-01-03T00:00:00.000Z' : '2026-01-01T00:00:00.000Z'
    let finish: (() => void) | undefined
    mockApiFetch((path, method, body, init) => {
      if (path.endsWith('/skills/single-note/confirm') && method === 'POST') {
        return new Promise<Response>((resolve) => { finish = () => resolve(server.handler(path, method, body, init)!) })
      }
      return server.handler(path, method, body, init)
    })
    const user = userEvent.setup()
    render(<SkillGrowthTree />)
    await user.click(await screen.findByRole('button', { name: '单音音高 技能详情' }))
    const dialog = screen.getByRole('dialog', { name: '单音音高技能详情' })
    await user.click(within(dialog).getByRole('button', { name: '确认 Kimi 建议掌握度' }))
    await waitFor(() => expect(finish).toBeDefined())
    const overviewCalls = server.calls.filter((entry) => entry.path.endsWith('/skills')).length
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('dialog', { name: 'Single-note pitch skill details' })).toBe(dialog)
    expect(within(dialog).getByRole('button', { name: 'Confirm Kimi suggested proficiency' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Record a practice' })).toBeDisabled()
    expect(within(dialog).getByText(/Kimi video review · Suggested proficiency/)).toHaveTextContent(scores[2].title)
    await act(async () => { finish!() })
    expect(await within(dialog).findByRole('status')).toHaveTextContent('Confirmed! Reached Bronze D and earned 50 points')
    expect(screen.getByRole('button', { name: 'Single-note pitch skill details' })).toHaveClass('p6-state-mastered')
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(within(dialog).getByRole('status')).toHaveTextContent('确认成功，点亮青铜 D！奖励 50 积分')
    expect(server.calls.filter((entry) => entry.path.endsWith('/skills'))).toHaveLength(overviewCalls)
    expect(server.calls.filter((entry) => entry.path.endsWith('/skills/single-note/confirm'))).toHaveLength(3)
    expect(server.state.ledger.filter((entry) => entry.type === 'skill-upgrade')).toHaveLength(1)
  })

  it('技能页默认收起完整树；展开后服务端不可用时仍显示本地兜底', async () => {
    // 不挂 mockApiFetch:GET /skills 落到 mockAuth 404 → 组件本地兜底
    await seedCurrentScoreForTest()
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])

    const openTree = await screen.findByRole('button', { name: '查看完整技能成长树' })
    expect(openTree).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('heading', { name: '技能成长树' })).not.toBeInTheDocument()

    await user.click(openTree)
    expect(openTree).toHaveAttribute('aria-expanded', 'true')
    expect(await screen.findByRole('heading', { name: '技能成长树' })).toBeInTheDocument()
    expect(await screen.findByText('当前曲谱涉及技能')).toBeInTheDocument()
    expect(screen.getAllByText('测试练习曲').length).toBeGreaterThan(0)
    expect(await screen.findByText(/离线模式/)).toBeInTheDocument()
    await waitFor(() => expect(nodeButton('单音音高')).toHaveClass('p6-state-involved'))
    expect(nodeButton('空弦控制')).toHaveClass('p6-state-none')
  })
})
