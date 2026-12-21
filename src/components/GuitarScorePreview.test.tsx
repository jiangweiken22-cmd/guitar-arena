import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'

import { GuitarScorePreview } from './GuitarScorePreview'
import type { ScoreDraft, ScoreDraftV2 } from '../lib/omr/scoreDraft'

afterEach(cleanup)

const legacyDraft: ScoreDraft = {
  title: '欢乐颂片段',
  tuning: 'standard',
  events: [
    { id: 'n1', bar: 1, beat: 1, kind: 'note', strings: [1], frets: [3], confidence: .94 },
    { id: 'c1', bar: 1, beat: 2, kind: 'chord', chord: 'C', strings: [5, 4, 3, 2, 1], frets: [3, 2, 0, 1, 0], confidence: .8 },
  ],
}

const v2Draft: ScoreDraftV2 = {
  ...legacyDraft,
  schemaVersion: 2,
  notation: 'numbered',
  provenance: { providerId: 'test-omr', inputHash: 'test:score' },
  warnings: [],
  events: legacyDraft.events.map((event) => ({ ...event, durationBeats: 1, reviewState: 'confirmed' })),
}

describe('GuitarScorePreview', () => {
  it('renders legacy drafts as six-line TAB by default', () => {
    render(<GuitarScorePreview draft={legacyDraft} />)

    expect(screen.getByRole('heading', { name: '欢乐颂片段' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '六线谱' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '简谱' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('table', { name: '六线谱' })).toBeInTheDocument()
    expect(screen.getByLabelText('第 1 小节第 1 拍第 1 弦')).toHaveTextContent('3')
    expect(screen.getByText('和弦 C')).toBeInTheDocument()
  })

  it('switches to numbered notation without needing staff notation', async () => {
    const user = userEvent.setup()
    render(<GuitarScorePreview draft={legacyDraft} />)

    await user.click(screen.getByRole('button', { name: '简谱' }))

    expect(screen.getByRole('button', { name: '简谱' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('table', { name: '六线谱' })).not.toBeInTheDocument()
    expect(screen.getByRole('list', { name: '简谱内容' })).toBeInTheDocument()
    expect(screen.getByText('5', { exact: true })).toBeInTheDocument()
    expect(screen.getByText('以 C 大调相对音级显示，升降音以 # 表示。')).toBeInTheDocument()
  })

  it('accepts a V2 draft while retaining TAB as the initial learner view', () => {
    render(<GuitarScorePreview draft={v2Draft} />)

    expect(screen.getByRole('button', { name: '六线谱' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('table', { name: '六线谱' })).toBeInTheDocument()
  })
})
