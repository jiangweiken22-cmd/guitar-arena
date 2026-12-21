import { encodePcm16WavDataUri, unlockPlaybackAudioSession } from './audio/audioSessionUnlock'

export type GuitarString = {
  stringNumber: number
  note: string
  freq: number
  label: string
  kidTip: string
  color: string
}

export const GUITAR_STRINGS: GuitarString[] = [
  { stringNumber: 6, note: 'E2', freq: 82.41, label: '粗低音 E · 6弦', kidTip: '最粗、声音像小鼓一样沉稳。', color: 'var(--v4-duo-blue, #1CB0F6)' },
  { stringNumber: 5, note: 'A2', freq: 110, label: '沉稳 A · 5弦', kidTip: '像在说“啊”，厚实又温暖。', color: 'var(--v4-duo-gold, #FFC800)' },
  { stringNumber: 4, note: 'D3', freq: 146.83, label: '温暖 D · 4弦', kidTip: '中间的暖色声音，适合慢慢听。', color: 'var(--v4-duo-purple, #CE82FF)' },
  { stringNumber: 3, note: 'G3', freq: 196, label: '明亮 G · 3弦', kidTip: '清亮的小灯泡，听起来很有精神。', color: 'var(--ui-accent, #58CC02)' },
  { stringNumber: 2, note: 'B3', freq: 246.94, label: '温柔 B · 2弦', kidTip: '细细的声音，像轻声哼歌。', color: 'var(--v4-duo-gold, #FFC800)' },
  { stringNumber: 1, note: 'E4', freq: 329.63, label: '清脆高音 E · 1弦', kidTip: '最细最亮，像一颗小星星。', color: 'var(--v4-duo-blue, #1CB0F6)' },
]

export type BeginnerChord = {
  id: string
  name: string
  frets: (number | null)[]
  mood: '开心明亮' | '温柔抒情' | '神秘冒险'
  fingerTip: string
}

export const BEGINNER_CHORDS: BeginnerChord[] = [
  { id: 'Em', name: 'Em', frets: [0, 2, 2, 0, 0, 0], mood: '神秘冒险', fingerTip: '中指和无名指落在第 5、4 弦 2 品。' },
  { id: 'Am', name: 'Am', frets: [null, 0, 2, 2, 1, 0], mood: '温柔抒情', fingerTip: '食指在第 2 弦 1 品，中指和无名指排成小阶梯。' },
  { id: 'C', name: 'C', frets: [null, 3, 2, 0, 1, 0], mood: '开心明亮', fingerTip: '三根手指像楼梯一样，从第 5 弦向下排。' },
  { id: 'G', name: 'G', frets: [3, 2, 0, 0, 0, 3], mood: '开心明亮', fingerTip: '两端手指守住 6、1 弦 3 品。' },
  { id: 'D', name: 'D', frets: [null, null, 0, 2, 3, 2], mood: '开心明亮', fingerTip: '三根手指聚在高音区，像一支小箭头。' },
  { id: 'Dm', name: 'Dm', frets: [null, null, 0, 2, 3, 1], mood: '神秘冒险', fingerTip: '和 D 很像，只把 1 弦放到 1 品。' },
]

type AudioContextCtor = typeof AudioContext

let audioContext: AudioContext | null = null
const wavUriCache = new Map<string, string>()

function isJsdomEnvironment(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent ?? '')
}

function getAudioContextConstructor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null
  return window.AudioContext ?? (window as typeof window & { webkitAudioContext?: AudioContextCtor }).webkitAudioContext ?? null
}

function recreateAudioContext(): AudioContext | null {
  const Context = getAudioContextConstructor()
  if (!Context) return null
  const previous = audioContext
  audioContext = null
  if (previous && previous.state !== 'closed') {
    try {
      void previous.close().catch(() => undefined)
    } catch {
      // ignore close failure on interrupted context
    }
  }
  try {
    audioContext = new Context()
    return audioContext
  } catch {
    return null
  }
}

function getAudioContext(): AudioContext | null {
  const Context = getAudioContextConstructor()
  if (!Context) return null
  try {
    if (!audioContext || audioContext.state === 'closed' || !(audioContext instanceof Context)) {
      audioContext = new Context()
    }
    return audioContext
  } catch {
    return null
  }
}

