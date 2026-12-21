import { unlockPlaybackAudioSession } from './audioSessionUnlock'
import { estimatePitchFloat32 } from './pitch-estimator'

export type TunerStringNumber = 1 | 2 | 3 | 4 | 5 | 6

export type TunerStringTarget = {
  stringNumber: TunerStringNumber
  code: '6E' | '5A' | '4D' | '3G' | '2B' | '1E'
  note: 'E2' | 'A2' | 'D3' | 'G3' | 'B3' | 'E4'
  freq: number
}

export const TUNER_STRINGS: readonly TunerStringTarget[] = [
  { stringNumber: 6, code: '6E', note: 'E2', freq: 82.41 },
  { stringNumber: 5, code: '5A', note: 'A2', freq: 110.0 },
  { stringNumber: 4, code: '4D', note: 'D3', freq: 146.83 },
  { stringNumber: 3, code: '3G', note: 'G3', freq: 196.0 },
  { stringNumber: 2, code: '2B', note: 'B3', freq: 246.94 },
  { stringNumber: 1, code: '1E', note: 'E4', freq: 329.63 },
] as const

export type TunerMode = 'auto' | number

export type TunerPitchStatus = 'idle' | 'flat' | 'in-tune' | 'sharp'

export type TunerPermissionState = 'prompt' | 'granted' | 'denied' | 'unsupported'

export type TunerState = {
  listening: boolean
  mode: TunerMode
  targetString: TunerStringTarget
  frequencyHz: number | null
  cents: number
  inTune: boolean
  pitchStatus: TunerPitchStatus
  permissionState: TunerPermissionState
  statusMessage: string
}

export const TUNER_PERMISSION_DENIED_MESSAGE = '请开启浏览器音频输入权限后重试'
export const TUNER_UNSUPPORTED_MESSAGE = '当前浏览器暂不支持拾音调弦，可点击下方琴弦听音对弦'

type AnalyserLike = {
  fftSize: number
  getFloatTimeDomainData(array: Float32Array<ArrayBuffer>): void
}

type AudioNodeSourceLike = {
  connect(destination: AnalyserLike): void
  disconnect(): void
}

type TunerAudioContextLike = {
  readonly state: AudioContextState | 'interrupted'
  readonly sampleRate: number
  resume(): Promise<void>
  close(): Promise<void>
  createMediaStreamSource(stream: MediaStream): AudioNodeSourceLike
  createAnalyser(): AnalyserLike
}

type DocumentLike = {
  readonly hidden: boolean
  addEventListener(name: 'visibilitychange', callback: () => void): void
  removeEventListener(name: 'visibilitychange', callback: () => void): void
}

type MediaDevicesLike = {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>
}

export type TunerDependencies = {
  getMediaDevices?: () => MediaDevicesLike | undefined
  createAudioContext?: () => TunerAudioContextLike
  setRepeating?: (callback: () => void, intervalMs: number) => number
  clearRepeating?: (id: number) => void
  document?: DocumentLike
  unlockPlayback?: () => void
  estimatePitch?: (buffer: Float32Array, sampleRate: number) => number | null
  medianWindowSize?: number
  emaAlpha?: number
  idleFramesBeforeReset?: number
}

const FFT_SIZE = 4096
const POLL_INTERVAL_MS = 50
const IN_Tune_THRESHOLD_CENTS = 5
const DEFAULT_MEDIAN_WINDOW = 5
const DEFAULT_EMA_ALPHA = 0.38
const DEFAULT_IDLE_FRAMES = 22

export function normalizeTunerMode(mode: TunerMode): 'auto' | TunerStringNumber {
  if (mode === 'auto') return 'auto'
  const rounded = Math.round(mode)
  if (rounded >= 1 && rounded <= 6) {
    return rounded as TunerStringNumber
  }
  return 'auto'
}

export function getTunerStringByNumber(stringNumber: number): TunerStringTarget {
  return TUNER_STRINGS.find((item) => item.stringNumber === stringNumber) ?? TUNER_STRINGS[0]
}

export function matchTunerString(frequencyHz: number, mode: TunerMode): TunerStringTarget {
  const normalized = normalizeTunerMode(mode)
  if (normalized !== 'auto') {
    return getTunerStringByNumber(normalized)
  }
  let closest = TUNER_STRINGS[0]
  let smallestAbsCents = Infinity
  for (const candidate of TUNER_STRINGS) {
    const absCents = Math.abs(1200 * Math.log2(frequencyHz / candidate.freq))
    if (absCents < smallestAbsCents) {
      smallestAbsCents = absCents
      closest = candidate
    }
  }
  return closest
}

