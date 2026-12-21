import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { objectiveAudioReport } from '../../views/VideoReview'
import { MetronomeController } from '../../lib/audio/metronome'
import { ScoreViewer } from './ScoreViewer'

afterEach(cleanup)

describe('practice evidence boundaries', () => {
  const metrics = { durationSeconds: 12, onsetCount: 4, voicedRatio: 0.5, medianCentsOff: 0, pitchStabilityCents: 0, rhythmRegularity: 1, longestRunSeconds: 10, pauseCount: 0, targetMatched: null, targetTotal: null }
  it.each([{ durationSeconds: 0.2 }, { onsetCount: 1 }, { voicedRatio: 0 }])('does not praise insufficient audio %j', (change) => {
    const result = objectiveAudioReport({ metrics: { ...metrics, ...change }, summary: '弹得真好', verdicts: [{ kind: 'strength', title: '好', detail: '好' }] })
    expect(result.assessmentAvailable).toBe(false)
    expect(result.verdicts.every((item) => item.kind === 'improvement')).toBe(true)
    expect(result.summary).not.toContain('好')
  })
  it('labels acoustic measures without interpreting nearest note or equal intervals as skill', () => {
    const result = objectiveAudioReport({ metrics, summary: '弹得真好', verdicts: [] })
    expect(result.assessmentAvailable).toBe(true)
    expect(result.verdicts.some((item) => item.detail.includes('不等于目标音准确度'))).toBe(true)
    expect(result.verdicts.some((item) => item.detail.includes('结合曲谱判断'))).toBe(true)
  })
  it('keeps focus mode reversible without removing practice tools', () => {
    render(<ScoreViewer title="练习" kind="image" src="blob:score" initiallyFocused onClose={() => undefined} />)
    expect(screen.getByRole('dialog')).toHaveClass('is-focus-mode')
    fireEvent.click(screen.getByRole('button', { name: '退出专注' }))
    expect(screen.getByRole('dialog')).not.toHaveClass('is-focus-mode')
    expect(screen.getByRole('region', { name: '曲谱练习工具' })).toBeInTheDocument()
  })
  it('schedules a speed-up immediately when the new next beat would otherwise be overdue', async () => {
    const starts: number[] = []
    const parameter = { setValueAtTime() {}, exponentialRampToValueAtTime() {} }
    const context = { currentTime: 10, state: 'running', destination: {}, addEventListener() {},
      createOscillator: () => ({ frequency: parameter, connect() {}, start(time: number) { starts.push(time) }, stop() {} }),
      createGain: () => ({ gain: parameter, connect() {} }),
    }
    const controller = new MetronomeController({ createContext: () => context as unknown as AudioContext, setRepeating: () => 1, clearRepeating() {}, setDelayed: () => 1, clearDelayed() {} })
    await controller.start()
    context.currentTime = 10.5
    controller.update({ bpm: 200 })
    expect(starts).toHaveLength(2)
    expect(starts[1]).toBeCloseTo(10.505)
    controller.stop()
  })
})
