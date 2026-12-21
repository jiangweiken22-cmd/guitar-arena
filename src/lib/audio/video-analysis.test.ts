import { describe, expect, it } from 'vitest'

import type { TargetEvent } from './audio'
import { analyzePerformancePcm } from './video-analysis'

const SAMPLE_RATE = 16_000

function silence(seconds: number): Float32Array {
  return new Float32Array(Math.round(seconds * SAMPLE_RATE))
}

/** Sustained sine with short fades so edges do not click. */
function tone(frequencyHz: number, seconds: number, amplitude = 0.5): Float32Array {
  const length = Math.round(seconds * SAMPLE_RATE)
  const out = new Float32Array(length)
  const fade = Math.min(Math.round(0.01 * SAMPLE_RATE), Math.floor(length / 4))
  for (let index = 0; index < length; index += 1) {
    let envelope = 1
    if (index < fade) envelope = index / fade
    if (index > length - fade) envelope = (length - index) / fade
    out[index] = amplitude * envelope * Math.sin((2 * Math.PI * frequencyHz * index) / SAMPLE_RATE)
  }
  return out
}

/** Plucked note: instant attack, exponential decay. */
function pluck(frequencyHz: number, seconds = 0.2, amplitude = 0.6): Float32Array {
  const length = Math.round(seconds * SAMPLE_RATE)
  const out = new Float32Array(length)
  const tau = seconds / 3
  for (let index = 0; index < length; index += 1) {
    out[index] = amplitude * Math.exp(-index / (tau * SAMPLE_RATE)) * Math.sin((2 * Math.PI * frequencyHz * index) / SAMPLE_RATE)
  }
  return out
}

function concat(...parts: Float32Array[]): Float32Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Float32Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** Plucks at exact onset times (seconds), with silence elsewhere. */
function pluckSequence(onsetsSeconds: number[], frequenciesHz: number[], tailSeconds = 0.4): Float32Array {
  const out = new Float32Array(Math.round((onsetsSeconds[onsetsSeconds.length - 1] + tailSeconds) * SAMPLE_RATE))
  onsetsSeconds.forEach((onset, index) => {
    const note = pluck(frequenciesHz[index], 0.2)
    const start = Math.round(onset * SAMPLE_RATE)
    out.set(note.slice(0, Math.min(note.length, out.length - start)), start)
  })
  return out
}

const target = (id: string, onsetMs: number, frequencyHz: number): TargetEvent => ({
  id,
  onsetMs,
  kind: 'note',
  expectedFrequenciesHz: [frequencyHz],
})

