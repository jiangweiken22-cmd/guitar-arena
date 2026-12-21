import { describe, expect, it, vi } from 'vitest'

import { MetronomeController } from './metronome'

class FakeAudioParam {
  events: Array<{ kind: 'set' | 'ramp'; value: number; time: number }> = []

  setValueAtTime(value: number, time: number) {
    this.events.push({ kind: 'set', value, time })
    return this
  }

  exponentialRampToValueAtTime(value: number, time: number) {
    this.events.push({ kind: 'ramp', value, time })
    return this
  }
}

class FakeOscillator {
  frequency = new FakeAudioParam()
  onended: (() => void) | null = null
  starts: number[] = []
  stops: number[] = []

  connect() { return this }
  start(time: number) { this.starts.push(time) }
  stop(time?: number) { this.stops.push(time ?? 0) }
}

class FakeGain {
  gain = new FakeAudioParam()
  connect() { return this }
}

class FakeAudioContext {
  currentTime = 10
  state: AudioContextState = 'suspended'
  destination = {}
  oscillators: FakeOscillator[] = []
  gains: FakeGain[] = []
  private stateListeners = new Set<() => void>()
  resume = vi.fn(async () => { this.state = 'running' })
  close = vi.fn(async () => { this.state = 'closed' })

  addEventListener(name: string, listener: () => void) {
    if (name === 'statechange') this.stateListeners.add(listener)
  }

  removeEventListener(name: string, listener: () => void) {
    if (name === 'statechange') this.stateListeners.delete(listener)
  }

  setState(next: AudioContextState) {
    this.state = next
    for (const listener of this.stateListeners) listener()
  }

  createOscillator() {
    const node = new FakeOscillator()
    this.oscillators.push(node)
    return node
  }

  createGain() {
    const node = new FakeGain()
    this.gains.push(node)
    return node
  }
}

function harness() {
  const context = new FakeAudioContext()
  const repeatingCallbacks: Array<() => void> = []
  const delayedCallbacks: Array<{ callback: () => void; milliseconds: number }> = []
  const intervalDurations: number[] = []
  const clearedIntervals: number[] = []
  const listeners = new Map<string, () => void>()
  const documentLike = {
    hidden: false,
    addEventListener: (name: string, callback: () => void) => listeners.set(name, callback),
    removeEventListener: (name: string) => listeners.delete(name),
  }
  const createContext = vi.fn(() => context as unknown as AudioContext)
  const controller = new MetronomeController({
    createContext,
    setRepeating: (callback, milliseconds) => {
      repeatingCallbacks.push(callback)
      intervalDurations.push(milliseconds)
      return repeatingCallbacks.length
    },
    clearRepeating: (id) => { clearedIntervals.push(id) },
    setDelayed: (callback, milliseconds) => {
      delayedCallbacks.push({ callback, milliseconds })
      return delayedCallbacks.length
    },
    clearDelayed: () => undefined,
    document: documentLike,
  })
  return { context, controller, createContext, repeatingCallbacks, delayedCallbacks, intervalDurations, clearedIntervals, listeners, documentLike }
}

