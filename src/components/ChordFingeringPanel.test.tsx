import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ChordFingeringPanel } from './ChordFingeringPanel'

afterEach(cleanup)

describe('ChordFingeringPanel', () => {
  it('shows a six-string C fingering and lets the learner confirm it', async () => {
    const onSelect = vi.fn()
    const user = userEvent.setup()
    render(<ChordFingeringPanel chordName="C" onSelect={onSelect} />)

    expect(screen.getByRole('heading', { name: 'C 和弦指法' })).toBeInTheDocument()
    expect(screen.getByLabelText('C 六线和弦图')).toHaveTextContent('×')
    expect(screen.getByText(/食指按第 2 弦 1 品/)).toBeInTheDocument()
    expect(screen.getByText(/建议从第 5 弦向第 1 弦下扫/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '使用此指法' }))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'C-open' }))
  })

  it('does not invent a fingering for an unsupported chord', () => {
    render(<ChordFingeringPanel chordName="B7" />)

    expect(screen.getByText('暂未收录 B7 的标准调弦指法，请手动补充后再练习。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '使用此指法' })).not.toBeInTheDocument()
  })
})