export function computeCentsOffset(frequencyHz: number, targetFreqHz: number): number {
  if (!Number.isFinite(frequencyHz) || frequencyHz <= 0 || !Number.isFinite(targetFreqHz) || targetFreqHz <= 0) {
    return 0
  }
  const rawCents = 1200 * Math.log2(frequencyHz / targetFreqHz)
  return Math.max(-50, Math.min(50, rawCents))
}

export function classifyPitchStatus(cents: number): { inTune: boolean; pitchStatus: Exclude<TunerPitchStatus, 'idle'> } {
  if (Math.abs(cents) <= IN_Tune_THRESHOLD_CENTS) {
    return { inTune: true, pitchStatus: 'in-tune' }
  }
  return {
    inTune: false,
    pitchStatus: cents < 0 ? 'flat' : 'sharp',
  }
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5
}

function defaultMediaDevices(): MediaDevicesLike | undefined {
  if (typeof navigator === 'undefined') return undefined
  return navigator.mediaDevices
}

function defaultCreateAudioContext(): TunerAudioContextLike {
  const AudioContextCtor =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioContextCtor) {
    throw new Error(TUNER_UNSUPPORTED_MESSAGE)
  }
  return new AudioContextCtor() as unknown as TunerAudioContextLike
}

export class GuitarTunerController {
  private mode: 'auto' | TunerStringNumber = 'auto'
  private targetString: TunerStringTarget = TUNER_STRINGS[0]
  private listening = false
  private frequencyHz: number | null = null
  private cents = 0
  private inTune = false
  private pitchStatus: TunerPitchStatus = 'idle'
  private permissionState: TunerPermissionState = 'prompt'
  private statusMessage = ''

  private stream: MediaStream | null = null
  private context: TunerAudioContextLike | null = null
  private sourceNode: AudioNodeSourceLike | null = null
  private analyser: AnalyserLike | null = null
  private sampleBuffer = new Float32Array(new ArrayBuffer(FFT_SIZE * 4))
  private pollTimer: number | null = null
  private startToken = 0
  private startingPromise: Promise<boolean> | null = null
  private visibilityAttached = false

  private recentCentsWindow: number[] = []
  private smoothedCents: number | null = null
  private smoothedFreqHz: number | null = null
  private activeSmoothedString: TunerStringNumber | null = null
  private silentFrames = 0

  private readonly listeners = new Set<(state: TunerState) => void>()
  private readonly getMediaDevices: () => MediaDevicesLike | undefined
  private readonly createAudioContext: () => TunerAudioContextLike
  private readonly setRepeating: (callback: () => void, intervalMs: number) => number
  private readonly clearRepeating: (id: number) => void
  private readonly documentLike?: DocumentLike
  private readonly unlockPlayback: () => void
  private readonly pitchDetector: (buffer: Float32Array, sampleRate: number) => number | null
  private readonly medianWindowSize: number
  private readonly emaAlpha: number
  private readonly idleFramesBeforeReset: number

  private readonly visibilityHandler = () => {
    if (this.documentLike?.hidden) {
      this.stop()
    }
  }

  constructor(dependencies: TunerDependencies = {}) {
    this.getMediaDevices = dependencies.getMediaDevices ?? defaultMediaDevices
    this.createAudioContext = dependencies.createAudioContext ?? defaultCreateAudioContext
    this.setRepeating = dependencies.setRepeating ?? ((cb, ms) => window.setInterval(cb, ms))
    this.clearRepeating = dependencies.clearRepeating ?? ((id) => window.clearInterval(id))
    this.documentLike = dependencies.document ?? (typeof document === 'undefined' ? undefined : document)
    this.unlockPlayback = dependencies.unlockPlayback ?? unlockPlaybackAudioSession
    this.pitchDetector = dependencies.estimatePitch ?? estimatePitchFloat32
    this.medianWindowSize = Math.min(5, Math.max(3, dependencies.medianWindowSize ?? DEFAULT_MEDIAN_WINDOW))
    this.emaAlpha = Math.min(1, Math.max(0.1, dependencies.emaAlpha ?? DEFAULT_EMA_ALPHA))
    this.idleFramesBeforeReset = Math.max(1, dependencies.idleFramesBeforeReset ?? DEFAULT_IDLE_FRAMES)
  }

