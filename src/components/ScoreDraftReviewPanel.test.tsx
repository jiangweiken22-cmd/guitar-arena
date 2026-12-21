import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ScoreDraftReviewPanel } from './ScoreDraftReviewPanel'
import type { ScoreDraftV2 } from '../lib/omr/scoreDraft'

afterEach(cleanup)

const draft: ScoreDraftV2 = {
  schemaVersion: 2,
  title: '校对练习', tuning: 'standard', notation: 'tab',
  events: [
    { id: 'n1', bar: 1, beat: 1, durationBeats: 1, kind: 'note', strings: [1], frets: [2], confidence: .62, reviewState: 'needs-review' },
    { id: 'c1', bar: 1, beat: 3, durationBeats: 1, kind: 'chord', chord: 'C', strings: [5, 4, 3, 2, 1], frets: [3, 2, 0, 1, 0], confidence: .96, reviewState: 'confirmed' },
  ],
  provenance: { providerId: 'test', inputHash: 'sha256:test' }, warnings: [],
}

describe('ScoreDraftReviewPanel', () => {
  it('highlights unreviewed events and records an explicit per-event correction', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<ScoreDraftReviewPanel draft={draft} onChange={onChange} />)

    expect(screen.getByText('第 1 小节 · 第 1 拍').closest('li')).toHaveClass('needs-review')
    await user.click(screen.getByRole('button', { name: '校对 n1' }))
    await user.clear(screen.getByLabelText('品位'))
    await user.type(screen.getByLabelText('品位'), '3')
    await user.selectOptions(screen.getByLabelText('校对状态'), 'confirmed')
    await user.click(screen.getByRole('button', { name: '保存 n1' }))

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ events: expect.arrayContaining([expect.objectContaining({ id: 'n1', frets: [3], reviewState: 'confirmed' })]) }), expect.objectContaining({ eventId: 'n1' }))
  })

  it('requires every event to be confirmed or explicitly marked unknown before review completion', async () => {
    const user = userEvent.setup()
    render(<ScoreDraftReviewPanel draft={draft} />)

    expect(screen.getByText('仍有 1 个事件待校对')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '校对 n1' }))
    await user.selectOptions(screen.getByLabelText('校对状态'), 'unknown')
    await user.click(screen.getByRole('button', { name: '保存 n1' }))
    expect(screen.getByText('所有事件已明确校对')).toBeInTheDocument()
  })

  it('undoes and redoes a saved correction without losing its audit trail', async () => {
    const user = userEvent.setup()
    render(<ScoreDraftReviewPanel draft={draft} />)

    await user.click(screen.getByRole('button', { name: '校对 n1' }))
    await user.clear(screen.getByLabelText('品位'))
    await user.type(screen.getByLabelText('品位'), '3')
    await user.click(screen.getByRole('button', { name: '保存 n1' }))
    await user.click(screen.getByRole('button', { name: '撤销' }))
    expect(screen.getByText('弦 1 / 品 2')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重做' }))
    expect(screen.getByText('弦 1 / 品 3')).toBeInTheDocument()
  })
})
