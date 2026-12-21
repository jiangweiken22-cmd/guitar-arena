import { describe, expect, it } from 'vitest'

import {
  canCraftSkill,
  craftSkill,
  createProgress,
  recordFirstSkillScore,
  refreshProgress,
  skillLevel,
} from './progress'
import { inferScoreTechniques, scoreKeyForDraft } from './skills'

const playableDraft = {
  title: '技能练习曲',
  tuning: 'standard' as const,
  events: [
    { id: 'n1', bar: 1, beat: 1, kind: 'note' as const, strings: [1], frets: [0], confidence: .9 },
    { id: 'n2', bar: 1, beat: 2, kind: 'note' as const, strings: [2], frets: [3], confidence: .9 },
    { id: 'c1', bar: 2, beat: 1, kind: 'chord' as const, chord: 'C', strings: [5, 4, 3], frets: [3, 2, 0], confidence: .9 },
    { id: 'c2', bar: 2, beat: 3, kind: 'chord' as const, chord: 'G', strings: [6, 5, 4], frets: [3, 2, 0], confidence: .9 },
    { id: 's1', bar: 3, beat: 1, kind: 'strum' as const, chord: 'G', strumDirection: 'down' as const, confidence: .9 },
    { id: 's2', bar: 3, beat: 3, kind: 'strum' as const, chord: 'G', strumDirection: 'up' as const, confidence: .9 },
  ],
}

describe('score technique inference', () => {
  it('identifies only techniques with explicit, confirmed score evidence', () => {
    expect(inferScoreTechniques(playableDraft)).toEqual([
      'single-note',
      'open-string',
      'string-change',
      'chord',
      'chord-change',
      'down-strum',
      'up-strum',
    ])
  })

  it('does not infer a technique from incomplete positions or an unlabelled sweep', () => {
    expect(inferScoreTechniques({
      title: '不完整草稿',
      tuning: 'standard',
      events: [
        { id: 'n1', bar: 1, beat: 1, kind: 'note', strings: [1, 2], frets: [0], confidence: .9 },
        { id: 's1', bar: 1, beat: 2, kind: 'strum', confidence: .9 },
      ],
    })).toEqual([])
  })

  it('creates a stable score key that ignores OCR event ids and confidence', async () => {
    const sameMusic = {
      ...playableDraft,
      events: [...playableDraft.events].reverse().map((event, index) => ({ ...event, id: `new-${index}`, confidence: .51 })),
    }
    const changedMusic = {
      ...playableDraft,
      events: playableDraft.events.map((event, index) => index === 0 ? { ...event, frets: [1] } : event),
    }

    await expect(scoreKeyForDraft(sameMusic)).resolves.toBe(await scoreKeyForDraft(playableDraft))
    await expect(scoreKeyForDraft(changedMusic)).resolves.not.toBe(await scoreKeyForDraft(playableDraft))
  })
})

