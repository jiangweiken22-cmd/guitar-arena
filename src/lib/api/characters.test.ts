import { describe, expect, it } from 'vitest'

/* 2026-10-03 换装双写:按 templateId 在花名册全区找目标(主角/配角/候选) */
import { findRosterCharacterByTemplateId } from './characters'

describe('findRosterCharacterByTemplateId', () => {
  const character = (id: string, templateId?: string) => ({ id, templateId }) as any
  it('主角/配角/候选都能命中;无花名册返回 null', () => {
    const presentation = {
      activeProtagonist: character('c-queen', 'yiyi-queen'),
      activeCompanions: [character('c-rainbow', 'rainbow-kitty')],
      candidateCharacters: [character('c-phantom', 'phantom-kitty')],
    }
    expect(findRosterCharacterByTemplateId(presentation, 'yiyi-queen')?.id).toBe('c-queen')
    expect(findRosterCharacterByTemplateId(presentation, 'rainbow-kitty')?.id).toBe('c-rainbow')
    expect(findRosterCharacterByTemplateId(presentation, 'phantom-kitty')?.id).toBe('c-phantom')
    expect(findRosterCharacterByTemplateId(presentation, 'pangda')).toBeNull()
    expect(findRosterCharacterByTemplateId({ activeProtagonist: null, activeCompanions: [], candidateCharacters: [] }, 'pangda')).toBeNull()
  })
})
