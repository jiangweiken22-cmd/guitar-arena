import { unlockPlaybackAudioSession } from './audioSessionUnlock'

export type MetronomeConfig = {
  bpm: number
  beatsPerBar: 2 | 3 | 4
  volume: number
}

export type MetronomeVoiceSample = { beat: 1 | 2 | 3 | 4; text: string; url: string; durationMs: number }
export type MetronomeVoicePack = {
  id: string
  name: string
  characterId: string
  version: number
  samples: [MetronomeVoiceSample, MetronomeVoiceSample, MetronomeVoiceSample, MetronomeVoiceSample]
}

export type MetronomeState = MetronomeConfig & {
  playing: boolean
  beat: number
  /** 页面/系统中断后要求用户再次点击；可选以兼容旧的查看器入参。 */
  resumeRequired?: boolean
  voicePackId?: string | null
  voiceStatus?: 'standard' | 'loading' | 'ready' | 'fallback'
  voiceMessage?: string
}

type BeatsPerBar = MetronomeConfig['beatsPerBar']

type DocumentLike = {
  hidden: boolean
  addEventListener(name: 'visibilitychange', callback: () => void): void
  removeEventListener(name: 'visibilitychange', callback: () => void): void
}

type MetronomeDependencies = {
  createContext?: () => AudioContext
  setRepeating?: (callback: () => void, milliseconds: number) => number
  clearRepeating?: (id: number) => void
  /** UI-only beat indicator timer; never schedules audio. */
  setDelayed?: (callback: () => void, milliseconds: number) => number
  clearDelayed?: (id: number) => void
  document?: DocumentLike
  fetchAudio?: typeof fetch
}

const LOOKAHEAD_MS = 25
const SCHEDULE_AHEAD_SECONDS = 0.1
const CLICK_SECONDS = 0.05

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

function browserAudioContext(): AudioContext {
  const AudioContextCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioContextCtor) throw new Error('当前浏览器不支持节拍器声音。')
  return new AudioContextCtor()
}

/** Native Web Audio clock scheduler. It never asks for microphone access. */
export class MetronomeController {
  private context: AudioContext | null = null
  private starting: Promise<void> | null = null
  private pendingTests = 0
  private timer: number | null = null
  private visualTimer: number | null = null
  private nextBeatAt = 0
  private nextBeat = 0
  private visualBeat = 0
  private visualToken = 0
  private activeBeatsPerBar: BeatsPerBar = 4
  private pendingBeatsPerBar: BeatsPerBar | null = null
  private startToken = 0
  private activeNodes = new Set<OscillatorNode>()
  private listeners = new Set<(state: MetronomeState) => void>()
  private config: MetronomeConfig = { bpm: 100, beatsPerBar: 4, volume: 0.7 }
  private playing = false
  private resumeRequired = false
  private readonly createContext: () => AudioContext
  private readonly setRepeating: (callback: () => void, milliseconds: number) => number
  private readonly clearRepeating: (id: number) => void
  private readonly setDelayed: (callback: () => void, milliseconds: number) => number
  private readonly clearDelayed: (id: number) => void
  private readonly documentLike?: DocumentLike
  private readonly fetchAudio: typeof fetch
  private voicePack: MetronomeVoicePack | null = null
  private voiceBuffers: Array<AudioBuffer | null> = [null, null, null, null]
  private voiceStatus: MetronomeState['voiceStatus'] = 'standard'
  private voiceMessage = ''
  private voiceLoadToken = 0
  private voiceLoadStarted = false
  private visibilityAttached = false
  private contextStateContext: AudioContext | null = null
  private readonly contextStateHandler = () => {
    const state = this.contextStateContext?.state
    if ((state === 'suspended' || state === 'closed' || (state as string) === 'interrupted') && (this.playing || this.starting || this.pendingTests > 0 || this.activeNodes.size > 0)) {
      this.stopPlayback(Boolean(this.playing || this.starting))
    }
  }
  private readonly visibilityHandler = () => {
    if (this.documentLike?.hidden) this.stopPlayback(Boolean(this.playing || this.starting))
  }

