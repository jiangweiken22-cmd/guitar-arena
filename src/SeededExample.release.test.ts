import { describe, expect, it, vi } from 'vitest'

import { buildSeededExampleScore } from './views/shared'

describe('内置结构化练习曲发布边界', () => {
  it('does not fetch or persist an external score-image fixture', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    const score = await buildSeededExampleScore()

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(score.sourceImage).toBeUndefined()
    expect(score.sourceFileName).toBe('builtin-structured-score')
    expect(score.draft.events.length).toBeGreaterThan(0)
  })
})