describe('MetronomeController', () => {
  it('creates and resumes audio only after the user starts it, then schedules with a 25 ms lookahead timer', async () => {
    const { context, controller, createContext, intervalDurations } = harness()

    expect(createContext).not.toHaveBeenCalled()
    await controller.start()

    expect(createContext).toHaveBeenCalledTimes(1)
    expect(context.resume).toHaveBeenCalledTimes(1)
    expect(intervalDurations).toEqual([25])
    expect(context.oscillators).toHaveLength(1)
    expect(context.oscillators[0].starts[0]).toBeCloseTo(10, 6)
    expect(context.oscillators[0].frequency.events[0].value).toBe(1200)
  })

  it('does not skip the first beat when the audio clock advances between start and scheduling', async () => {
    const { context, controller } = harness()
    let currentTime = 10
    Object.defineProperty(context, 'currentTime', {
      configurable: true,
      get: () => {
        const value = currentTime
        currentTime += 0.001
        return value
      },
    })

    await controller.start()

    expect(context.oscillators).toHaveLength(1)
    expect(context.oscillators[0].starts[0]).toBeCloseTo(10, 6)
    expect(context.oscillators[0].frequency.events[0].value).toBe(1200)
  })

  it('uses the audio clock, applies volume, and accents the first beat of each bar', async () => {
    const { context, controller, repeatingCallbacks } = harness()
    controller.update({ bpm: 200, beatsPerBar: 2, volume: 0.5 })
    await controller.start()

    context.currentTime = 10.21
    repeatingCallbacks[0]()
    context.currentTime = 10.51
    repeatingCallbacks[0]()

    expect(context.oscillators.map((node) => node.starts[0])).toEqual([10, 10.3, 10.6])
    expect(context.oscillators.map((node) => node.frequency.events[0].value)).toEqual([1200, 880, 1200])
    expect(context.gains.map((node) => node.gain.events[0].value)).toEqual([0.5, 0.4, 0.5])
  })

  it('applies a tempo change to the first beat that has not been scheduled yet', async () => {
    const { context, controller, repeatingCallbacks } = harness()
    controller.update({ bpm: 100 })
    await controller.start()

    context.currentTime = 10.1
    controller.update({ bpm: 200 })
    context.currentTime = 10.21
    repeatingCallbacks[0]()

    expect(context.oscillators.map((node) => node.starts[0])).toEqual([10, 10.3])
  })

  it('emits cancellable visual beat ticks without changing audio-clock scheduling', async () => {
    const { context, controller, repeatingCallbacks, delayedCallbacks } = harness()
    controller.update({ bpm: 200, beatsPerBar: 4 })

    await controller.start()

    expect(controller.getState().beat).toBe(1)
    expect(delayedCallbacks).toHaveLength(0)
    context.currentTime = 10.21
    repeatingCallbacks[0]()
    expect(delayedCallbacks[0].milliseconds).toBeCloseTo(90, 6)
    context.currentTime = 10.3
    delayedCallbacks[0].callback()
    expect(controller.getState().beat).toBe(2)

    controller.stop()
    expect(controller.getState().beat).toBe(0)
    expect(context.oscillators.map((node) => node.starts[0])).toEqual([10, 10.3])
  })

  it('reanchors each visual tick to scheduled audio after a late UI callback', async () => {
    const { context, controller, repeatingCallbacks, delayedCallbacks } = harness()
    await controller.start()
    context.currentTime = 10.51
    repeatingCallbacks[0]()
    context.currentTime = 10.8
    delayedCallbacks[0].callback()
    expect(controller.getState().beat).toBe(2)

    context.currentTime = 11.11
    repeatingCallbacks[0]()
    expect(delayedCallbacks.at(-1)!.milliseconds).toBeCloseTo(90, 6)
    context.currentTime = 11.2
    delayedCallbacks.at(-1)!.callback()
    expect(controller.getState().beat).toBe(3)
  })

  it('does not let a stale visual tick overwrite a newer scheduled beat', async () => {
    const { context, controller, repeatingCallbacks, delayedCallbacks } = harness()
    await controller.start()
    context.currentTime = 10.51
    repeatingCallbacks[0]()
    const stale = delayedCallbacks[0].callback
    context.currentTime = 11.11
    repeatingCallbacks[0]()
    context.currentTime = 11.2
    delayedCallbacks.at(-1)!.callback()
    stale()
    expect(controller.getState().beat).toBe(3)
  })

  it('drops overdue visual ticks without replaying missed sound or light beats', async () => {
    const { context, controller, repeatingCallbacks, delayedCallbacks } = harness()
    await controller.start()
    context.currentTime = 10.51
    repeatingCallbacks[0]()
    context.currentTime = 11.31
    delayedCallbacks[0].callback()
    expect(controller.getState().beat).toBe(1)
    repeatingCallbacks[0]()
    expect(context.oscillators.map((node) => node.starts[0])).toEqual([10, 10.6])
    context.currentTime = 11.71
    repeatingCallbacks[0]()
    context.currentTime = 11.8
    delayedCallbacks.at(-1)!.callback()
    expect(controller.getState().beat).toBe(4)
    expect(context.oscillators.at(-1)!.starts[0]).toBeCloseTo(11.8, 6)
  })

  it.each([40, 60, 100, 160, 200])('keeps the requested %i BPM interval on the audio clock', async (bpm) => {
    const { context, controller, repeatingCallbacks } = harness()
    const interval = 60 / bpm
    controller.update({ bpm })
    await controller.start()

    context.currentTime = 10 + interval - 0.05
    repeatingCallbacks[0]()

    const starts = context.oscillators.map((node) => node.starts[0])
    expect(starts).toHaveLength(2)
    expect(starts[1] - starts[0]).toBeCloseTo(interval, 9)
  })

  it.each([2, 3, 4] as const)('accents only the first beat in %i/4', async (beatsPerBar) => {
    const { context, controller, repeatingCallbacks } = harness()
    controller.update({ bpm: 200, beatsPerBar })
    await controller.start()

    for (let beat = 1; beat <= beatsPerBar; beat += 1) {
      context.currentTime = 10 + beat * 0.3 - 0.05
      repeatingCallbacks[0]()
    }

    const frequencies = context.oscillators.map((node) => node.frequency.events[0].value)
    expect(frequencies).toEqual([1200, ...Array.from({ length: beatsPerBar - 1 }, () => 880), 1200])
  })

  it('has no cumulative audio-clock drift across ten minutes at 100 BPM', async () => {
    const { context, controller, repeatingCallbacks } = harness()
    const bpm = 100
    const interval = 60 / bpm
    const beatCount = Math.floor(600 / interval)
    controller.update({ bpm, beatsPerBar: 4 })
    await controller.start()

    for (let beat = 1; beat < beatCount; beat += 1) {
      context.currentTime = 10 + beat * interval - 0.05
      repeatingCallbacks[0]()
    }

    const starts = context.oscillators.map((node) => node.starts[0])
    expect(starts).toHaveLength(beatCount)
    expect(starts.at(-1)).toBeCloseTo(10 + (beatCount - 1) * interval, 9)
    expect(Math.max(...starts.map((time, index) => Math.abs(time - (10 + index * interval))))).toBeLessThanOrEqual(1e-9)
  })

  it('clamps tempo and volume and does not create duplicate playback loops', async () => {
    const { controller, createContext, intervalDurations } = harness()
    controller.update({ bpm: 999, volume: -1 })

    await controller.start()
    await controller.start()

    expect(controller.getState()).toMatchObject({ bpm: 200, volume: 0, playing: true })
    expect(createContext).toHaveBeenCalledTimes(1)
    expect(intervalDurations).toEqual([25])
  })

  it('keeps the last valid tempo and volume when a number input is temporarily empty', () => {
    const { controller } = harness()

    controller.update({ bpm: Number.NaN, volume: Number.NaN })

    expect(controller.getState()).toMatchObject({ bpm: 100, volume: 0.7 })
  })

  it('coalesces rapid start taps while mobile audio is still resuming', async () => {
    const { context, controller, intervalDurations } = harness()
    let releaseResume = () => undefined
    context.resume = vi.fn(() => new Promise<void>((resolve) => {
      releaseResume = () => { context.state = 'running'; resolve() }
    }))

    const first = controller.start()
    const second = controller.start()
    expect(context.resume).toHaveBeenCalledTimes(1)

    releaseResume()
    await Promise.all([first, second])
    expect(intervalDurations).toEqual([25])
  })

  it('does not start playback after stop is pressed while audio is still resuming', async () => {
    const { context, controller, intervalDurations, repeatingCallbacks } = harness()
    let releaseResume = () => undefined
    context.resume = vi.fn(() => new Promise<void>((resolve) => {
      releaseResume = () => { context.state = 'running'; resolve() }
    }))

    const pending = controller.start()
    controller.stop()
    releaseResume()
    await pending

    expect(controller.getState().playing).toBe(false)
    expect(intervalDurations).toEqual([])
    expect(repeatingCallbacks).toHaveLength(0)
    expect(context.oscillators).toHaveLength(0)
  })

  it('reports an unavailable audio context when resume resolves but the context stays suspended', async () => {
    const { context, controller, intervalDurations } = harness()
    context.resume = vi.fn(async () => undefined)

    await expect(controller.start()).rejects.toThrow('音频设备')

    expect(controller.getState().playing).toBe(false)
    expect(intervalDurations).toHaveLength(0)
  })

  it('cleans up the page visibility listener when starting audio fails', async () => {
    const { context, controller, listeners } = harness()
    context.resume = vi.fn(async () => { throw new Error('permission denied') })

    await expect(controller.start()).rejects.toThrow('permission denied')

    expect(listeners.size).toBe(0)
  })

  it('does not play a pending test click after stop is pressed', async () => {
    const { context, controller } = harness()
    let releaseResume = () => undefined
    context.resume = vi.fn(() => new Promise<void>((resolve) => {
      releaseResume = () => { context.state = 'running'; resolve() }
    }))

    const pending = controller.testSound()
    controller.stop()
    releaseResume()
    await pending

    expect(context.oscillators).toHaveLength(0)
  })

  it('cancels a pending test sound when the page hides during audio unlock', async () => {
    const { context, controller, documentLike, listeners } = harness()
    let releaseResume = () => undefined
    context.resume = vi.fn(() => new Promise<void>((resolve) => {
      releaseResume = () => { context.state = 'running'; resolve() }
    }))
    const pending = controller.testSound()
    documentLike.hidden = true
    listeners.get('visibilitychange')?.()
    releaseResume()
    await pending
    expect(context.oscillators).toHaveLength(0)
    expect(listeners.size).toBe(0)
  })

  it('stops a test sound on hide and removes its listener when it ends', async () => {
    const { context, controller, documentLike, listeners } = harness()
    await controller.testSound()
    expect(listeners.has('visibilitychange')).toBe(true)
    context.oscillators[0].onended?.()
    expect(listeners.size).toBe(0)
    await controller.testSound()
    documentLike.hidden = true
    listeners.get('visibilitychange')?.()
    expect(context.oscillators[1].stops).toHaveLength(2)
  })

  it('keeps mute at exact zero without scheduling an invalid exponential ramp', async () => {
    const { context, controller } = harness()
    controller.update({ volume: 0 })

    await controller.start()

    expect(context.gains[0].gain.events).toEqual([{ kind: 'set', value: 0, time: 10 }])
  })

  it('stops scheduled sound and playback when the page becomes hidden', async () => {
    const { context, controller, clearedIntervals, listeners, documentLike } = harness()
    await controller.start()

    documentLike.hidden = true
    listeners.get('visibilitychange')?.()

    expect(controller.getState().playing).toBe(false)
    expect(controller.getState().resumeRequired).toBe(true)
    expect(clearedIntervals).toEqual([1])
    expect(context.oscillators[0].stops.length).toBeGreaterThan(1)
    expect(listeners.has('visibilitychange')).toBe(false)
  })

  it('stops playback when the audio context is suspended by a system interruption', async () => {
    const { context, controller, clearedIntervals } = harness()
    await controller.start()

    context.setState('suspended')

    expect(controller.getState().playing).toBe(false)
    expect(controller.getState().resumeRequired).toBe(true)
    expect(clearedIntervals).toEqual([1])
  })

  it('keeps a manual stop distinct from a system interruption', async () => {
    const { controller } = harness()
    await controller.start()

    controller.stop()

    expect(controller.getState()).toMatchObject({ playing: false, resumeRequired: false })
  })

  it('starts again only after an explicit click following an interruption', async () => {
    const { context, controller, intervalDurations } = harness()
    await controller.start()
    context.setState('suspended')

    context.state = 'running'
    await controller.start()

    expect(controller.getState()).toMatchObject({ playing: true, resumeRequired: false })
    expect(intervalDurations).toEqual([25, 25])
  })

  it('applies a meter change at the next bar without cutting the current bar short', async () => {
    const { context, controller, repeatingCallbacks } = harness()
    controller.update({ bpm: 200, beatsPerBar: 4 })
    await controller.start()

    controller.update({ beatsPerBar: 3 })
    for (const time of [10.21, 10.51, 10.81, 11.11, 11.41, 11.71, 12.01]) {
      context.currentTime = time
      repeatingCallbacks[0]()
    }

    expect(context.oscillators.map((node) => node.frequency.events[0].value)).toEqual([
      1200, 880, 880, 880,
      1200, 880, 880,
      1200,
    ])
  })

  it('removes the audio state listener when destroyed', async () => {
    const { context, controller } = harness()
    await controller.start()
    await controller.destroy()
    context.setState('suspended')

    expect(controller.getState().playing).toBe(false)
  })

  it('does not attach page listeners until playback is started by the user', async () => {
    const { controller, listeners } = harness()

    expect(listeners.size).toBe(0)
    await controller.start()

    expect(listeners.has('visibilitychange')).toBe(true)
  })

  it('plays one accent for sound testing without starting the repeating metronome', async () => {
    const { context, controller, intervalDurations } = harness()

    await controller.testSound()

    expect(context.oscillators).toHaveLength(1)
    expect(context.oscillators[0].frequency.events[0].value).toBe(1200)
    expect(intervalDurations).toEqual([])
    expect(controller.getState().playing).toBe(false)
  })

  it('stops playback and closes the audio context when leaving the practice page', async () => {
    const { context, controller, clearedIntervals } = harness()
    await controller.start()

    await controller.destroy()

    expect(controller.getState().playing).toBe(false)
    expect(clearedIntervals).toEqual([1])
    expect(context.close).toHaveBeenCalledTimes(1)
  })
})