  constructor(dependencies: MetronomeDependencies = {}) {
    this.createContext = dependencies.createContext ?? browserAudioContext
    this.setRepeating = dependencies.setRepeating ?? ((callback, milliseconds) => window.setInterval(callback, milliseconds))
    this.clearRepeating = dependencies.clearRepeating ?? ((id) => window.clearInterval(id))
    this.setDelayed = dependencies.setDelayed ?? ((callback, milliseconds) => window.setTimeout(callback, milliseconds))
    this.clearDelayed = dependencies.clearDelayed ?? ((id) => window.clearTimeout(id))
    this.documentLike = dependencies.document ?? (typeof document === 'undefined' ? undefined : document)
    this.fetchAudio = dependencies.fetchAudio ?? fetch
  }

  getState(): MetronomeState {
    return {
      ...this.config, playing: this.playing, beat: this.visualBeat, resumeRequired: this.resumeRequired,
      voicePackId: this.voicePack?.id ?? null, voiceStatus: this.voiceStatus,
      ...(this.voiceMessage ? { voiceMessage: this.voiceMessage } : {}),
    }
  }

  subscribe(listener: (state: MetronomeState) => void): () => void {
    this.listeners.add(listener)
    listener(this.getState())
    return () => this.listeners.delete(listener)
  }

  /** 只接受服务端已发布音色包；加载失败继续使用标准点拍。 */
  setVoicePack(pack: MetronomeVoicePack | null): void {
    this.voiceLoadToken += 1
    this.voicePack = pack
    this.voiceBuffers = [null, null, null, null]
    this.voiceMessage = ''
    this.voiceStatus = pack ? 'loading' : 'standard'
    this.voiceLoadStarted = false
    this.emit()
    if (pack && this.context?.state === 'running') this.maybeLoadVoicePack()
  }

  update(next: Partial<MetronomeConfig>): void {
    const previousBpm = this.config.bpm
    const bpm = Number.isFinite(next.bpm) ? clamp(Math.round(next.bpm as number), 40, 200) : this.config.bpm
    const volume = Number.isFinite(next.volume) ? clamp(next.volume as number, 0, 1) : this.config.volume
    const requestedBeatsPerBar = next.beatsPerBar
    const meterChanged = requestedBeatsPerBar === 2 || requestedBeatsPerBar === 3 || requestedBeatsPerBar === 4
    const beatsPerBar: BeatsPerBar = meterChanged
      ? requestedBeatsPerBar
      : this.config.beatsPerBar
    this.config = {
      bpm,
      beatsPerBar,
      volume,
    }
    if (this.playing) {
      // Re-anchor the first not-yet-scheduled beat to the new tempo. Audio
      // already handed to Web Audio is left untouched.
      if (bpm !== previousBpm && this.nextBeatAt > 0) {
        this.nextBeatAt = Math.max((this.context?.currentTime ?? 0) + 0.005, Number((this.nextBeatAt - 60 / previousBpm + 60 / bpm).toFixed(12)))
      }
      // Meter changes take effect at the next bar; never cut a bar short.
      if (meterChanged) this.pendingBeatsPerBar = beatsPerBar
    } else {
      this.activeBeatsPerBar = beatsPerBar
      this.pendingBeatsPerBar = null
      this.nextBeat %= beatsPerBar
    }
    if (bpm !== previousBpm && this.voiceStatus === 'fallback' && this.voiceBuffers.every((buffer) => buffer && buffer.duration * 1000 <= 60_000 / bpm - 20)) {
      this.voiceStatus = 'ready'
      this.voiceMessage = ''
    }
    if (this.playing && bpm !== previousBpm) this.schedule()
    this.emit()
  }

  async start(): Promise<void> {
    unlockPlaybackAudioSession()
    if (this.playing) return
    if (this.starting) return this.starting
    const token = ++this.startToken
    const operation = this.beginPlayback(token)
    this.starting = operation
    try { await operation }
    catch (error) {
      if (token === this.startToken) this.detachVisibilityHandler()
      throw error
    }
    finally {
      // A cancelled start must not clear a newer start operation.
      if (this.starting === operation) this.starting = null
    }
  }

  stop(): void {
    this.stopPlayback(false)
  }

  private stopPlayback(resumeRequired: boolean): void {
    // Invalidate an in-flight AudioContext.resume() as well as active playback.
    this.startToken += 1
    this.starting = null
    if (this.timer !== null) this.clearRepeating(this.timer)
    this.timer = null
    if (this.visualTimer !== null) this.clearDelayed(this.visualTimer)
    this.visualTimer = null
    this.visualToken += 1
    this.playing = false
    this.resumeRequired = resumeRequired
    this.nextBeat = 0
    this.visualBeat = 0
    this.activeBeatsPerBar = this.config.beatsPerBar
    this.pendingBeatsPerBar = null
    for (const node of this.activeNodes) {
      try { node.stop() } catch { /* already ended */ }
    }
    this.activeNodes.clear()
    this.detachVisibilityHandler()
    this.emit()
  }

