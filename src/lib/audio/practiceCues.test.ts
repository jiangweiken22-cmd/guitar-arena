import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { playPracticeCue, practiceCuesEnabled, setPracticeCuesEnabled } from './practiceCues'

describe('practice timer cues', () => {
  beforeEach(() => window.localStorage.clear())
  afterEach(() => {
    vi.useRealTimers()
  })

  it('schedules a short two-note start cue and closes its context', async () => {
    const stops: number[] = []
    const context = {
      state: 'running', currentTime: 10, destination: {},
      createOscillator: () => ({ type: 'sine', frequency: { setValueAtTime: vi.fn() }, connect: vi.fn(), start: vi.fn(), stop: (at: number) => stops.push(at) }),
      createGain: () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }),
      close: vi.fn(async () => undefined), resume: vi.fn(async () => undefined),
    } as unknown as AudioContext
    await playPracticeCue('start', { createContext: () => context })
    expect(stops).toHaveLength(2)
    expect(stops[1]).toBeGreaterThan(stops[0])
  })

  it('uses three ascending notes for the finish cue', async () => {
    const frequencies: number[] = []
    const context = {
      state: 'running', currentTime: 0, destination: {},
      createOscillator: () => ({ type: 'sine', frequency: { setValueAtTime: (value: number) => frequencies.push(value) }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() }),
      createGain: () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }),
      close: vi.fn(async () => undefined), resume: vi.fn(async () => undefined),
    } as unknown as AudioContext
    await playPracticeCue('finish', { createContext: () => context })
    expect(frequencies).toEqual([659.25, 783.99, 1046.5])
  })

  it('reuses one audio context for consecutive and concurrent cues', async () => {
    vi.useFakeTimers()
    const context = {
      state: 'running', currentTime: 0, destination: {},
      createOscillator: () => ({ type: 'sine', frequency: { setValueAtTime: vi.fn() }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() }),
      createGain: () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }),
      close: vi.fn(async () => undefined), resume: vi.fn(async () => undefined),
    } as unknown as AudioContext
    const createContext = vi.fn(() => context)

    await Promise.all([
      playPracticeCue('start', { createContext }),
      playPracticeCue('finish', { createContext }),
    ])
    await playPracticeCue('start', { createContext })

    expect(createContext).toHaveBeenCalledTimes(1)
  })

  it('creates a fresh audio context after the idle context closes', async () => {
    vi.useFakeTimers()
    const contexts = Array.from({ length: 2 }, () => ({
      state: 'running', currentTime: 0, destination: {},
      createOscillator: () => ({ type: 'sine', frequency: { setValueAtTime: vi.fn() }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() }),
      createGain: () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }),
      close: vi.fn(async () => undefined), resume: vi.fn(async () => undefined),
    } as unknown as AudioContext))
    let nextContext = 0
    const createContext = vi.fn(() => contexts[nextContext++]!)

    await playPracticeCue('start', { createContext })
    await vi.runAllTimersAsync()
    await playPracticeCue('finish', { createContext })

    expect(contexts[0].close).toHaveBeenCalledTimes(1)
    expect(createContext).toHaveBeenCalledTimes(2)
  })

  it('keeps mute per account and never creates audio while muted', async () => {
    window.localStorage.setItem('tingxian-active-account', 'alice')
    setPracticeCuesEnabled(false)
    expect(practiceCuesEnabled()).toBe(false)
    const createContext = vi.fn()
    await playPracticeCue('correct', { createContext })
    expect(createContext).not.toHaveBeenCalled()
    window.localStorage.setItem('tingxian-active-account', 'bob')
    expect(practiceCuesEnabled()).toBe(true)
    window.localStorage.setItem('tingxian-active-account', 'alice')
    expect(practiceCuesEnabled()).toBe(false)
  })

  it.each([
    ['click', [740]], ['correct', [659.25, 880]], ['wrong', [261.63, 220]],
  ] as const)('plays the %s pattern from the existing local cue context', async (cue, expected) => {
    vi.useFakeTimers()
    const frequencies: number[] = []
    const context = {
      state: 'suspended', currentTime: 0, destination: {},
      createOscillator: () => ({ type: 'sine', frequency: { setValueAtTime: (value: number) => frequencies.push(value) }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() }),
      createGain: () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }),
      close: vi.fn(async () => undefined), resume: vi.fn(async () => undefined),
    } as unknown as AudioContext
    await playPracticeCue(cue, { createContext: () => context })
    expect(context.resume).toHaveBeenCalledTimes(1)
    expect(frequencies).toEqual(expected)
    await vi.runAllTimersAsync()
  })

  it('includes the completion sound after the last answer without a second unlock', async () => {
    vi.useFakeTimers()
    const frequencies: number[] = []
    const context = {
      state: 'suspended', currentTime: 0, destination: {},
      createOscillator: () => ({ type: 'sine', frequency: { setValueAtTime: (value: number) => frequencies.push(value) }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() }),
      createGain: () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }),
      close: vi.fn(async () => undefined), resume: vi.fn(async () => undefined),
    } as unknown as AudioContext
    await playPracticeCue('correct', { complete: true, createContext: () => context })
    expect(frequencies).toEqual([659.25, 880, 659.25, 783.99, 1046.5])
    expect(context.resume).toHaveBeenCalledTimes(1)
    await vi.runAllTimersAsync()
  })

  it('cancels a pending browser unlock when the user mutes', async () => {
    let unlock!: () => void
    const context = {
      state: 'suspended', currentTime: 0, destination: {},
      createOscillator: vi.fn(), close: vi.fn(async () => undefined),
      resume: vi.fn(() => new Promise<void>((resolve) => { unlock = resolve })),
    } as unknown as AudioContext
    const pending = playPracticeCue('wrong', { createContext: () => context })
    setPracticeCuesEnabled(false)
    unlock()
    await pending
    expect(context.close).toHaveBeenCalledTimes(1)
    expect(context.createOscillator).not.toHaveBeenCalled()
  })

  it('stops its current sound immediately when muted', async () => {
    const context = {
      state: 'running', currentTime: 0, destination: {},
      createOscillator: () => ({ type: 'sine', frequency: { setValueAtTime: vi.fn() }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() }),
      createGain: () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }),
      close: vi.fn(async () => undefined), resume: vi.fn(),
    } as unknown as AudioContext
    await playPracticeCue('finish', { createContext: () => context })
    setPracticeCuesEnabled(false)
    expect(context.close).toHaveBeenCalledTimes(1)
  })

  it('does not let audio unavailability or rejected browser unlock block training', async () => {
    await expect(playPracticeCue('click', { createContext: () => { throw new Error('no-audio') } })).resolves.toBeUndefined()
    const context = { state: 'suspended', resume: vi.fn(async () => { throw new Error('gesture-required') }), close: vi.fn(async () => undefined) } as unknown as AudioContext
    await expect(playPracticeCue('correct', { createContext: () => context })).resolves.toBeUndefined()
    expect(context.close).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending cue on page hide and never starts audio in a hidden tab', async () => {
    let unlock!: () => void
    const context = {
      state: 'suspended', currentTime: 0, destination: {},
      createOscillator: vi.fn(), close: vi.fn(async () => undefined),
      resume: vi.fn(() => new Promise<void>((resolve) => { unlock = resolve })),
    } as unknown as AudioContext
    const createContext = vi.fn(() => context)
    const pending = playPracticeCue('correct', { createContext })
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    unlock()
    await pending
    await playPracticeCue('click', { createContext })
    expect(context.close).toHaveBeenCalledTimes(1)
    expect(context.createOscillator).not.toHaveBeenCalled()
    expect(createContext).toHaveBeenCalledTimes(1)
    hidden.mockRestore()
  })

  it('keeps the mute control usable when browser preference writes fail', () => {
    window.localStorage.setItem('tingxian-active-account', 'private-mode')
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage-disabled') })
    setPracticeCuesEnabled(false)
    expect(practiceCuesEnabled()).toBe(false)
    setPracticeCuesEnabled(true)
    expect(practiceCuesEnabled()).toBe(true)
    setItem.mockRestore()
    setPracticeCuesEnabled(true)
  })
})
