import { describe, expect, it } from 'vitest'

import { buildPracticeFeedback, compensateTargets, estimateTuningOffsetCents } from './feedback'
import type { PitchEvidence, TargetEvent } from './audio'

const target = (id: string, onsetMs: number, expectedHz: number, bar: number, beat: number): TargetEvent => ({
  id, onsetMs, kind: 'note', expectedFrequenciesHz: [expectedHz], bar, beat, string: 1, fret: 0, fingering: '右手 i 指拨 1 弦',
})

const evidence = (onsetMs: number, frequenciesHz: number[], confidence = .9): PitchEvidence => ({ onsetMs, frequenciesHz, confidence, rmsDb: -18 })

describe('tuning offset estimate', () => {
  it('uses stable near-target samples to compensate a whole-guitar detune', () => {
    const offset = estimateTuningOffsetCents([
      { expectedHz: 440, observedHz: 423.8, confidence: .9 },
      { expectedHz: 329.63, observedHz: 317.6, confidence: .9 },
      { expectedHz: 293.66, observedHz: 282.9, confidence: .9 },
      { expectedHz: 261.63, observedHz: 252.1, confidence: .9 },
    ])
    expect(offset).toBeCloseTo(-64, 0)
  })

  it('declines unstable or semitone-away data rather than compensating it', () => {
    expect(estimateTuningOffsetCents([{ expectedHz: 440, observedHz: 466.16, confidence: .9 }])).toBeNull()
    expect(estimateTuningOffsetCents([{ expectedHz: 440, observedHz: 423.8, confidence: .2 }])).toBeNull()
  })

  it('requires samples from multiple open-string references', () => {
    expect(estimateTuningOffsetCents([
      { expectedHz: 440, observedHz: 423.8, confidence: .9 },
      { expectedHz: 440, observedHz: 423.8, confidence: .9 },
      { expectedHz: 440, observedHz: 423.8, confidence: .9 },
    ])).toBeNull()
  })

  it('applies an established offset to future expected pitches without mutation', () => {
    const original = [target('x', 0, 440, 1, 1)]
    const adjusted = compensateTargets(original, -65)
    expect(adjusted[0].expectedFrequenciesHz[0]).toBeCloseTo(423.8, 0)
    expect(original[0].expectedFrequenciesHz[0]).toBe(440)
  })
})

describe('practice feedback', () => {
  const targets = [
    target('m1b1', 0, 440, 1, 1),
    target('m1b2', 800, 493.88, 1, 2),
    target('m2b1', 1600, 523.25, 2, 1),
  ]

  it('separates clear wrong notes, unclear tone and isolated missed notes with precise advice', () => {
    const result = buildPracticeFeedback(targets, [
      evidence(0, [466.16]),
      evidence(800, [493.88], .2),
    ])

    expect(result.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'wrong-note', bar: 1, beat: 1, advice: expect.stringContaining('右手 i 指') }),
      expect.objectContaining({ kind: 'unclear-tone', bar: 1, beat: 2 }),
      expect.objectContaining({ kind: 'missed-note', bar: 2, beat: 1 }),
    ]))
  })

  it('turns contiguous skipped targets into a review reminder instead of wrong notes', () => {
    const result = buildPracticeFeedback([...targets, target('m2b2', 2400, 587.33, 2, 2)], [evidence(2400, [587.33])])
    expect(result.errors.filter((item) => item.kind === 'wrong-note')).toHaveLength(0)
    expect(result.reminders).toContain('第 1–2 小节有跳过的片段，复盘时可以回到这里慢练。')
  })

  it('keeps a same-pitch mistake at its nearest scheduled target instead of skipping ahead', () => {
    const repeatedPitchTargets = [
      target('m1b1', 0, 440, 1, 1),
      target('m1b2', 800, 493.88, 1, 2),
      target('m2b1', 1600, 440, 2, 1),
    ]

    const result = buildPracticeFeedback(repeatedPitchTargets, [evidence(0, [440]), evidence(800, [440])])

    expect(result.errors).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'wrong-note', bar: 1, beat: 2 })]))
    expect(result.reminders).toHaveLength(0)
  })

  it('does not turn an early same-pitch attack into a future correct target', () => {
    const targetsWithFutureMatch = [
      target('m1b1', 0, 493.88, 1, 1),
      target('m1b2', 500, 440, 1, 2),
    ]

    const result = buildPracticeFeedback(targetsWithFutureMatch, [evidence(0, [440])])

    expect(result.errors).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'wrong-note', bar: 1, beat: 1 })]))
    expect(result.reminders).toHaveLength(0)
  })

  it('does not classify a near-tuning-offset note as wrong', () => {
    const result = buildPracticeFeedback(targets, [evidence(0, [423.8])], -65)
    expect(result.errors.find((item) => item.bar === 1 && item.beat === 1)).toBeUndefined()
  })
})