  async testSound(): Promise<void> {
    unlockPlaybackAudioSession()
    const token = this.startToken
    this.pendingTests += 1
    this.attachVisibilityHandler()
    try {
      const context = await this.ensureContext()
      if (token !== this.startToken || this.documentLike?.hidden) return
      this.scheduleClick(context.currentTime, true)
    } finally {
      this.pendingTests -= 1
      if (!this.playing && !this.starting && this.pendingTests === 0 && this.activeNodes.size === 0) this.detachVisibilityHandler()
    }
  }

  async destroy(): Promise<void> {
    this.voiceLoadToken += 1
    this.stop()
    this.detachVisibilityHandler()
    const context = this.context
    this.detachContextStateListener()
    this.context = null
    if (context && context.state !== 'closed') await context.close().catch(() => undefined)
    this.listeners.clear()
  }

  private async ensureContext(): Promise<AudioContext> {
    if (!this.context || this.context.state === 'closed') this.context = this.createContext()
    this.attachContextStateListener(this.context)
    if (this.context.state !== 'running') await this.context.resume()
    if (this.context.state !== 'running') throw new Error('当前音频设备不可用，请点击重试。')
    this.maybeLoadVoicePack()
    return this.context
  }

  private maybeLoadVoicePack(): void {
    if (!this.voicePack || this.voiceStatus !== 'loading' || this.voiceLoadStarted) return
    this.voiceLoadStarted = true
    void this.loadVoicePack(this.voicePack, this.voiceLoadToken)
  }

  private async loadVoicePack(pack: MetronomeVoicePack, token: number): Promise<void> {
    try {
      const context = this.context ?? this.createContext()
      this.context = context
      const buffers: Array<AudioBuffer | null> = []
      for (const sample of pack.samples) {
        const response = await this.fetchAudio(sample.url)
        if (!response.ok) throw new Error('音频下载失败')
        const decoded = await context.decodeAudioData(await response.arrayBuffer())
        buffers.push(decoded)
      }
      if (token !== this.voiceLoadToken || this.voicePack?.id !== pack.id) return
      this.voiceBuffers = buffers
      this.voiceStatus = 'ready'
      this.voiceMessage = ''
      this.emit()
    } catch (error) {
      if (token !== this.voiceLoadToken) return
      this.voiceBuffers = [null, null, null, null]
      this.voiceStatus = 'fallback'
      this.voiceMessage = '数拍音频暂时不可用，已回退标准点音。'
      this.emit()
    }
  }

  private attachContextStateListener(context: AudioContext): void {
    if (this.contextStateContext === context) return
    this.detachContextStateListener()
    context.addEventListener('statechange', this.contextStateHandler)
    this.contextStateContext = context
  }

  private detachContextStateListener(): void {
    if (!this.contextStateContext) return
    this.contextStateContext.removeEventListener('statechange', this.contextStateHandler)
    this.contextStateContext = null
  }

  private async beginPlayback(token: number): Promise<void> {
    this.attachVisibilityHandler()
    const context = await this.ensureContext()
    if (token !== this.startToken) return
    if (this.documentLike?.hidden) { this.stopPlayback(true); return }
    this.playing = true
    this.resumeRequired = false
    this.activeBeatsPerBar = this.config.beatsPerBar
    this.pendingBeatsPerBar = null
    this.nextBeatAt = context.currentTime
    // Schedule the user-triggered first beat directly. Reading currentTime a
    // second time before scheduling can already make that beat look overdue
    // and skip it on real devices.
    this.scheduleBeat(this.nextBeatAt, true, 0)
    this.nextBeat = 1 % this.activeBeatsPerBar
    this.visualBeat = 1
    this.nextBeatAt = Number((this.nextBeatAt + 60 / this.config.bpm).toFixed(12))
    this.schedule()
    this.timer = this.setRepeating(() => this.schedule(), LOOKAHEAD_MS)
    this.emit()
  }

  private attachVisibilityHandler(): void {
    if (this.visibilityAttached || !this.documentLike) return
    this.documentLike.addEventListener('visibilitychange', this.visibilityHandler)
    this.visibilityAttached = true
  }

  private detachVisibilityHandler(): void {
    if (!this.visibilityAttached) return
    this.documentLike?.removeEventListener('visibilitychange', this.visibilityHandler)
    this.visibilityAttached = false
  }