  getState(): TunerState {
    return {
      listening: this.listening,
      mode: this.mode,
      targetString: this.targetString,
      frequencyHz: this.frequencyHz,
      cents: this.cents,
      inTune: this.inTune,
      pitchStatus: this.pitchStatus,
      permissionState: this.permissionState,
      statusMessage: this.statusMessage,
    }
  }

  subscribe(listener: (state: TunerState) => void): () => void {
    this.listeners.add(listener)
    listener(this.getState())
    return () => {
      this.listeners.delete(listener)
    }
  }

  setMode(nextMode: TunerMode): void {
    const normalized = normalizeTunerMode(nextMode)
    const previousString = this.targetString.stringNumber
    this.mode = normalized
    if (normalized !== 'auto') {
      this.targetString = getTunerStringByNumber(normalized)
    }
    if (this.targetString.stringNumber !== previousString) {
      this.resetSmoothing()
      if (!this.listening || this.frequencyHz === null) {
        this.cents = 0
        this.inTune = false
        this.pitchStatus = 'idle'
      } else {
        const updatedCents = computeCentsOffset(this.frequencyHz, this.targetString.freq)
        const status = classifyPitchStatus(updatedCents)
        this.cents = Math.round(updatedCents * 10) / 10
        this.inTune = status.inTune
        this.pitchStatus = status.pitchStatus
      }
    }
    this.emit()
  }

  selectReferenceString(stringNumber: number): void {
    const target = getTunerStringByNumber(stringNumber)
    this.targetString = target
    if (this.mode !== 'auto') {
      this.mode = target.stringNumber
    }
    if (!this.listening) {
      this.frequencyHz = null
      this.cents = 0
      this.inTune = false
      this.pitchStatus = 'idle'
    }
    this.emit()
  }

  /**
   * Processes one detected frequency reading (or null on silence) through
   * string matching + 3~5 frame median filter + EMA smoothing.
   */
  ingestFrequency(detectedHz: number | null): void {
    if (detectedHz === null || !Number.isFinite(detectedHz) || detectedHz <= 0) {
      this.silentFrames += 1
      if (this.silentFrames >= this.idleFramesBeforeReset && this.pitchStatus !== 'idle') {
        this.resetReading()
        this.emit()
      }
      return
    }

    this.silentFrames = 0
    const matched = matchTunerString(detectedHz, this.mode)
    if (this.activeSmoothedString !== matched.stringNumber) {
      this.resetSmoothing()
      this.activeSmoothedString = matched.stringNumber
    }
    this.targetString = matched

    const rawCents = computeCentsOffset(detectedHz, matched.freq)
    this.recentCentsWindow.push(rawCents)
    if (this.recentCentsWindow.length > this.medianWindowSize) {
      this.recentCentsWindow.shift()
    }

    const medianCents = medianOf(this.recentCentsWindow)
    const nextSmoothedCents =
      this.smoothedCents === null
        ? medianCents
        : this.smoothedCents + this.emaAlpha * (medianCents - this.smoothedCents)

    const clampedCents = Math.max(-50, Math.min(50, nextSmoothedCents))
    this.smoothedCents = clampedCents

    const nextSmoothedFreq =
      this.smoothedFreqHz === null
        ? detectedHz
        : this.smoothedFreqHz + this.emaAlpha * (detectedHz - this.smoothedFreqHz)
    this.smoothedFreqHz = nextSmoothedFreq

    const roundedCents = Math.round(clampedCents * 10) / 10
    const status = classifyPitchStatus(roundedCents)

    this.frequencyHz = Math.round(nextSmoothedFreq * 100) / 100
    this.cents = Object.is(roundedCents, -0) ? 0 : roundedCents
    this.inTune = status.inTune
    this.pitchStatus = status.pitchStatus
    this.emit()
  }

  async start(): Promise<boolean> {
    if (this.listening) return true
    if (this.startingPromise) return this.startingPromise

    const mediaDevices = this.getMediaDevices()
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      this.listening = false
      this.permissionState = 'unsupported'
      this.statusMessage = TUNER_UNSUPPORTED_MESSAGE
      this.resetReading()
      this.emit()
      return false
    }