describe('skill progress', () => {
  it("lights a score's techniques only for its first reliable score at 80 percent or higher", () => {
    const first = recordFirstSkillScore(createProgress(), {
      scoreKey: 'score-a',
      techniqueIds: ['single-note', 'string-change'],
      reliable: true,
      accuracy: 80,
    })
    const retry = recordFirstSkillScore(first.progress, {
      scoreKey: 'score-a',
      techniqueIds: ['single-note', 'string-change'],
      reliable: true,
      accuracy: 100,
    })
    const lowFirst = recordFirstSkillScore(first.progress, {
      scoreKey: 'score-b',
      techniqueIds: ['single-note'],
      reliable: true,
      accuracy: 79.99,
    })
    const lowRetry = recordFirstSkillScore(lowFirst.progress, {
      scoreKey: 'score-b',
      techniqueIds: ['single-note'],
      reliable: true,
      accuracy: 100,
    })

    expect(first.newlyUnlockedTechniqueIds).toEqual(['single-note', 'string-change'])
    expect(skillLevel(first.progress, 'single-note')).toBe(1)
    expect(retry.newlyUnlockedTechniqueIds).toEqual([])
    expect(retry.progress).toBe(first.progress)
    expect(lowFirst.newlyUnlockedTechniqueIds).toEqual([])
    expect(lowRetry.newlyUnlockedTechniqueIds).toEqual([])
    expect(lowRetry.progress).toBe(lowFirst.progress)
    expect(lowRetry.progress.evaluatedScoreKeys).toContain('score-b')
    expect(lowRetry.progress.passedScoreKeysByTechnique['single-note']).toEqual(['score-a'])
  })

  it('does not consume the first attempt when the signal is unreliable', () => {
    const initial = { ...createProgress(), points: 42, inventory: ['sticker-sun'] }
    const lowSignal = recordFirstSkillScore(initial, {
      scoreKey: 'score-low-signal',
      techniqueIds: ['single-note'],
      reliable: false,
      accuracy: 100,
      completion: 1,
    })
    const clearRetry = recordFirstSkillScore(lowSignal.progress, {
      scoreKey: 'score-low-signal',
      techniqueIds: ['single-note'],
      reliable: true,
      accuracy: 80,
      completion: .8,
    })

    expect(lowSignal.progress).toBe(initial)
    expect(lowSignal.progress.evaluatedScoreKeys).toEqual([])
    expect(clearRetry.newlyUnlockedTechniqueIds).toEqual(['single-note'])
    expect(clearRetry.progress.points).toBe(42)
    expect(clearRetry.progress.inventory).toEqual(['sticker-sun'])
  })

  it('locks a reliable first low score without rewriting it or issuing rewards on retries', () => {
    const initial = { ...createProgress(), points: 42, inventory: ['sticker-sun'] }
    const firstLow = recordFirstSkillScore(initial, {
      scoreKey: 'score-first-low',
      techniqueIds: ['single-note'],
      reliable: true,
      accuracy: 79.99,
      completion: 1,
    })
    const retryHigh = recordFirstSkillScore(firstLow.progress, {
      scoreKey: 'score-first-low',
      techniqueIds: ['single-note'],
      reliable: true,
      accuracy: 100,
      completion: 1,
    })

    expect(firstLow.progress.evaluatedScoreKeys).toEqual(['score-first-low'])
    expect(firstLow.progress.passedScoreKeysByTechnique['single-note']).toBeUndefined()
    expect(retryHigh.progress).toBe(firstLow.progress)
    expect(retryHigh.newlyUnlockedTechniqueIds).toEqual([])
    expect(retryHigh.newlyUpgradedTechniqueIds).toEqual([])
    expect(retryHigh.progress.points).toBe(42)
    expect(retryHigh.progress.inventory).toEqual(['sticker-sun'])
  })

  it('does not consume a score attempt until at least 80 percent of it is completed', () => {
    const incomplete = recordFirstSkillScore(createProgress(), {
      scoreKey: 'score-a',
      techniqueIds: ['single-note'],
      reliable: true,
      accuracy: 100,
      completion: .79,
    })

    expect(incomplete.progress.evaluatedScoreKeys).toEqual([])
    expect(incomplete.newlyUnlockedTechniqueIds).toEqual([])
  })

  it('levels a base skill through three different passed scores and then crafts its combined skill', () => {
    let progress = createProgress()
    for (const scoreKey of ['score-a', 'score-b', 'score-c']) {
      progress = recordFirstSkillScore(progress, {
        scoreKey,
        techniqueIds: ['single-note', 'string-change'],
        reliable: true,
        accuracy: 88,
      }).progress
    }

    expect(skillLevel(progress, 'single-note')).toBe(3)
    expect(canCraftSkill(progress, 'melody-flow')).toBe(true)

    progress = craftSkill(progress, 'melody-flow')
    expect(progress.craftedTechniqueIds).toContain('melody-flow')
    expect(() => craftSkill(progress, 'melody-flow')).toThrow('已经合成')
  })

  it('reports later passed songs as upgrades and stops at LV3', () => {
    let progress = createProgress()
    const first = recordFirstSkillScore(progress, { scoreKey: 'score-a', techniqueIds: ['single-note'], reliable: true, accuracy: 88 })
    progress = first.progress
    const second = recordFirstSkillScore(progress, { scoreKey: 'score-b', techniqueIds: ['single-note'], reliable: true, accuracy: 88 })
    progress = second.progress
    const third = recordFirstSkillScore(progress, { scoreKey: 'score-c', techniqueIds: ['single-note'], reliable: true, accuracy: 88 })
    progress = third.progress
    const capped = recordFirstSkillScore(progress, { scoreKey: 'score-d', techniqueIds: ['single-note'], reliable: true, accuracy: 88 })

    expect(first.newlyUnlockedTechniqueIds).toEqual(['single-note'])
    expect(second.newlyUpgradedTechniqueIds).toEqual(['single-note'])
    expect(third.newlyUpgradedTechniqueIds).toEqual(['single-note'])
    expect(capped.newlyUpgradedTechniqueIds).toEqual([])
    expect(capped.progress.passedScoreKeysByTechnique['single-note']).toEqual(['score-a', 'score-b', 'score-c'])
  })

  it('adds empty skill fields when an older profile is opened', () => {
    const legacy = { ...createProgress(), evaluatedScoreKeys: undefined, passedScoreKeysByTechnique: undefined, craftedTechniqueIds: undefined } as unknown as Parameters<typeof refreshProgress>[0]

    expect(refreshProgress(legacy, '2026-08-23')).toMatchObject({
      evaluatedScoreKeys: [],
      passedScoreKeysByTechnique: {},
      craftedTechniqueIds: [],
    })
  })
})