function stringBaseFrequency(stringNumber: number) {
  return GUITAR_STRINGS.find((string) => string.stringNumber === stringNumber)?.freq
}

export function fretFrequency(stringNumber: number, fret: number): number {
  const base = stringBaseFrequency(stringNumber)
  if (!base || !Number.isFinite(fret)) return 0
  return base * 2 ** (Math.max(0, fret) / 12)
}

/**
 * 改进型木吉他 Karplus-Strong + 琴箱二次谐波共振合成，并做峰值归一化至 0.88，
 * 保证 50ms..300ms 有效弹拨段 peak > 0.50、rms > 0.16，在手机小扬声器上低音 6 弦依然饱满清晰。
 */
export function synthesizeGuitarPluckSamples(frequency: number, sampleRate: number, durationSec: number): Float32Array {
  const safeDuration = Math.max(0.35, durationSec)
  const length = Math.max(1, Math.floor(sampleRate * safeDuration))
  const delayLength = Math.max(2, Math.round(sampleRate / frequency))
  const samples = new Float32Array(length)
  const delay = new Float32Array(delayLength)

  // 1. 混合拨片瞬态噪声 + 基频/二次谐波预激励，保证高响度起振与温暖木吉他质感
  let sum = 0
  for (let index = 0; index < delayLength; index += 1) {
    const phase = (2 * Math.PI * index) / delayLength
    const noise = Math.random() * 2 - 1
    const raw = noise * 0.62 + Math.sin(phase) * 0.28 + Math.sin(phase * 2) * 0.18
    delay[index] = raw
    sum += raw
  }
  const mean = sum / delayLength
  for (let index = 0; index < delayLength; index += 1) {
    delay[index] -= mean
  }
  // 轻柔一阶低通去刺耳白噪毛刺，保留明亮拨片质感
  for (let index = 1; index < delayLength; index += 1) {
    delay[index] = delay[index] * 0.78 + delay[index - 1] * 0.22
  }

  // 2. 改进型 Karplus-Strong 主弦振 + 琴箱二次谐波温暖共振（无双重指数俯冲衰减）
  const decayFactor = frequency < 130 ? 0.9985 : frequency < 220 ? 0.998 : 0.9974
  const bodyHarmonicGain = frequency < 160 ? 0.24 : 0.14
  const bodyFundamentalGain = frequency < 130 ? 0.14 : 0.08
  const attackSamples = Math.max(1, Math.floor(sampleRate * 0.003))
  const fadeOutSamples = Math.min(length, Math.max(1, Math.floor(sampleRate * 0.06)))
  const fadeOutStart = length - fadeOutSamples
  const twoPiFreqOverRate = (2 * Math.PI * frequency) / sampleRate
  const bodyDecayTau = sampleRate * Math.max(0.45, safeDuration * 0.72)

  let cursor = 0
  let peak = 0
  for (let index = 0; index < length; index += 1) {
    const next = (delay[cursor] * 0.56 + delay[(cursor + 1) % delayLength] * 0.44) * decayFactor
    delay[cursor] = next
    cursor = (cursor + 1) % delayLength

    const bodyEnv = Math.exp(-index / bodyDecayTau)
    const bodyResonance =
      (Math.sin(twoPiFreqOverRate * 2 * index) * bodyHarmonicGain +
        Math.sin(twoPiFreqOverRate * index) * bodyFundamentalGain) *
      bodyEnv

    let value = next + bodyResonance
    if (index < attackSamples) {
      value *= index / attackSamples
    } else if (index >= fadeOutStart) {
      value *= (length - index) / fadeOutSamples
    }

    samples[index] = value
    const abs = Math.abs(value)
    if (abs > peak) peak = abs
  }

  // 3. 峰值归一化至 0.88，杜绝极微弱发声同时保留安全余量
  if (peak > 1e-6) {
    const scale = 0.88 / peak
    for (let index = 0; index < length; index += 1) {
      samples[index] *= scale
    }
  }

  return samples
}

