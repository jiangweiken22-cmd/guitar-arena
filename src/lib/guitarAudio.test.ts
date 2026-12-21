import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BEGINNER_CHORDS,
  GUITAR_STRINGS,
  fretFrequency,
  playGuitarChord,
  playGuitarNote,
  synthesizeGuitarPluckSamples,
  unlockGuitarAudio,
} from './guitarAudio'

function installMockAudioContext(options: { initialState?: AudioContextState; advanceTimeOnResume?: number } = {}) {
  const started: number[] = []
  const stopped: number[] = []
  const resumeSpy = vi.fn()

  class FakeAudioContext {
    state: AudioContextState = options.initialState ?? 'running'
    sampleRate = 44100
    currentTime = 1.0
    destination = {}

    resume = vi.fn(async () => {
      resumeSpy()
      if (options.advanceTimeOnResume) this.currentTime += options.advanceTimeOnResume
      this.state = 'running'
    })

    close = vi.fn(async () => {
      this.state = 'closed'
    })

    createBuffer(_channels: number, length: number) {
      const data = new Float32Array(length)
      return {
        getChannelData: () => data,
      }
    }

    createBufferSource() {
      return {
        buffer: null as unknown,
        connect: vi.fn(),
        start: (when = 0) => { started.push(when) },
        stop: (when = 0) => { stopped.push(when) },
      }
    }

    createBiquadFilter() {
      return {
        type: 'lowpass',
        frequency: { value: 0 },
        Q: { value: 0 },
        gain: { value: 0 },
        connect: vi.fn(),
      }
    }

    createGain() {
      return {
        gain: {
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
      }
    }
  }

  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    writable: true,
    value: FakeAudioContext,
  })

  return { started, stopped, resumeSpy }
}

describe('guitarAudio', () => {
  afterEach(() => {
    vi.useRealTimers()
    Reflect.deleteProperty(window, 'AudioContext')
  })

  it('exports standard strings from 6 to 1', () => {
    expect(GUITAR_STRINGS.map((string) => string.stringNumber)).toEqual([6, 5, 4, 3, 2, 1])
    expect(GUITAR_STRINGS.map((string) => string.freq)).toEqual([82.41, 110, 146.83, 196, 246.94, 329.63])
  })

  it('exports beginner chord shapes', () => {
    expect(BEGINNER_CHORDS.map((chord) => chord.id)).toEqual(['Em', 'Am', 'C', 'G', 'D', 'Dm'])
    expect(BEGINNER_CHORDS.find((chord) => chord.id === 'C')?.frets).toEqual([null, 3, 2, 0, 1, 0])
  })

  it('calculates equal-tempered fret frequencies and guards invalid inputs', () => {
    expect(fretFrequency(1, 0)).toBeCloseTo(329.63, 2)
    expect(fretFrequency(6, 12)).toBeCloseTo(164.82, 2)
    expect(fretFrequency(6, -3)).toBeCloseTo(82.41, 2)
    expect(fretFrequency(0, 0)).toBe(0)
    expect(fretFrequency(7, 2)).toBe(0)
  })

  it('does not throw or claim playback in jsdom without AudioContext', () => {
    expect(playGuitarNote(1)).toBe(false)
    expect(playGuitarChord([0, 2, 2, 0, 0, 0])).toBe(false)
    expect(unlockGuitarAudio()).toBe(false)
  })

  it('synthesizes loud, warm plucked waveforms across all 6 strings (50ms..300ms peak > 0.45, rms > 0.14)', () => {
    const sampleRate = 44100
    const startIdx = Math.floor(0.05 * sampleRate)
    const endIdx = Math.floor(0.3 * sampleRate)

    for (const guitarString of GUITAR_STRINGS) {
      const samples = synthesizeGuitarPluckSamples(guitarString.freq, sampleRate, 1.4)
      let peak = 0
      let sumSquares = 0
      for (let index = startIdx; index < endIdx; index += 1) {
        const value = samples[index]
        const abs = Math.abs(value)
        if (abs > peak) peak = abs
        sumSquares += value * value
      }
      const rms = Math.sqrt(sumSquares / (endIdx - startIdx))
      expect(peak, `${guitarString.note} peak`).toBeGreaterThan(0.45)
      expect(rms, `${guitarString.note} rms`).toBeGreaterThan(0.14)
    }
  })

  it('schedules plucked notes and hardware-clocked chords cleanly when AudioContext exists', () => {
    const { started } = installMockAudioContext({ initialState: 'running' })

    expect(unlockGuitarAudio()).toBe(true)
    expect(playGuitarNote(6, 0)).toBe(true)
    expect(started).toHaveLength(1)

    // D chord has 4 sounding strings ([null, null, 0, 2, 3, 2]) scheduled directly on the WebAudio hardware clock
    expect(playGuitarChord([null, null, 0, 2, 3, 2], 'strum')).toBe(true)
    expect(started).toHaveLength(5)
    expect(started[2]).toBeGreaterThan(started[1])
    expect(started[4]).toBeGreaterThan(started[3])

    // Up-strum / arpeggio schedule all sounding strings; all-muted returns false
    expect(playGuitarChord([null, null, 0, 2, 3, 2], 'arpeggio', 'up')).toBe(true)
    expect(started).toHaveLength(9)
    expect(started[8] - started[5]).toBeCloseTo(0.375, 2)
    expect(playGuitarChord([null, null, null, null, null, null])).toBe(false)
  })

  it('waits for suspended AudioContext.resume() before scheduling at post-resume currentTime', async () => {
    const { started, resumeSpy } = installMockAudioContext({ initialState: 'suspended', advanceTimeOnResume: 2.5 })

    expect(playGuitarNote(1, 0)).toBe(true)
    // Wait for async resume promise microtasks
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(resumeSpy).toHaveBeenCalled()
    expect(started.length).toBeGreaterThanOrEqual(1)
    expect(started[0]).toBeGreaterThanOrEqual(3.5)
  })
})
