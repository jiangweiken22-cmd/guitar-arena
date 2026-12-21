import { describe, expect, it } from 'vitest'

import { BEETHOVEN_9_MEASURES, BEETHOVEN_9_TARGETS } from './beethoven9'

describe('P0 structured practice sample', () => {
  it('keeps the structured 17-bar TAB example deterministic without release media fixtures', () => {
    expect(BEETHOVEN_9_MEASURES).toBe(17)
    expect(BEETHOVEN_9_TARGETS).toHaveLength(129)
    expect(BEETHOVEN_9_TARGETS.every((target, index) => index === 0 || target.onsetMs > BEETHOVEN_9_TARGETS[index - 1].onsetMs)).toBe(true)
  })
})
