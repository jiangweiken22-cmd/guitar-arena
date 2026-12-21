import { describe, expect, it, vi } from 'vitest'

import { MetronomeController, type MetronomeVoicePack } from './metronome'

class FakeParam {
  events: Array<{ value: number; time: number }> = []
  setValueAtTime(value: number, time: number) { this.events.push({ value, time }); return this }
  exponentialRampToValueAtTime() { return this }
}

class FakeSource {
  buffer: AudioBuffer | null = null
  onended: (() => void) | null = null
  starts: number[] = []
  stops: number[] = []
  connect() { return this }
  start(time: number) { this.starts.push(time) }
  stop(time?: number) { this.stops.push(time ?? 0) }
}

class FakeOscillator extends FakeSource {
  frequency = new FakeParam()
}

class FakeGain {
  gain = new FakeParam()
  connect() { return this }
}

class FakeContext {
  currentTime = 10
  state: AudioContextState = 'running'
  destination = {}
  oscillators: FakeOscillator[] = []
  sources: FakeSource[] = []
  addEventListener() {}
  removeEventListener() {}
  resume = vi.fn(async () => undefined)
  close = vi.fn(async () => undefined)
  createOscillator() { const value = new FakeOscillator(); this.oscillators.push(value); return value }
  createBufferSource() { const value = new FakeSource(); this.sources.push(value); return value }
  createGain() { return new FakeGain() }
  decodeAudioData = vi.fn(async () => ({ duration: 0.18 }) as AudioBuffer)
}

const PACK: MetronomeVoicePack = {
  id: 'pangda-clear-v1',
  name: '胖哒清晰数拍',
  characterId: 'pangda',
  version: 1,
  samples: [
    { beat: 1, text: '一', url: '/media/voice-packs/pangda/one.mp3', durationMs: 180 },
    { beat: 2, text: '二', url: '/media/voice-packs/pangda/two.mp3', durationMs: 180 },
    { beat: 3, text: '三', url: '/media/voice-packs/pangda/three.mp3', durationMs: 180 },
    { beat: 4, text: '四', url: '/media/voice-packs/pangda/four.mp3', durationMs: 180 },
  ],
}

function harness(fetchAudio: typeof fetch) {
  const context = new FakeContext()
  const ticks: Array<() => void> = []
  const controller = new MetronomeController({
    createContext: () => context as unknown as AudioContext,
    setRepeating: (callback) => { ticks.push(callback); return ticks.length },
    clearRepeating: () => undefined,
    fetchAudio,
  })
  return { context, controller, ticks }
}

describe('MetronomeController voice packs', () => {
  it('does not create or fetch audio before the user starts the metronome', async () => {
    const fetchAudio = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 })) as typeof fetch
    const createContext = vi.fn(() => new FakeContext())
    const controller = new MetronomeController({ createContext, fetchAudio })
    controller.setVoicePack(PACK)

    await Promise.resolve()
    expect(createContext).not.toHaveBeenCalled()
    expect(fetchAudio).not.toHaveBeenCalled()
  })

  it('loads a newly selected pack while an already running metronome continues safely', async () => {
    const fetchAudio = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 })) as typeof fetch
    const { context, controller } = harness(fetchAudio)
    await controller.start()
    controller.setVoicePack(PACK)
    await vi.waitFor(() => expect(fetchAudio).toHaveBeenCalledTimes(4))
    expect(controller.getState().playing).toBe(true)
  })

  it('starts with the standard click while the selected published pack loads, then uses one decoded sample per beat', async () => {
    const fetchAudio = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as typeof fetch
    const { context, controller, ticks } = harness(fetchAudio)
    controller.setVoicePack(PACK)

    await controller.start()
    expect(context.oscillators).toHaveLength(1)
    await vi.waitFor(() => expect(fetchAudio).toHaveBeenCalledTimes(4))
    await vi.waitFor(() => expect(controller.getState().voiceStatus).toBe('ready'))

    context.currentTime = 10.51
    ticks[0]()
    expect(context.sources).toHaveLength(1)
    expect(context.sources[0].starts[0]).toBeCloseTo(10.6, 6)
  })

  it('falls back to standard clicks with an explanation when a syllable is longer than the beat interval', async () => {
    const fetchAudio = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 })) as typeof fetch
    const { context, controller, ticks } = harness(fetchAudio)
    context.decodeAudioData = vi.fn(async () => ({ duration: 0.5 }) as AudioBuffer)
    controller.update({ bpm: 200 })
    controller.setVoicePack({ ...PACK, samples: PACK.samples.map((sample) => ({ ...sample, durationMs: 500 })) as MetronomeVoicePack['samples'] })

    await controller.start()
    await vi.waitFor(() => expect(controller.getState().voiceStatus).toBe('ready'))
    context.currentTime = 10.21
    ticks[0]()

    expect(context.sources).toHaveLength(0)
    expect(context.oscillators.length).toBeGreaterThan(1)
    expect(controller.getState().voiceMessage).toMatch(/过长|标准点音/)
  })

  it('restores a loaded voice pack after the user lowers the tempo enough', async () => {
    const fetchAudio = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 })) as typeof fetch
    const { context, controller, ticks } = harness(fetchAudio)
    context.decodeAudioData = vi.fn(async () => ({ duration: 0.5 }) as AudioBuffer)
    controller.update({ bpm: 200 })
    controller.setVoicePack(PACK)

    await controller.start()
    await vi.waitFor(() => expect(controller.getState().voiceStatus).toBe('ready'))
    context.currentTime = 10.21
    ticks[0]()
    expect(controller.getState().voiceStatus).toBe('fallback')

    controller.update({ bpm: 100 })
    expect(controller.getState().voiceStatus).toBe('ready')
    context.currentTime = 10.81
    ticks[0]()
    expect(context.sources[0].starts[0]).toBeCloseTo(10.9, 6)
  })

  it('keeps the standard metronome usable when downloading the optional pack fails', async () => {
    const fetchAudio = vi.fn(async () => { throw new TypeError('offline') }) as typeof fetch
    const { context, controller, ticks } = harness(fetchAudio)
    controller.setVoicePack(PACK)

    await controller.start()
    await vi.waitFor(() => expect(controller.getState().voiceStatus).toBe('fallback'))
    context.currentTime = 10.51
    ticks[0]()

    expect(context.oscillators.length).toBeGreaterThan(1)
    expect(controller.getState().playing).toBe(true)
    expect(controller.getState().voiceMessage).toMatch(/暂时不可用|标准点音/)
  })

  it('ignores a voice-pack load that finishes after destroy', async () => {
    let resolveFetch: ((response: Response) => void) | undefined
    const fetchAudio = vi.fn(() => new Promise<Response>((resolve) => { resolveFetch = resolve })) as typeof fetch
    const { controller } = harness(fetchAudio)
    controller.setVoicePack(PACK)
    await controller.destroy()
    resolveFetch?.(new Response(new Uint8Array([1]), { status: 200 }))
    await Promise.resolve()
    expect(controller.getState().voiceStatus).toBe('loading')
  })
})