    const token = ++this.startToken
    const operation = this.beginCapture(mediaDevices, token)
    this.startingPromise = operation
    try {
      return await operation
    } finally {
      if (this.startingPromise === operation) {
        this.startingPromise = null
      }
    }
  }

  stop(): void {
    const hadActiveCapture = Boolean(
      this.listening || this.startingPromise || this.stream || this.context || this.pollTimer !== null,
    )
    this.startToken += 1
    this.startingPromise = null

    if (this.pollTimer !== null) {
      this.clearRepeating(this.pollTimer)
      this.pollTimer = null
    }

    this.detachVisibilityListener()
    this.releaseCaptureResources()

    this.listening = false
    this.resetReading()

    if (hadActiveCapture) {
      this.unlockPlayback()
    }
    this.emit()
  }

  destroy(): void {
    this.stop()
    this.listeners.clear()
  }

  private async beginCapture(mediaDevices: MediaDevicesLike, token: number): Promise<boolean> {
    let acquiredStream: MediaStream | null = null
    let createdContext: TunerAudioContextLike | null = null
    try {
      acquiredStream = await mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      })

      if (token !== this.startToken || this.documentLike?.hidden) {
        this.stopStreamTracks(acquiredStream)
        this.unlockPlayback()
        return false
      }

      createdContext = this.createAudioContext()
      if (createdContext.state !== 'running') {
        await createdContext.resume()
      }

      if (token !== this.startToken || this.documentLike?.hidden) {
        this.stopStreamTracks(acquiredStream)
        if (createdContext.state !== 'closed') {
          void createdContext.close().catch(() => undefined)
        }
        this.unlockPlayback()
        return false
      }

      const source = createdContext.createMediaStreamSource(acquiredStream)
      const analyser = createdContext.createAnalyser()
      analyser.fftSize = FFT_SIZE
      source.connect(analyser)

      this.stream = acquiredStream
      this.context = createdContext
      this.sourceNode = source
      this.analyser = analyser
      this.sampleBuffer = new Float32Array(new ArrayBuffer(FFT_SIZE * 4))
      this.listening = true
      this.permissionState = 'granted'
      this.statusMessage = ''
      this.resetReading()
      this.attachVisibilityListener()

      this.pollTimer = this.setRepeating(() => {
        this.sampleFrame()
      }, POLL_INTERVAL_MS)

      this.emit()
      return true
    } catch {
      if (acquiredStream) {
        this.stopStreamTracks(acquiredStream)
      }
      if (createdContext && createdContext.state !== 'closed') {
        void createdContext.close().catch(() => undefined)
      }
      if (token === this.startToken) {
        this.listening = false
        this.permissionState = 'denied'
        this.statusMessage = TUNER_PERMISSION_DENIED_MESSAGE
        this.resetReading()
        this.unlockPlayback()
        this.emit()
      }
      return false
    }
  }

  private sampleFrame(): void {
    if (!this.listening || !this.analyser || !this.context) return
    if (this.documentLike?.hidden) {
      this.stop()
      return
    }
    this.analyser.getFloatTimeDomainData(this.sampleBuffer)
    const detected = this.pitchDetector(this.sampleBuffer, this.context.sampleRate || 48_000)
    this.ingestFrequency(detected)
  }

  private releaseCaptureResources(): void {
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect()
      } catch {
        // ignore disconnect errors on closed context
      }
      this.sourceNode = null
    }
    this.analyser = null

    if (this.stream) {
      this.stopStreamTracks(this.stream)
      this.stream = null
    }

    if (this.context) {
      const ctx = this.context
      this.context = null
      if (ctx.state !== 'closed') {
        try {
          void ctx.close().catch(() => undefined)
        } catch {
          // ignore close errors
        }
      }
    }
  }

  private stopStreamTracks(stream: MediaStream): void {
    try {
      for (const track of stream.getTracks()) {
        try {
          track.stop()
        } catch {
          // ignore already stopped track
        }
      }
    } catch {
      // ignore malformed stream mock
    }
  }

  private attachVisibilityListener(): void {
    if (this.visibilityAttached || !this.documentLike) return
    this.documentLike.addEventListener('visibilitychange', this.visibilityHandler)
    this.visibilityAttached = true
  }

  private detachVisibilityListener(): void {
    if (!this.visibilityAttached || !this.documentLike) return
    this.documentLike.removeEventListener('visibilitychange', this.visibilityHandler)
    this.visibilityAttached = false
  }

  private resetSmoothing(): void {
    this.recentCentsWindow = []
    this.smoothedCents = null
    this.smoothedFreqHz = null
    this.activeSmoothedString = null
    this.silentFrames = 0
  }

  private resetReading(): void {
    this.resetSmoothing()
    this.frequencyHz = null
    this.cents = 0
    this.inTune = false
    this.pitchStatus = 'idle'
  }

  private emit(): void {
    const snapshot = this.getState()
    for (const listener of this.listeners) {
      listener(snapshot)
    }
  }
}
