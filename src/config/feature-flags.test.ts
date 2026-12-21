import { describe, expect, it } from 'vitest'

import { FEATURE_FLAGS } from './feature-flags'

describe('feature flags', () => {
  it('keeps experimental capabilities explicit at release time', () => {
    expect(FEATURE_FLAGS).toEqual({
      stablePitchProvider: true,
      localPostPracticeTranscription: false,
      autoStringFretUnlock: false,
      // 练吉他最终计划 §17 P0 五项新能力开关:默认全开
      'character-roster-v2': true,
      'kimi-image-only': true,
      'chest-opening-v2': true,
      'collection-cards-v1': true,
    })
  })
})
