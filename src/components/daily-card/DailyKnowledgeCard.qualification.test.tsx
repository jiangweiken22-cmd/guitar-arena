import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { dailyKnowledgeSourceFixture as sourceReference } from '../../test/dailyKnowledgeSourceFixture'
import type { DailyKnowledgeCardView } from '../../lib/api/dailyKnowledgeCards'
import { DailyKnowledgeCardPanel } from './DailyKnowledgeCardPanel'
import { DailyKnowledgeCardHistory } from './DailyKnowledgeCardHistory'

const mocks = vi.hoisted(() => ({
  fetchCard: vi.fn(), fetchById: vi.fn(), listCards: vi.fn(), generate: vi.fn(),
  checkins: vi.fn(), translate: vi.fn(),
  current: () => true,
}))
vi.mock('./useDailyKnowledgeAccount', () => ({ useDailyKnowledgeAccount: () => ({ username: 'test', stillCurrent: mocks.current, sessionMatches: true }) }))
vi.mock('../../lib/api/practice', () => ({ listCheckins: mocks.checkins }))
vi.mock('../../lib/api/dailyKnowledgeCards', () => ({
  fetchDailyKnowledgeCard: mocks.fetchCard, fetchDailyKnowledgeCardById: mocks.fetchById,
  listDailyKnowledgeCards: mocks.listCards, generateDailyKnowledgeCard: mocks.generate,
  setDailyKnowledgeCardFavorite: vi.fn(), translateDailyKnowledgeCard: mocks.translate,
  dailyKnowledgeCardImageUrl: (id: string) => `/cards/${id}/image`,
}))

const pendingCard: DailyKnowledgeCardView = {
  id: 'legacy-card', date: '2026-10-16', topic: { id: 'strings', title: '琴弦', verifiedFact: '琴弦会振动。', childFriendlyExplanation: '琴弦会振动。', sourceNote: '基础教材' },
  characters: [], status: 'failed', qualification: { status: 'pending', code: 'DAILY_CARD_LEGACY_SOURCE_PENDING' },
  imageMimeType: null, width: null, height: null, isFavorite: false, retryCount: 0,
  createdAt: '2026-10-16T01:00:00Z', updatedAt: '2026-10-16T01:00:00Z',
}
beforeEach(async () => { vi.clearAllMocks(); mocks.checkins.mockResolvedValue([]); await i18n.changeLanguage('zh-CN') })
afterEach(() => { cleanup(); vi.useRealTimers() })

it('explains failed legacy qualification instead of offering a generation retry', async () => {
  mocks.fetchCard.mockResolvedValue(pendingCard)
  render(<DailyKnowledgeCardPanel date={pendingCard.date} />)
  expect(await screen.findByText(/知识卡待确认/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '重试生成' })).not.toBeInTheDocument()
  expect(mocks.generate).not.toHaveBeenCalled()
})

it('does not poll a legacy queued card that cannot generate', async () => {
  mocks.fetchCard.mockResolvedValue({ ...pendingCard, status: 'queued' })
  render(<DailyKnowledgeCardPanel date={pendingCard.date} />)
  await screen.findByText(/知识卡待确认/)
  vi.useFakeTimers()
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(mocks.fetchById).not.toHaveBeenCalled()
  expect(screen.queryByText('冒险插画正在准备中')).not.toBeInTheDocument()
})

it('shows the same qualification boundary in history', async () => {
  mocks.listCards.mockResolvedValue([pendingCard])
  render(<DailyKnowledgeCardHistory />)
  expect(await screen.findByText(/知识卡待确认/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '重试生成' })).not.toBeInTheDocument()
})

it('explains a saved check-in with an unresolved completion even before a card row exists', async () => {
  mocks.fetchCard.mockResolvedValue(null)
  mocks.checkins.mockResolvedValue([{ date: pendingCard.date, dailyKnowledgeCardQualification: { status: 'pending' } }])
  render(<DailyKnowledgeCardPanel date={pendingCard.date} />)
  expect(await screen.findByText(/知识卡待确认/)).toBeInTheDocument()
  expect(screen.queryByText('完成今天的练习并打卡，就能解锁一张冒险知识卡。')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '重试生成' })).not.toBeInTheDocument()
  expect(mocks.generate).not.toHaveBeenCalled()
})

