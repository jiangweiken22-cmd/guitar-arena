import { describe, expect, it } from 'vitest'

import { BEETHOVEN_9_MEASURES, BEETHOVEN_9_TARGETS, tabFrequency } from './beethoven9'

describe('Beethoven 9 bundled practice score', () => {
  it('keeps the manually checked 17-bar attack sequence valid and chronological', () => {
    expect(BEETHOVEN_9_MEASURES).toBe(17)
    expect(BEETHOVEN_9_TARGETS).toHaveLength(129)
    expect(new Set(BEETHOVEN_9_TARGETS.map((target) => target.bar))).toEqual(new Set(Array.from({ length: 17 }, (_, index) => index + 1)))
    expect(BEETHOVEN_9_TARGETS.every((target, index) => index === 0 || target.onsetMs > BEETHOVEN_9_TARGETS[index - 1].onsetMs)).toBe(true)
    expect(BEETHOVEN_9_TARGETS.every((target) => target.expectedFrequenciesHz.every((frequency) => Number.isFinite(frequency) && frequency > 60))).toBe(true)
  })

  it('scores each chord from its lowest bass/root note instead of its tab display order', () => {
    expect(BEETHOVEN_9_TARGETS[0]).toMatchObject({ bar: 1, beat: 1, kind: 'chord', string: 5, fret: 3, fingering: expect.stringContaining('单独拨') })
    expect(BEETHOVEN_9_TARGETS[0].expectedFrequenciesHz).toEqual([expect.closeTo(tabFrequency(5, 3), 2)])
    expect(BEETHOVEN_9_TARGETS.find((target) => target.id === 'beethoven-9-m4-s1')).toMatchObject({ string: 6, fret: 3 })
    expect(BEETHOVEN_9_TARGETS.at(-1)).toMatchObject({ bar: 17, kind: 'chord', string: 6, fret: 3 })
    expect(tabFrequency(1, 0)).toBeCloseTo(329.63, 2)
    expect(tabFrequency(6, 3)).toBeCloseTo(98, 1)
  })
})
