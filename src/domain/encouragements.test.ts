import { describe, expect, it } from 'vitest'

import {
  DEFAULT_CHARACTER_ASSETS,
  NEUTRAL_CHARACTER_ASSET,
  builtinCharacterAsset,
  builtinSpeakerAssetByTemplateId,
  authorizedGuidePackId,
} from './encouragements'

describe('default role artwork lookup', () => {
  it('maps every default role by stable template id, not by display name', () => {
    const expected = {
      pangda: './assets/generated/avatar-default-pangda-20260918-transparent-1024.webp',
      momo: './assets/generated/avatar-default-momo-20260918-transparent-1024.webp',
      lili: './assets/generated/avatar-default-lili-20260918-transparent-1024.webp',
      aju: './assets/generated/avatar-default-aju-20260918-transparent-1024.webp',
      ameng: './assets/generated/avatar-default-ameng-20260918-transparent-1024.webp',
      qiqi: './assets/generated/avatar-default-qiqi-20260918-transparent-1024.webp',
    }

    expect(DEFAULT_CHARACTER_ASSETS).toEqual(expected)
    for (const [templateId, asset] of Object.entries(expected)) {
      expect(builtinSpeakerAssetByTemplateId(templateId)).toBe(asset)
    }
  })

  it('returns no role artwork for an unknown template instead of borrowing another role', () => {
    expect(builtinSpeakerAssetByTemplateId('crystal-prince')).toBeNull()
    expect(builtinSpeakerAssetByTemplateId('unknown-role')).toBeNull()
    expect(NEUTRAL_CHARACTER_ASSET).toBe('./assets/generated/character-placeholder-20260918.svg')
  })

  it('does not let a custom character name borrow a built-in role image', () => {
    expect(builtinCharacterAsset({ source: 'custom', name: '胖哒' })).toBeNull()
    expect(builtinCharacterAsset({ source: 'custom', templateId: 'custom-queen', name: '一一女王' })).toBeNull()
    expect(builtinCharacterAsset({ source: 'default', templateId: 'pangda', name: '自定义显示名' }))
      .toBe(DEFAULT_CHARACTER_ASSETS.pangda)
    expect(builtinCharacterAsset({ source: 'legacy', templateId: 'yiyi-queen', name: '一一女王' }))
      .toBe('./assets/generated/avatar-yiyi-queen-20260907.webp')
  })

  it('keeps the private magic-queen speaker pack exclusive to Ken', () => {
    expect(authorizedGuidePackId('ken', 'magic-queen')).toBe('magic-queen')
    expect(authorizedGuidePackId('test', 'magic-queen')).toBe('default-six')
    expect(authorizedGuidePackId('new-user', undefined)).toBe('default-six')
    expect(authorizedGuidePackId('new-user', 'space-voyage')).toBe('default-six')
    expect(authorizedGuidePackId('laoshi', 'forest-friends')).toBe('default-six')
    expect(authorizedGuidePackId('admin', 'ice-magic')).toBe('default-six')
  })
})
