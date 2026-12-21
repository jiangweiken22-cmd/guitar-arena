import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KnowledgeJourney } from './KnowledgeJourney'
import { completeKnowledgeLesson, fetchKnowledgeLessons, type KnowledgeLessonProgress } from '../lib/api/knowledgeLessons'
import i18n from '../i18n'

vi.mock('../lib/api/knowledgeLessons', () => ({ fetchKnowledgeLessons: vi.fn(), completeKnowledgeLesson: vi.fn() }))

function progress(completed = 0): KnowledgeLessonProgress {
  return {
    lessons: [
      { id: 'note-find-1', title: '找到一弦上的音', titleEn: 'Find notes on string 1', mode: 'find-note', order: 1, prerequisiteId: null },
      { id: 'note-identify-1', title: '认出一弦上的音', titleEn: 'Name notes on string 1', mode: 'identify-position', order: 2, prerequisiteId: 'note-find-1' },
    ].map((lesson, index) => ({ ...lesson, mode: lesson.mode as 'find-note' | 'identify-position', questionCount: 10, scope: { strings: [1], minFret: 0, maxFret: 5, naturalOnly: true }, unlocked: index <= completed, completed: index < completed, completedAt: index < completed ? '2026-10-16T00:00:00Z' : null, attempts: index < completed ? 1 : 0, bestCorrect: index < completed ? 10 : null, lastCorrect: index < completed ? 10 : null, lastAttemptAt: index < completed ? '2026-10-16T00:00:00Z' : null })),
    nextLessonId: completed === 0 ? 'note-find-1' : completed === 1 ? 'note-identify-1' : null,
    completedCount: completed,
    totalLessons: 2,
  }
}

async function answerFindRound(user: ReturnType<typeof userEvent.setup>, wrongFirst = false) {
  for (let index = 0; index < 10; index += 1) {
    const board = screen.getByLabelText('十二品吉他指板')
    await user.click(within(board).getByRole('button', { name: wrongFirst && index === 0 ? '第1弦第1品' : '第1弦第0品', exact: true }))
    if (index < 9) await user.click(screen.getByRole('button', { name: '下一题', exact: true }))
  }
}

