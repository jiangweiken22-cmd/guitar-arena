import { describe, expect, it } from 'vitest'
import { scorePractice } from './practice'
import type { PracticeMetric } from './types'

const reliable: PracticeMetric[] = [
  { kind: 'note', hit: true, timing: 1, clarity: 1, confidence: 0.96 },
  { kind: 'chord', hit: true, timing: 0.8, clarity: 0.7, confidence: 0.9 },
  { kind: 'strum', hit: false, timing: 0.5, clarity: 0.4, confidence: 0.88 }
]

describe('scorePractice', () => {
  it('uses the published encouraging score weights', () => {
    const result = scorePractice(reliable, 0.8)

    expect(result.reliable).toBe(true)
    expect(result.score).toBe(71)
    expect(result.accuracy).toBe(67)
  })

  it('does not penalize low-confidence events', () => {
    const result = scorePractice([
      reliable[0],
      { kind: 'note', hit: false, timing: 0, clarity: 0, confidence: 0.2 }
    ], 1)

    expect(result.score).toBe(100)
    expect(result.excludedEvents).toBe(1)
  })

  it('marks a session unscored when fewer than half the events are reliable', () => {
    const result = scorePractice([
      { kind: 'note', hit: true, timing: 1, clarity: 1, confidence: 0.9 },
      { kind: 'note', hit: false, timing: 0, clarity: 0, confidence: 0.1 },
      { kind: 'note', hit: false, timing: 0, clarity: 0, confidence: 0.1 }
    ], 1)

    expect(result.reliable).toBe(false)
    expect(result.score).toBeNull()
  })

  it('does not treat a silent session as reliable just because every missed target is certain', () => {
    const result = scorePractice([
      { kind: 'note', hit: false, timing: 0, clarity: 0, confidence: 1 },
      { kind: 'note', hit: false, timing: 0, clarity: 0, confidence: 1 },
    ], 1)

    expect(result).toMatchObject({ reliable: false, score: null, accuracy: null })
  })
})
