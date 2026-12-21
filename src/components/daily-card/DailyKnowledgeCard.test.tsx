import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { DailyKnowledgeCard } from './DailyKnowledgeCard'

const copy = {
  'zh-CN': { title: '琴弦为什么会发声？', fact: '拨动琴弦后，振动会通过琴桥传到琴身。', practiceTip: '慢速拨弦并听清声音。', source: '吉他基础课', imageAlt: '胖哒在练习室观察琴弦振动' },
  en: { title: 'Why do guitar strings make sound?', fact: 'The vibrating string transfers energy to the guitar body through the bridge.', practiceTip: 'Pluck slowly and listen closely.', source: 'Guitar basics', imageAlt: 'Panda watches a guitar string vibrate' },
}

describe('DailyKnowledgeCard', () => {
  it('shows only the selected language after the complete illustration', () => {
    const { container } = render(
      <DailyKnowledgeCard illustrationSrc="/daily-card.png" locale="en" copy={copy} />,
    )
    const art = container.querySelector('figure')
    const image = screen.getByRole('img', { name: copy.en.imageAlt })

    expect(art).toHaveAttribute('data-aspect-ratio', '9:16')
    expect(art).toContainElement(image)
    expect(image).toHaveAttribute('width', '1152')
    expect(image).toHaveAttribute('height', '2048')
    expect(art).not.toHaveTextContent(copy.en.title)
    expect(screen.queryByRole('heading', { name: copy['zh-CN'].title })).toBeNull()
    expect(screen.getByRole('heading', { name: copy.en.title }).closest('figure')).toBeNull()
    expect(screen.getByText(copy.en.fact).closest('figure')).toBeNull()
    expect(screen.getByText(/Practice tip:/)).toBeInTheDocument()
    expect(screen.getByText(/Source category \(no verified reference\):/)).toBeInTheDocument()
    const text = screen.getByRole('region', { name: 'Knowledge card text' })
    expect(art?.nextElementSibling).toBe(text)
    expect(text).toHaveAttribute('data-copy-placement', 'outside-illustration')
    expect(text).toContainElement(screen.getByRole('heading', { name: copy.en.title }))
    expect(text).toContainElement(screen.getByText(copy.en.fact))
    expect(text).not.toHaveTextContent(copy['zh-CN'].fact)
  })

  it('keeps artwork 9:16 and lets long text expand without covering the illustration', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/components/daily-card/daily-knowledge-card.css'), 'utf8')
    expect(css).toMatch(/\.daily-knowledge-card-art\s*\{[^}]*aspect-ratio:\s*9\s*\/\s*16;/)
    expect(css).toMatch(/\.daily-knowledge-card-image\s*\{[^}]*object-fit:\s*contain;/)
    expect(css).not.toMatch(/\.daily-knowledge-card-copy\s*\{[^}]*position:\s*absolute;/)
    expect(css).not.toMatch(/\.daily-knowledge-card-copy\s*\{[^}]*height:/)
    expect(css).toMatch(/\.daily-knowledge-card-copy\s*\{[^}]*overflow-wrap:\s*anywhere;/)
  })

  it('shows an honest unavailable state when no illustration is supplied', () => {
    render(<DailyKnowledgeCard illustrationSrc={null} locale="zh-CN" copy={copy} />)
    expect(screen.getByRole('status')).toHaveTextContent('插画暂时无法显示')
  })

  it('does not mix Chinese facts into an English card when translation is unavailable', () => {
    const { container } = render(<DailyKnowledgeCard illustrationSrc="/daily-card.png" locale="en" copy={{ ...copy, en: { ...copy.en, unavailable: true } }} />)
    const card = within(container)
    expect(card.getByRole('status')).toHaveTextContent('English content is temporarily unavailable')
    expect(card.queryByRole('heading', { name: copy['zh-CN'].title })).not.toBeInTheDocument()
    expect(card.queryByText(copy['zh-CN'].fact)).not.toBeInTheDocument()
    expect(card.queryByText(copy.en.fact)).not.toBeInTheDocument()
  })
})