function createPluckBuffer(context: AudioContext, frequency: number, durationSec: number): AudioBuffer {
  const sampleRate = context.sampleRate || 44100
  const samples = synthesizeGuitarPluckSamples(frequency, sampleRate, durationSec)
  const buffer = context.createBuffer(1, samples.length, sampleRate)
  const channel = buffer.getChannelData(0)
  channel.set(samples)
  return buffer
}

function getOrCreateWavUri(frequency: number, durationSec: number): string {
  const key = `${Math.round(frequency * 10)}:${Math.round(durationSec * 10)}`
  const cached = wavUriCache.get(key)
  if (cached) return cached
  if (wavUriCache.size >= 40) {
    const firstKey = wavUriCache.keys().next().value
    if (firstKey) wavUriCache.delete(firstKey)
  }
  const sampleRate = 22050
  const samples = synthesizeGuitarPluckSamples(frequency, sampleRate, Math.min(1.4, durationSec))
  const uri = encodePcm16WavDataUri(samples, sampleRate)
  wavUriCache.set(key, uri)
  return uri
}

function canUseHtmlAudioFallback(): boolean {
  return typeof window !== 'undefined' && typeof Audio !== 'undefined' && !isJsdomEnvironment()
}

function playWavFallback(frequency: number, durationSec: number, volume: number): boolean {
  if (!canUseHtmlAudioFallback()) return false
  try {
    const uri = getOrCreateWavUri(frequency, durationSec)
    if (!uri) return false
    const element = new Audio(uri)
    element.volume = Math.max(0.05, Math.min(1, volume))
    element.setAttribute('playsinline', '')
    ;(element as HTMLAudioElement & { playsInline?: boolean }).playsInline = true
    const playPromise = element.play()
    if (playPromise && typeof playPromise.catch === 'function') {
      void playPromise.catch(() => undefined)
    }
    return true
  } catch {
    return false
  }
}

type ScheduledNote = {
  frequency: number
  offsetSec: number
  durationSec: number
  volume: number
}

function scheduleNotesOnContext(context: AudioContext, notes: ScheduledNote[], baseOffsetSec: number): boolean {
  try {
    const baseTime = context.currentTime + baseOffsetSec
    for (const note of notes) {
      const safeDuration = Math.max(0.35, note.durationSec)
      const safeVolume = Math.max(0.05, Math.min(0.95, note.volume))
      const startTime = baseTime + Math.max(0, note.offsetSec)
      const endTime = startTime + safeDuration

      const source = context.createBufferSource()
      const body = context.createBiquadFilter()
      const resonance = context.createBiquadFilter()
      const gain = context.createGain()

      source.buffer = createPluckBuffer(context, note.frequency, safeDuration)

      body.type = 'lowpass'
      body.frequency.value = Math.min(5400, Math.max(2400, note.frequency * 14))
      body.Q.value = 0.6

      resonance.type = 'peaking'
      resonance.frequency.value = 210
      resonance.Q.value = 0.85
      resonance.gain.value = 2.8

      // 保持恒定高响度，仅末尾 0.06s 线性淡出防咔哒声
      gain.gain.setValueAtTime(safeVolume, startTime)
      const fadeStart = Math.max(startTime, endTime - 0.06)
      gain.gain.setValueAtTime(safeVolume, fadeStart)
      if (typeof gain.gain.linearRampToValueAtTime === 'function') {
        gain.gain.linearRampToValueAtTime(0.0001, endTime)
      } else {
        gain.gain.exponentialRampToValueAtTime(0.0001, endTime)
      }

      // 分步 connect，兼容旧版 WebKit（链式调用可能返回 undefined）
      source.connect(body)
      body.connect(resonance)
      resonance.connect(gain)
      gain.connect(context.destination)

      source.start(startTime)
      source.stop(endTime + 0.02)
    }
    return true
  } catch {
    return false
  }
}

function dispatchNotesViaWavFallback(notes: ScheduledNote[]): boolean {
  if (!canUseHtmlAudioFallback() || !notes.length) return false
  for (const note of notes) {
    const delayMs = Math.round(Math.max(0, note.offsetSec) * 1000)
    if (delayMs === 0) {
      playWavFallback(note.frequency, note.durationSec, note.volume)
    } else {
      globalThis.setTimeout(() => {
        playWavFallback(note.frequency, note.durationSec, note.volume)
      }, delayMs)
    }
  }
  return true
}