describe('指板知识学习路径', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    window.localStorage.clear()
    await i18n.changeLanguage('zh')
    window.sessionStorage.setItem('tingxian-auth', 'ken')
    window.localStorage.setItem('tingxian-active-account', 'ken')
    vi.spyOn(Math, 'random').mockReturnValue(0)
    vi.mocked(fetchKnowledgeLessons).mockResolvedValue(progress())
    vi.mocked(completeKnowledgeLesson).mockResolvedValue({ progress: progress(1) })
  })
  afterEach(async () => { cleanup(); vi.restoreAllMocks(); await i18n.changeLanguage('zh') })

  it('saves exactly one complete round, opens the next lesson, and restores server completion on remount', async () => {
    const user = userEvent.setup()
    const view = render(<KnowledgeJourney />)
    expect(await screen.findByRole('button', { name: '开始认出一弦上的音' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '开始找到一弦上的音' }))
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '训练设置' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '第2弦第0品' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '第1弦第6品' })).not.toBeInTheDocument()
    await user.click(within(screen.getByLabelText('十二品吉他指板')).getByRole('button', { name: '第1弦第0品', exact: true }))
    expect(completeKnowledgeLesson).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '下一题', exact: true }))
    for (let index = 1; index < 10; index += 1) {
      await user.click(within(screen.getByLabelText('十二品吉他指板')).getByRole('button', { name: '第1弦第0品', exact: true }))
      if (index < 9) await user.click(screen.getByRole('button', { name: '下一题', exact: true }))
    }
    await screen.findByText('本课已完成，课程进度已保存。')
    expect(completeKnowledgeLesson).toHaveBeenCalledTimes(1)
    expect(completeKnowledgeLesson).toHaveBeenCalledWith('note-find-1', expect.objectContaining({ attemptId: expect.any(String), answered: 10, correct: 10, durationMs: expect.any(Number) }))
    await user.click(screen.getByRole('button', { name: '下一课：认出一弦上的音' }))
    expect(screen.getByRole('heading', { name: '认出一弦上的音' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '答案选项' })).toBeInTheDocument()
    view.unmount()
    vi.mocked(fetchKnowledgeLessons).mockResolvedValue(progress(1))
    render(<KnowledgeJourney />)
    expect(await screen.findByText('1 / 2 课已完成')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '开始认出一弦上的音' })).toBeEnabled()
  })

  it('keeps failed saves pending, retries the same attempt, and reviews errors without another completion', async () => {
    vi.mocked(completeKnowledgeLesson).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ progress: progress(1) })
    const user = userEvent.setup()
    render(<KnowledgeJourney />)
    await user.click(await screen.findByRole('button', { name: '开始找到一弦上的音' }))
    await answerFindRound(user, true)
    const retry = await screen.findByRole('button', { name: '重试保存本课记录' })
    expect(screen.getByRole('button', { name: '开始认出一弦上的音' })).toBeDisabled()
    const originalInput = vi.mocked(completeKnowledgeLesson).mock.calls[0][1]
    await user.click(screen.getByRole('button', { name: '复习错题（1）' }))
    await user.click(within(screen.getByLabelText('十二品吉他指板')).getByRole('button', { name: '第1弦第0品', exact: true }))
    await user.click(screen.getByRole('button', { name: '完成错题复习' }))
    expect(completeKnowledgeLesson).toHaveBeenCalledTimes(1)
    await user.click(retry)
    await screen.findByText('本课已完成，课程进度已保存。')
    expect(completeKnowledgeLesson).toHaveBeenCalledTimes(2)
    expect(vi.mocked(completeKnowledgeLesson).mock.calls[1][1]).toEqual(originalInput)
    expect(originalInput.correct).toBe(9)
    await user.click(screen.getByRole('button', { name: '复习找到一弦上的音' }))
    expect(screen.getByText('本轮进度：0 / 10')).toBeInTheDocument()
  })

  it('offers a retry when progress cannot be loaded and never invents completion', async () => {
    vi.mocked(fetchKnowledgeLessons).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(progress(2))
    const user = userEvent.setup()
    render(<KnowledgeJourney />)
    expect(await screen.findByText('暂时无法读取课程进度，请重试。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /开始找到/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重新读取课程' }))
    await waitFor(() => expect(screen.getByText('2 / 2 课已完成')).toBeInTheDocument())
    expect(screen.getByText(/这一段学习完成啦/)).toBeInTheDocument()
  })

  it('translates an in-flight load and its error without requesting progress again', async () => {
    let rejectLoad!: (error: Error) => void
    vi.mocked(fetchKnowledgeLessons).mockImplementationOnce(() => new Promise((_, reject) => { rejectLoad = reject }))
    render(<KnowledgeJourney />)
    expect(screen.getByRole('status')).toHaveTextContent('正在读取课程进度…')
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('heading', { name: 'Fretboard learning path' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Loading lesson progress…')
    expect(fetchKnowledgeLessons).toHaveBeenCalledTimes(1)
    await act(async () => { rejectLoad(new Error('offline')) })
    expect(screen.getByRole('status')).toHaveTextContent('Could not load lesson progress. Please try again.')
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(screen.getByRole('status')).toHaveTextContent('暂时无法读取课程进度，请重试。')
    expect(fetchKnowledgeLessons).toHaveBeenCalledTimes(1)
  })

  it('keeps the same round and pending save across language changes and retries the original attempt', async () => {
    let rejectSave!: (error: Error) => void
    let resolveRetry!: (result: { progress: KnowledgeLessonProgress }) => void
    vi.mocked(completeKnowledgeLesson)
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve }))
    const user = userEvent.setup()
    render(<KnowledgeJourney />)
    await user.click(await screen.findByRole('button', { name: '开始找到一弦上的音' }))
    const trainer = screen.getByRole('region', { name: '找到一弦上的音' })
    const board = screen.getByLabelText('十二品吉他指板')
    await user.click(within(board).getByRole('button', { name: '第1弦第0品', exact: true }))
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('region', { name: 'Find notes on string 1' })).toBe(trainer)
    expect(screen.getByLabelText('Twelve-fret guitar fretboard')).toBe(board)
    expect(screen.getByText('Round progress: 1 / 10')).toBeInTheDocument()
    expect(screen.getByText('Correct: E. Keep it up!')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start Name notes on string 1' })).toBeDisabled()
    expect(fetchKnowledgeLessons).toHaveBeenCalledTimes(1)
    for (let index = 1; index < 10; index += 1) {
      await user.click(screen.getByRole('button', { name: 'Next question', exact: true }))
      await user.click(within(board).getByRole('button', { name: 'String 1, fret 0', exact: true }))
    }
    const originalInput = vi.mocked(completeKnowledgeLesson).mock.calls[0][1]
    expect(screen.getByRole('status')).toHaveTextContent('Saving this lesson…')
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(screen.getByRole('status')).toHaveTextContent('正在保存本课记录…')
    expect(screen.getByText('本轮进度：10 / 10')).toBeInTheDocument()
    expect(completeKnowledgeLesson).toHaveBeenCalledTimes(1)
    await act(async () => { rejectSave(new Error('offline')) })
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('status')).toHaveTextContent('The round is complete, but it has not been saved. Retry saving to continue.')
    expect(screen.getByRole('button', { name: 'Back to learning path' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Retry saving lesson' }))
    expect(vi.mocked(completeKnowledgeLesson).mock.calls[1][1]).toEqual(originalInput)
    await act(async () => { await i18n.changeLanguage('zh') })
    await act(async () => { resolveRetry({ progress: progress(1) }) })
    expect(screen.getByRole('status')).toHaveTextContent('本课已完成，课程进度已保存。')
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('status')).toHaveTextContent('Lesson complete. Your progress has been saved.')
    expect(screen.getByRole('button', { name: 'Next lesson: Name notes on string 1' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Round report' })).toHaveTextContent('10 / 10 correct')
    expect(fetchKnowledgeLessons).toHaveBeenCalledTimes(1)
    expect(completeKnowledgeLesson).toHaveBeenCalledTimes(2)
  })
})