  private schedule(): void {
    const context = this.context
    if (!context || !this.playing) return
    const now = context.currentTime
    const interval = 60 / this.config.bpm
    // If the main thread was suspended, skip overdue beats rather than asking
    // Web Audio to start/stop oscillators in the past.
    if (this.nextBeatAt < now) {
      const skipped = Math.max(1, Math.ceil((now - this.nextBeatAt) / interval))
      this.nextBeatAt = Number((this.nextBeatAt + skipped * interval).toFixed(12))
      this.nextBeat = (this.nextBeat + skipped) % this.activeBeatsPerBar
    }
    const scheduleUntil = now + SCHEDULE_AHEAD_SECONDS
    while (this.nextBeatAt < scheduleUntil) {
      if (this.pendingBeatsPerBar !== null && this.nextBeat === 0) {
        this.activeBeatsPerBar = this.pendingBeatsPerBar
        this.pendingBeatsPerBar = null
      }
      const accented = this.nextBeat === 0
      this.scheduleBeat(this.nextBeatAt, accented, this.nextBeat)
      this.scheduleVisualBeat(this.nextBeat + 1, this.nextBeatAt)
      this.nextBeat = (this.nextBeat + 1) % this.activeBeatsPerBar
      this.nextBeatAt = Number((this.nextBeatAt + interval).toFixed(12))
    }
  }

  /** Each visual tick belongs to an already scheduled sound. A late UI callback
   * must not shift later ticks or change the audio scheduler's meter. */
  private scheduleVisualBeat(beat: number, audioTime: number): void {
    if (this.visualTimer !== null) this.clearDelayed(this.visualTimer)
    const token = ++this.visualToken
    const interval = 60 / this.config.bpm
    const delayMs = Math.max(0, Math.round((audioTime - (this.context?.currentTime ?? audioTime)) * 1000))
    this.visualTimer = this.setDelayed(() => {
      if (!this.playing || token !== this.visualToken) return
      this.visualTimer = null
      // A delayed callback for an expired beat is not a new beat: do not
      // replay a burst of lights when the main thread becomes responsive.
      if ((this.context?.currentTime ?? audioTime) >= audioTime + interval) return
      this.visualBeat = beat
      this.emit()
    }, delayMs)
  }

  private scheduleBeat(time: number, accented: boolean, beat: number): void {
    const buffer = this.voiceBuffers[beat] ?? null
    const intervalMs = 60_000 / this.config.bpm
    if (this.voiceStatus === 'ready' && buffer && buffer.duration * 1000 <= intervalMs - 20) {
      const context = this.context
      if (!context) return
      const source = context.createBufferSource()
      const gain = context.createGain()
      source.buffer = buffer
      gain.gain.setValueAtTime(this.config.volume, time)
      source.connect(gain)
      gain.connect(context.destination)
      source.onended = () => this.activeNodes.delete(source as unknown as OscillatorNode)
      this.activeNodes.add(source as unknown as OscillatorNode)
      source.start(time)
      source.stop(time + Math.max(0.04, buffer.duration))
      return
    }
    if (this.voiceStatus === 'ready' && buffer && buffer.duration * 1000 > intervalMs - 20 && !this.voiceMessage) {
      this.voiceStatus = 'fallback'
      this.voiceMessage = '当前速度下数拍音频过长，已回退标准点音。'
      this.emit()
    }
    this.scheduleClick(time, accented)
  }

  private scheduleClick(time: number, accented: boolean): void {
    const context = this.context
    if (!context) return
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.frequency.setValueAtTime(accented ? 1200 : 880, time)
    const clickVolume = this.config.volume * (accented ? 1 : 0.8)
    gain.gain.setValueAtTime(clickVolume, time)
    if (clickVolume > 0) gain.gain.exponentialRampToValueAtTime(0.0001, time + CLICK_SECONDS)
    oscillator.connect(gain)
    gain.connect(context.destination)
    oscillator.onended = () => {
      this.activeNodes.delete(oscillator)
      if (!this.playing && !this.starting && this.pendingTests === 0 && this.activeNodes.size === 0) this.detachVisibilityHandler()
    }
    this.activeNodes.add(oscillator)
    oscillator.start(time)
    oscillator.stop(time + CLICK_SECONDS)
  }

  private emit(): void {
    const state = this.getState()
    for (const listener of this.listeners) listener(state)
  }
}
