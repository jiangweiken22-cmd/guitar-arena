import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import type { CollectionCard } from '../../lib/api/collection'
import { FALLBACK_IMAGE_URI, installImageFallback } from '../../lib/imageFallback'
import { CardImage, resolveCardMediaKind, resolveCollectionImageCandidates, resolveCollectionImageSrc } from './CardImage'

function makeCard(overrides: Partial<CollectionCard> = {}): CollectionCard {
  return {
    id: 'card-1',
    userId: 'mock-ken',
    type: 'character',
    sourceId: 'src-1',
    sourceVersion: 'v1',
    rarity: 'rare',
    imageAssetPath: null,
    imageStatus: 'ready',
    title: '测试卡牌',
    description: '',
    obtainedAt: '2026-10-01T08:00:00.000Z',
    duplicateCount: 0,
    isFavorite: false,
    ...overrides,
  }
}

describe('CardImage & resolveCollectionImageSrc', () => {
  afterEach(() => cleanup())

  it('normalizes public /assets/ paths directly without prepending /media/', () => {
    const legacy = makeCard({ imageAssetPath: '/assets/spirit-cards-v1/spirit-092.webp' })
    expect(resolveCollectionImageSrc(legacy)).toBe('./assets/spirit-cards-v1/spirit-092.webp')
    expect(resolveCollectionImageSrc(legacy)).not.toContain('/media/')

    const relative = makeCard({ imageAssetPath: './assets/spirit-portrait-001-0232dd52d43b.webp' })
    expect(resolveCollectionImageSrc(relative)).toBe('./assets/spirit-portrait-001-0232dd52d43b.webp')
  })

  it('prefers the latest spirit portrait when sourceId is spirit:spirit-XXX and keeps imageAssetPath as fallback', () => {
    const spiritCard = makeCard({
      sourceId: 'spirit:spirit-092',
      imageAssetPath: '/assets/spirit-cards-v1/spirit-092.webp',
      title: '星光精灵',
    })
    const candidates = resolveCollectionImageCandidates(spiritCard)
    expect(candidates[0]).toMatch(/^\.\/assets\/spirit-portrait-092-.*\.webp$/)
    expect(candidates[1]).toBe('./assets/spirit-cards-v1/spirit-092.webp')
  })

  it('routes true private user media paths through /media/', () => {
    const privateCard = makeCard({ imageAssetPath: 'mock-ken/c1.webp' })
    expect(resolveCollectionImageSrc(privateCard)).toBe('/media/mock-ken/c1.webp')
  })

  it('falls back through candidates to a clean placeholder and blocks global "图片走丢了"', () => {
    installImageFallback(document)
    const card = makeCard({
      sourceId: 'spirit:spirit-092',
      imageAssetPath: '/assets/spirit-cards-v1/spirit-092.webp',
      title: '星光精灵',
    })
    const { container } = render(<CardImage card={card} />)

    const firstImg = screen.getByRole('img', { name: '星光精灵卡牌插图' })
    expect(firstImg).toHaveAttribute('data-image-fallback-chain', 'pending')
    expect(firstImg.getAttribute('src')).toMatch(/^\.\/assets\/spirit-portrait-092-.*\.webp$/)

    // First candidate fails -> advances to legacy static path (still protected from global fallback)
    fireEvent.error(firstImg)
    const secondImg = screen.getByRole('img', { name: '星光精灵卡牌插图' })
    expect(secondImg).toHaveAttribute('src', './assets/spirit-cards-v1/spirit-092.webp')
    expect(secondImg.getAttribute('src')).not.toBe(FALLBACK_IMAGE_URI)

    // Second candidate fails -> switches to rounded placeholder, never global FALLBACK_IMAGE_URI
    fireEvent.error(secondImg)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('img', { name: '插画准备中' })).toHaveTextContent('插画准备中')
  })

  it('renders honest generating placeholder without <img> when imageStatus is not ready', () => {
    const pending = makeCard({ imageStatus: 'pending', imageAssetPath: '/assets/spirit-cards-v1/spirit-001.webp' })
    const { container } = render(<CardImage card={pending} />)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByText('素材生成中')).toBeInTheDocument()
  })

  it('marks spirit, egg, and knowledge cards with data-card-media-kind for blend/contain styling', () => {
    const spiritBySource = makeCard({ sourceId: 'spirit:spirit-001', title: '森弦精灵' })
    const { unmount: unmount1 } = render(<CardImage card={spiritBySource} />)
    expect(screen.getByRole('img', { name: '森弦精灵卡牌插图' })).toHaveAttribute('data-card-media-kind', 'spirit')
    unmount1()

    const spiritByPath = makeCard({ imageAssetPath: '/assets/spirit-cards-v1/spirit-021.webp', title: '旧版精灵' })
    expect(resolveCardMediaKind(spiritByPath)).toBe('spirit')

    const eggCard = makeCard({ sourceId: 'egg-qiqi-pick', imageAssetPath: './assets/generated/egg-qiqi-pick-20260907.webp', title: '奇奇拨片' })
    const { unmount: unmount2 } = render(<CardImage card={eggCard} />)
    expect(screen.getByRole('img', { name: '奇奇拨片卡牌插图' })).toHaveAttribute('data-card-media-kind', 'egg')
    unmount2()

    const knowledgeCard = makeCard({ type: 'knowledge', sourceId: 'daily-card:1', imageAssetPath: 'mock-ken/daily-cards/1.png', title: '琴桥振动' })
    render(<CardImage card={knowledgeCard} />)
    expect(screen.getByRole('img', { name: '琴桥振动卡牌插图' })).toHaveAttribute('data-card-media-kind', 'knowledge')
  })
})
