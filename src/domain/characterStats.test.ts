import { describe, expect, it } from 'vitest'
import { validateCharacterStats } from './stats'

describe('character statistics response validation', () => {
  const valid = { characterId: 'c-1', total: 3, posters: 1, knowledgeCards: 2, roles: { protagonist: 1, companion: 1, guest: 1, other: 0 } }
  it('accepts consistent integer counts and rejects incomplete, mismatched or invalid counts', () => {
    expect(validateCharacterStats(valid, 'c-1')).toBe(true)
    for (const data of [null, {}, { ...valid, roles: null }, { ...valid, total: 4 }, { ...valid, posters: -1 }, { ...valid, knowledgeCards: 1.5 }]) {
      expect(validateCharacterStats(data, 'c-1')).toBe(false)
    }
    expect(validateCharacterStats(valid, 'c-2')).toBe(false)
  })
})