function dispatchNotes(notes: ScheduledNote[]): boolean {
  unlockPlaybackAudioSession()
  if (!notes.length) return false

  const context = getAudioContext()
  if (!context) {
    return dispatchNotesViaWavFallback(notes)
  }

  const state = context.state as string
  if (state === 'running') {
    if (scheduleNotesOnContext(context, notes, 0.006)) return true
    return dispatchNotesViaWavFallback(notes)
  }

  // 处理 suspended / interrupted：等待 resume 完成后再读取实时 currentTime 调度，避免吞音；
  // 若 interrupted 死锁或 resume 失败，重建 AudioContext 或无缝降级到 HTMLAudio WAV。
  const resumeWithRecovery = async () => {
    let targetContext = context
    try {
      await Promise.race([
        targetContext.resume(),
        new Promise<never>((_, reject) => {
          globalThis.setTimeout(() => reject(new Error('audio-resume-timeout')), 350)
        }),
      ])
    } catch {
      // resume 失败或超时，若仍未 running 则重建
    }

    if ((targetContext.state as string) !== 'running') {
      const fresh = recreateAudioContext()
      if (fresh) {
        targetContext = fresh
        try {
          if ((targetContext.state as string) !== 'running') {
            await targetContext.resume()
          }
        } catch {
          // 交给 WAV fallback
        }
      }
    }

    if ((targetContext.state as string) === 'running') {
      if (scheduleNotesOnContext(targetContext, notes, 0.01)) return
    }
    dispatchNotesViaWavFallback(notes)
  }

  void resumeWithRecovery()
  return true
}

/** 主动解锁音频会话与吉他 WebAudio 上下文（可在点击入口或打开声音实验室时同步调用）。 */
export function unlockGuitarAudio(): boolean {
  unlockPlaybackAudioSession()
  const context = getAudioContext()
  if (!context) return canUseHtmlAudioFallback()

  const state = context.state as string
  if (state === 'running') return true

  try {
    const promise = context.resume()
    if (promise && typeof promise.catch === 'function') {
      void promise.catch(() => {
        if ((audioContext?.state as string) === 'interrupted') {
          const fresh = recreateAudioContext()
          if (fresh && (fresh.state as string) !== 'running') {
            void fresh.resume().catch(() => undefined)
          }
        }
      })
    }
  } catch {
    if (state === 'interrupted') {
      recreateAudioContext()
    }
  }
  return true
}

export function playGuitarNote(stringNumber: number, fret = 0, durationSec = 1.4, volume = 0.78): boolean {
  const frequency = fretFrequency(stringNumber, fret)
  if (!frequency) return false
  return dispatchNotes([
    {
      frequency,
      offsetSec: 0,
      durationSec: Math.max(0.35, durationSec),
      volume,
    },
  ])
}

export function playGuitarChord(
  frets: (number | null)[],
  mode: 'strum' | 'arpeggio' = 'strum',
  direction: 'down' | 'up' = 'down',
): boolean {
  const activeStrings = frets
    .slice(0, 6)
    .map((fret, index) => ({ stringNumber: 6 - index, fret }))
    .filter((entry): entry is { stringNumber: number; fret: number } =>
      entry.fret !== null && fretFrequency(entry.stringNumber, entry.fret) > 0,
    )

  if (!activeStrings.length) return false

  const ordered = direction === 'up' ? [...activeStrings].reverse() : activeStrings
  const delaySec = mode === 'strum' ? (direction === 'up' ? 0.022 : 0.028) : 0.125
  const noteVolume = mode === 'strum' ? (direction === 'up' ? 0.42 : 0.5) : 0.68
  const noteDuration = mode === 'strum' ? 1.55 : 1.4

  const notes: ScheduledNote[] = ordered.map((entry, step) => ({
    frequency: fretFrequency(entry.stringNumber, entry.fret),
    offsetSec: step * delaySec,
    durationSec: noteDuration,
    volume: noteVolume,
  }))

  return dispatchNotes(notes)
}