for (const view of ['detail', 'history'] as const) {
  it(`${view} reads the frozen topic activity in both languages and never regenerates the illustration on language changes`, async () => {
    const card: DailyKnowledgeCardView = {
      ...pendingCard, status: 'ready', qualification: { status: 'qualified' },
      topic: {
        ...pendingCard.topic, copyVersion: 3, sourceReferences: [sourceReference], safeExamples: ['弹四下停四拍，安静的拍子也要数准'],
        practiceTip: '弹四下停四拍，安静的拍子也要数准',
        translations: { en: { sourceHash: 'frozen-source', title: 'Rests are music too',
          childFriendlyExplanation: 'Silent beats are part of the rhythm.', sourceNote: 'Guitar basics',
          practiceTip: 'Play four notes, then count four silent beats.' } },
      },
    }
    mocks.fetchCard.mockResolvedValue(card)
    mocks.listCards.mockResolvedValue([card])
    const { container } = render(view === 'detail' ? <DailyKnowledgeCardPanel date={card.date} /> : <DailyKnowledgeCardHistory />)
    await screen.findByText(/弹四下停四拍，安静的拍子也要数准/)
    expect(screen.getByRole('link', { name: '休止符时值' })).toHaveAttribute('href', sourceReference.url)
    expect(container.querySelector('.daily-knowledge-card-tip')).not.toHaveTextContent(card.topic.verifiedFact)
    await act(async () => { await i18n.changeLanguage('en') })
    expect(await screen.findByText(/Play four notes, then count four silent beats/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Rest Duration' })).toHaveAttribute('href', sourceReference.url)
    expect(mocks.translate).not.toHaveBeenCalled()
    expect(screen.queryByText(/先慢速弹奏今天练习/)).not.toBeInTheDocument()
    expect(mocks.generate).not.toHaveBeenCalled()
  })

  it(`${view} hides the absent legacy English activity instead of inventing or repeating one`, async () => {
    const card: DailyKnowledgeCardView = {
      ...pendingCard, status: 'ready', qualification: { status: 'legacy-unverified' },
      topic: { ...pendingCard.topic, safeExamples: ['依次拨动六根弦'],
        translations: { en: { sourceHash: 'old-frozen-source', title: 'Strings',
          childFriendlyExplanation: 'Strings vibrate.', sourceNote: 'Guitar basics' } } },
    }
    mocks.fetchCard.mockResolvedValue(card)
    mocks.listCards.mockResolvedValue([card])
    const { container } = render(view === 'detail' ? <DailyKnowledgeCardPanel date={card.date} /> : <DailyKnowledgeCardHistory />)
    await screen.findByText(/依次拨动六根弦/)
    await act(async () => { await i18n.changeLanguage('en') })
    await screen.findByText('Strings vibrate.')
    expect(container.querySelector('.daily-knowledge-card-tip')).toBeNull()
    expect(mocks.generate).not.toHaveBeenCalled()
  })

  it(`${view} does not request a ready card image unless it meets the 1152×2048 publish contract`, async () => {
    const card: DailyKnowledgeCardView = {
      ...pendingCard, status: 'ready', qualification: { status: 'qualified' }, width: 1440, height: 2560,
    }
    mocks.fetchCard.mockResolvedValue(card)
    mocks.listCards.mockResolvedValue([card])
    render(view === 'detail' ? <DailyKnowledgeCardPanel date={card.date} /> : <DailyKnowledgeCardHistory />)
    await screen.findByText(card.topic.childFriendlyExplanation)
    expect(screen.queryByRole('img')).toBeNull()
  })
}


for (const view of ['detail', 'history'] as const) {
  it(`${view} presents the not-open rollout in both languages without retry, polling or uncached translation`, async () => {
    const card: DailyKnowledgeCardView = { ...pendingCard, status: 'queued', qualification: { status: 'qualified' },
      generationAvailability: { enabled: false, code: 'DAILY_CARD_GENERATION_NOT_OPEN' } }
    mocks.fetchCard.mockResolvedValue(card); mocks.listCards.mockResolvedValue([card])
    render(view === 'detail' ? <DailyKnowledgeCardPanel date={card.date} /> : <DailyKnowledgeCardHistory />)
    await screen.findByText(/练习、打卡和知识卡资格已保存/)
    expect(screen.queryByText('冒险插画正在准备中')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试生成' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '生成冒险插画' })).not.toBeInTheDocument()
    await act(async () => { await i18n.changeLanguage('en') })
    await screen.findByText(/Your practice, check-in and card eligibility are saved/)
    vi.useFakeTimers()
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(mocks.fetchById).not.toHaveBeenCalled()
    expect(mocks.translate).not.toHaveBeenCalled()
    expect(mocks.generate).not.toHaveBeenCalled()
  })

  it(`${view} offers an explicit start for a retained queued card after generation opens`, async () => {
    const card: DailyKnowledgeCardView = { ...pendingCard, status: 'queued', qualification: { status: 'qualified' },
      generationAvailability: { enabled: true } }
    mocks.fetchCard.mockResolvedValue(card); mocks.listCards.mockResolvedValue([card])
    render(view === 'detail' ? <DailyKnowledgeCardPanel date={card.date} /> : <DailyKnowledgeCardHistory />)
    expect(await screen.findByRole('button', { name: '生成冒险插画' })).toBeInTheDocument()
    expect(mocks.generate).not.toHaveBeenCalled()
  })
}
