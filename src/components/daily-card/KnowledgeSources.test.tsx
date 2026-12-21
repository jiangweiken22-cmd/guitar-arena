import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { dailyKnowledgeSourceFixture as ref } from '../../test/dailyKnowledgeSourceFixture'
import { KnowledgeSources } from './KnowledgeSources'
import { DailyKnowledgeCard } from './DailyKnowledgeCard'

afterEach(cleanup)

it('renders frozen bilingual references outside the illustration with keyboard-safe links and review dates', () => {
  const copy = { title: 'Rests', fact: 'Count silent beats.', practiceTip: 'Clap then pause.', imageAlt: 'Garden', sourceReferences: [ref] }
  const { container, rerender } = render(<DailyKnowledgeCard illustrationSrc="/card.png" locale="en" copy={{ en: copy, 'zh-CN': copy }} />)
  const source = screen.getByRole('region', { name: 'Knowledge sources' })
  const link = within(source).getByRole('link', { name: 'Rest Duration' })
  expect(link).toHaveAttribute('href', ref.url)
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  expect(source).toHaveTextContent('Checked 2026-10-16')
  expect(container.querySelector('figure')).not.toContainElement(source)
  expect(screen.getByRole('region', { name: 'Knowledge card text' })).toContainElement(source)
  rerender(<DailyKnowledgeCard illustrationSrc="/card.png" locale="zh-CN" copy={{ en: copy, 'zh-CN': copy }} />)
  expect(screen.getByRole('link', { name: '休止符时值' })).toHaveAttribute('href', ref.url)
  expect(screen.getByRole('region', { name: '知识来源' })).toHaveTextContent('核对于 2026-10-16')
})

it('labels category-only legacy notes honestly and never fabricates links', () => {
  render(<KnowledgeSources categoryNote="Guitar basics" locale="en" />)
  expect(screen.getByText(/Source category \(no verified reference\):/)).toHaveTextContent('Guitar basics')
  expect(screen.queryByRole('link')).toBeNull()
})

it('rejects unsafe/incomplete links, escapes source titles, and gives admins the frozen evidence record', () => {
  const unsafe = ['javascript:alert(1)', 'http://example.com', 'https://user:pass@example.com', 'https://example.com/with space', 'https://example.com\\bad']
    .map((url) => ({ ...ref, url }))
  const { container } = render(<KnowledgeSources references={[...unsafe, { ...ref, verifiedAt: '2026-02-30' }, { ...ref, title: { ...ref.title, en: '<img src=x onerror=alert(1)>' } }]} locale="en" showEvidence />)
  expect(screen.getAllByRole('link')).toHaveLength(1)
  expect(screen.getByRole('link')).toHaveTextContent('<img src=x onerror=alert(1)>')
  expect(container.querySelector('img')).toBeNull()
  expect(screen.getByText('Evidence record')).toBeInTheDocument()
  expect(screen.getByText(new RegExp(ref.evidenceId))).toBeInTheDocument()
  expect(screen.getByText(`SHA-256: ${ref.captureSha256}`)).toBeInTheDocument()
})

it('keeps bilingual citations readable even while English prose is unavailable', () => {
  const copy = { title: '', fact: '', practiceTip: '', imageAlt: 'Card', unavailable: true, sourceReferences: [ref] }
  render(<DailyKnowledgeCard illustrationSrc={null} locale="en" copy={{ en: copy, 'zh-CN': copy }} />)
  expect(screen.getByRole('link', { name: 'Rest Duration' })).toBeInTheDocument()
  expect(screen.getByText('English content is temporarily unavailable. Switch to Chinese to read this card.')).toBeInTheDocument()
})
