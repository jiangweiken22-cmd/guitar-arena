import { describe, expect, it } from 'vitest'
import { ownedSpiritCards, type SpiritCard, type SpiritCollection } from './spiritCards'

describe('ownedSpiritCards', () => {
  it('counts only current catalog cards and ignores duplicates and invalid sources', () => {
    const spirit = { id: 'spirit-001' } as SpiritCard
    const valid = { sourceId: 'spirit:spirit-001', sourceVersion: 'current', spirit }
    const collection: SpiritCollection = {
      catalogVersion: 'current', points: 20,
      cards: [valid, valid, { ...valid, sourceVersion: 'old' }, { ...valid, sourceId: 'unrelated' }, { ...valid, spirit: null }],
    }
    expect(ownedSpiritCards(collection)).toEqual([spirit])
    expect(ownedSpiritCards(null)).toEqual([])
  })
})