describe('analyzePerformancePcm', () => {
  it('measures a clean sustained in-tune tone', () => {
    const report = analyzePerformancePcm({ samples: tone(220, 2), sampleRate: SAMPLE_RATE })

    expect(report.metrics.durationSeconds).toBeCloseTo(2, 1)
    expect(report.metrics.voicedRatio).toBeGreaterThan(0.9)
    expect(report.metrics.medianCentsOff).not.toBeNull()
    expect(Math.abs(report.metrics.medianCentsOff as number)).toBeLessThanOrEqual(12)
    expect(report.metrics.pitchStabilityCents).not.toBeNull()
    expect(report.metrics.pitchStabilityCents as number).toBeLessThan(15)
    expect(report.metrics.onsetCount).toBe(1)
    expect(report.metrics.pauseCount).toBe(0)
    expect(report.metrics.longestRunSeconds).toBeGreaterThan(1.5)
    expect(report.metrics.rhythmRegularity).toBeNull()
    expect(report.metrics.targetMatched).toBeNull()
    expect(report.metrics.targetTotal).toBeNull()
    expect(report.verdicts.some((verdict) => verdict.kind === 'strength')).toBe(true)
  })

  it('reports a sharp median deviation with a located improvement verdict', () => {
    const sharpHz = 220 * 2 ** (45 / 1200)
    const report = analyzePerformancePcm({ samples: tone(sharpHz, 2), sampleRate: SAMPLE_RATE })

    expect(report.metrics.medianCentsOff).not.toBeNull()
    expect(report.metrics.medianCentsOff as number).toBeGreaterThan(30)
    expect(report.metrics.medianCentsOff as number).toBeLessThan(60)
    const pitchVerdict = report.verdicts.find((verdict) => verdict.title === '音准有点跑偏')
    expect(pitchVerdict?.kind).toBe('improvement')
    expect(pitchVerdict?.atSeconds).toBeTypeOf('number')
    expect(pitchVerdict?.detail).toContain('音分')
  })

  it('counts onsets and scores a regular rhythm highly', () => {
    const onsets = [0.3, 0.8, 1.3, 1.8, 2.3, 2.8]
    const report = analyzePerformancePcm({
      samples: pluckSequence(onsets, [196, 220, 246.94, 220, 196, 174.61]),
      sampleRate: SAMPLE_RATE,
    })

    expect(report.metrics.onsetCount).toBeGreaterThanOrEqual(5)
    expect(report.metrics.onsetCount).toBeLessThanOrEqual(7)
    expect(report.metrics.rhythmRegularity).not.toBeNull()
    expect(report.metrics.rhythmRegularity as number).toBeGreaterThan(0.75)
    expect(report.metrics.pauseCount).toBe(0)
  })

  it('flags an irregular rhythm as an improvement', () => {
    const onsets = [0.3, 0.5, 1.4, 1.7, 2.9]
    const report = analyzePerformancePcm({
      samples: pluckSequence(onsets, [220, 220, 220, 220, 220]),
      sampleRate: SAMPLE_RATE,
    })

    expect(report.metrics.onsetCount).toBeGreaterThanOrEqual(4)
    expect(report.metrics.rhythmRegularity).not.toBeNull()
    expect(report.metrics.rhythmRegularity as number).toBeLessThan(0.55)
    expect(report.verdicts.some((verdict) => verdict.kind === 'improvement' && verdict.title === '节奏忽快忽慢')).toBe(true)
  })

  it('detects long pauses and measures the longest continuous run', () => {
    const samples = concat(tone(220, 1), silence(1.5), tone(246.94, 1))
    const report = analyzePerformancePcm({ samples, sampleRate: SAMPLE_RATE })

    expect(report.metrics.pauseCount).toBe(1)
    expect(report.metrics.longestRunSeconds).toBeGreaterThan(0.7)
    expect(report.metrics.longestRunSeconds).toBeLessThan(1.4)
    expect(report.metrics.voicedRatio).toBeGreaterThan(0.45)
    expect(report.metrics.voicedRatio).toBeLessThan(0.75)
  })

  it('stays honest when the audio is silent', () => {
    const report = analyzePerformancePcm({ samples: silence(2), sampleRate: SAMPLE_RATE })

    expect(report.metrics.voicedRatio).toBe(0)
    expect(report.metrics.onsetCount).toBe(0)
    expect(report.metrics.medianCentsOff).toBeNull()
    expect(report.metrics.pitchStabilityCents).toBeNull()
    expect(report.metrics.rhythmRegularity).toBeNull()
    expect(report.metrics.longestRunSeconds).toBe(0)
    expect(report.metrics.pauseCount).toBe(0)
    expect(report.metrics.targetMatched).toBeNull()
    expect(report.metrics.targetTotal).toBeNull()
    expect(report.verdicts).toHaveLength(1)
    expect(report.verdicts[0].kind).toBe('improvement')
    expect(report.verdicts[0].title).toContain('没有听清')
    expect(report.summary).toContain('没有听到琴声')
  })

  it('stays honest when the input is too short to frame', () => {
    const report = analyzePerformancePcm({ samples: tone(220, 0.05), sampleRate: SAMPLE_RATE })

    expect(report.metrics.onsetCount).toBe(0)
    expect(report.metrics.medianCentsOff).toBeNull()
    expect(report.verdicts).toHaveLength(1)
    expect(report.verdicts[0].title).toContain('没有听清')
  })

  it('matches provided score targets against detected onsets', () => {
    const onsets = [0.3, 0.9, 1.5]
    const report = analyzePerformancePcm({
      samples: pluckSequence(onsets, [196, 220, 246.94], 0.5),
      sampleRate: SAMPLE_RATE,
      targets: [target('t1', 300, 196), target('t2', 900, 220), target('t3', 1500, 246.94)],
    })

    expect(report.metrics.targetTotal).toBe(3)
    expect(report.metrics.targetMatched).toBe(3)
    expect(report.verdicts.some((verdict) => verdict.kind === 'strength' && verdict.title === '谱面完成度很高')).toBe(true)
  })

  it('reports missed targets honestly when pitches do not match', () => {
    const onsets = [0.3, 0.9, 1.5]
    const report = analyzePerformancePcm({
      samples: pluckSequence(onsets, [196, 220, 246.94], 0.5),
      sampleRate: SAMPLE_RATE,
      targets: [target('t1', 300, 440), target('t2', 900, 466.16), target('t3', 1500, 493.88)],
    })

    expect(report.metrics.targetTotal).toBe(3)
    expect(report.metrics.targetMatched).toBe(0)
    expect(report.verdicts.some((verdict) => verdict.kind === 'improvement' && verdict.title === '对照谱面再核对一下')).toBe(true)
  })
})
