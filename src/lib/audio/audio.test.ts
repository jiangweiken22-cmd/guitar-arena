import { describe, expect, it } from 'vitest'

import {
  classifyTargetEventEvidence,
  detectNoteOnset,
  type PitchEvidence,
  type TargetEvent,
} from './audio'

const target = (id: string, onsetMs: number, expectedFrequenciesHz: number[]): TargetEvent => ({
  id,
  onsetMs,
  kind: expectedFrequenciesHz.length > 1 ? 'chord' : 'note',
  expectedFrequenciesHz,
})

const evidence = (
  onsetMs: number,
  frequenciesHz: number[],
  overrides: Partial<PitchEvidence> = {},
): PitchEvidence => ({
  onsetMs,
  frequenciesHz,
  confidence: 0.95,
  rmsDb: -18,
  ...overrides,
})

describe('offline video evidence classification', () => {
  it('classifies a matching note as correct', () => {
    const result = classifyTargetEventEvidence(
      target('n1', 1000, [440]),
      evidence(1020, [440.5]),
    )

    expect(result.classification).toBe('correct')
    expect(result.timingErrorMs).toBe(20)
    expect(result.matchedFrequenciesHz).toHaveLength(1)
  })

  it('classifies a clear mismatch and reports missing and extra tones', () => {
    const result = classifyTargetEventEvidence(
      target('c1', 1000, [261.63, 329.63, 392]),
      evidence(1005, [277.18, 329.63]),
    )

    expect(result.classification).toBe('wrong-note')
    expect(result.missingFrequenciesHz).toEqual(expect.arrayContaining([261.63, 392]))
    expect(result.extraFrequenciesHz).toEqual([277.18])
  })

  it('finds a complete tolerance-valid assignment for ambiguous tones', () => {
    const result = classifyTargetEventEvidence(
      target('c2', 1000, [440, 460]),
      evidence(1000, [450, 430]),
    )

    expect(result.classification).toBe('correct')
    expect(result.matchedFrequenciesHz).toEqual([440, 460])
    expect(result.missingFrequenciesHz).toEqual([])
    expect(result.extraFrequenciesHz).toEqual([])
  })

  it('keeps low-confidence or absent evidence unscored', () => {
    const unclear = classifyTargetEventEvidence(
      target('n1', 1000, [440]),
      evidence(1000, [440], { confidence: 0.2 }),
    )
    const missed = classifyTargetEventEvidence(target('n2', 1200, [440]))

    expect(unclear.classification).toBe('unclear')
    expect(missed.classification).toBe('missed')
  })
})

describe('offline video note onset', () => {
  it('detects a renewed same-pitch attack without counting a sustain frame', () => {
    expect(detectNoteOnset({
      rmsDb: -21,
      peak: 0.55,
      clippingRatio: 0,
      frequencyHz: 440,
      previousRmsDb: -23,
      previousPeak: 0.4,
      previousFrequencyHz: 440,
    })).toBe(true)

    expect(detectNoteOnset({
      rmsDb: -21,
      peak: 0.43,
      clippingRatio: 0,
      frequencyHz: 440,
      previousRmsDb: -22,
      previousPeak: 0.42,
      previousFrequencyHz: 440,
    })).toBe(false)
  })
})
