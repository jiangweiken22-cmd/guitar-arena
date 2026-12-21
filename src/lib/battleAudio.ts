import type { GuitarFactionId } from '../domain/factions'
import { fretFrequency, synthesizeGuitarPluckSamples, unlockGuitarAudio } from './guitarAudio'

/**
 * Tactile Musical Battle SFX Synthesizer powered by Karplus-Strong physical guitar string modeling
 * (`synthesizeGuitarPluckSamples`) + acoustic body resonance, harmonic chimes, and overdrive waveshaping.
 *
 * Safely no-ops in SSR / jsdom unit test environments while giving real browsers crisp, warm,
 * unmistakable Hearthstone-style musical guitar feedback for every card play, skill trigger, and hit.
 */

export type BattleSfxKind =
  | 'play_card'
  | 'attack'
  | 'heal'
  | 'shield'
  | 'freeze'
  | 'hero_power'
  | 'select_target'
  | 'ko_shatter'
  | 'turn_start'
  | 'theme_switch'
  | 'victory'
  | 'defeat'

const BATTLE_SFX_MUTE_KEY = 'tingxian-battle-sfx-muted'
let sharedCtx: AudioContext | null = null
const pluckBufferCache = new Map<string, AudioBuffer>()

export function readInitialBattleSfxMuted(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage?.getItem(BATTLE_SFX_MUTE_KEY) === '1'
  } catch {
    return false
  }
}

export function writeBattleSfxMuted(muted: boolean): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage?.setItem(BATTLE_SFX_MUTE_KEY, muted ? '1' : '0')
  } catch {
    // ignore storage errors
  }
}

function getBattleAudioCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent ?? '')) return null
  const Ctor =
    window.AudioContext ??
    (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  try {
    if (!sharedCtx || sharedCtx.state === 'closed') {
      sharedCtx = new Ctor()
      pluckBufferCache.clear()
    }
    if (sharedCtx.state === 'suspended') {
      void sharedCtx.resume().catch(() => undefined)
    }
    return sharedCtx
  } catch {
    return null
  }
}

function getCachedPluckBuffer(ctx: AudioContext, freq: number, durationSec: number): AudioBuffer {
  const key = `${ctx.sampleRate}:${Math.round(freq * 10)}:${Math.round(durationSec * 20)}`
  const existing = pluckBufferCache.get(key)
  if (existing) return existing
  if (pluckBufferCache.size > 48) {
    const oldest = pluckBufferCache.keys().next().value
    if (oldest) pluckBufferCache.delete(oldest)
  }
  const sr = ctx.sampleRate || 44100
  const samples = synthesizeGuitarPluckSamples(freq, sr, Math.max(0.36, durationSec))
  const buffer = ctx.createBuffer(1, samples.length, sr)
  buffer.getChannelData(0).set(samples)
  pluckBufferCache.set(key, buffer)
  return buffer
}

function makeOverdriveCurve(amount = 18): Float32Array<ArrayBuffer> {
  const n = 256
  const curve = new Float32Array(new ArrayBuffer(n * 4))
  for (let i = 0; i < n; i += 1) {
    const x = (i * 2) / n - 1
    curve[i] = ((3 + amount) * x * 20 * (Math.PI / 180)) / (Math.PI + amount * Math.abs(x))
  }
  return curve
}

function schedulePluck(
  ctx: AudioContext,
  freq: number,
  offsetSec: number,
  durationSec: number,
  volume: number,
  options?: { overdrive?: boolean; bright?: boolean },
): void {
  if (!freq || freq <= 20) return
  const t0 = ctx.currentTime + Math.max(0, offsetSec)
  const dur = Math.max(0.36, durationSec)
  const t1 = t0 + dur

  const src = ctx.createBufferSource()
  src.buffer = getCachedPluckBuffer(ctx, freq, dur)

  const filter = ctx.createBiquadFilter()
  filter.type = 'lowpass'
  filter.frequency.value = options?.bright ? 6400 : 4200
  filter.Q.value = 0.7

  const gain = ctx.createGain()
  const peak = Math.max(0.03, Math.min(0.65, volume))
  gain.gain.setValueAtTime(peak, t0)
  gain.gain.setValueAtTime(peak, Math.max(t0, t1 - 0.08))
  gain.gain.exponentialRampToValueAtTime(0.0001, t1)

  if (options?.overdrive && typeof ctx.createWaveShaper === 'function') {
    const shaper = ctx.createWaveShaper()
    shaper.curve = makeOverdriveCurve(22)
    src.connect(shaper)
    shaper.connect(filter)
  } else {
    src.connect(filter)
  }

  filter.connect(gain)
  gain.connect(ctx.destination)
  src.start(t0)
  src.stop(t1 + 0.02)
}

function scheduleBodyKnock(ctx: AudioContext, offsetSec: number, peakGain = 0.28): void {
  const t0 = ctx.currentTime + Math.max(0, offsetSec)
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = 'sine'
  osc.frequency.setValueAtTime(165, t0)
  osc.frequency.exponentialRampToValueAtTime(52, t0 + 0.11)
  gain.gain.setValueAtTime(0.001, t0)
  gain.gain.linearRampToValueAtTime(peakGain, t0 + 0.008)
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.13)
  osc.connect(gain)
  gain.connect(ctx.destination)
  osc.start(t0)
  osc.stop(t0 + 0.15)
}

function scheduleHarmonicBell(
  ctx: AudioContext,
  freq: number,
  offsetSec: number,
  durationSec: number,
  peakGain = 0.13,
): void {
  const t0 = ctx.currentTime + Math.max(0, offsetSec)
  const t1 = t0 + durationSec
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = 'sine'
  osc.frequency.setValueAtTime(freq, t0)
  gain.gain.setValueAtTime(0.0001, t0)
  gain.gain.linearRampToValueAtTime(peakGain, t0 + 0.012)
  gain.gain.exponentialRampToValueAtTime(0.0001, t1)
  osc.connect(gain)
  gain.connect(ctx.destination)
  osc.start(t0)
  osc.stop(t1 + 0.02)
}

function strumChordVoicing(
  ctx: AudioContext,
  frets: (number | null)[],
  stepDelaySec: number,
  durationSec: number,
  volume: number,
  options?: { overdrive?: boolean; bright?: boolean },
): void {
  let step = 0
  for (let i = 0; i < Math.min(6, frets.length); i += 1) {
    const fret = frets[i]
    if (fret === null) continue
    const stringNumber = 6 - i
    const freq = fretFrequency(stringNumber, fret)
    if (freq > 0) {
      schedulePluck(ctx, freq, step * stepDelaySec, durationSec, volume, options)
      step += 1
    }
  }
}

export function playGuitarBattleSfx(
  kind: BattleSfxKind,
  muted: boolean,
  faction: GuitarFactionId = 'fingerstyle',
): void {
  if (muted) return
  unlockGuitarAudio()
  const ctx = getBattleAudioCtx()
  if (!ctx) return

  try {
    switch (kind) {
      case 'play_card': {
        // Distinct guitar timbre & chord voicing per faction!
        if (faction === 'electric') {
          // E5 -> A5 crunchy power chord
          strumChordVoicing(ctx, [0, 2, 2, null, null, null], 0.018, 0.55, 0.34, { overdrive: true, bright: true })
          scheduleBodyKnock(ctx, 0, 0.22)
        } else if (faction === 'bass') {
          // Deep groove E2 -> B2 -> E3 slap bass + acoustic wood knock
          scheduleBodyKnock(ctx, 0, 0.3)
          schedulePluck(ctx, fretFrequency(6, 0), 0.01, 0.62, 0.52)
          schedulePluck(ctx, fretFrequency(5, 2), 0.09, 0.55, 0.45)
        } else if (faction === 'ukulele') {
          // Bright sunny high C6/G6 island uke strum
          strumChordVoicing(ctx, [null, null, 5, 4, 3, 5], 0.024, 0.52, 0.38, { bright: true })
        } else if (faction === 'classical') {
          // Warm nylon G-major triad arpeggio
          strumChordVoicing(ctx, [3, null, 0, 0, 0, 3], 0.045, 0.68, 0.36)
        } else if (faction === 'strum_vocal') {
          // Full warm C-major acoustic campfire down-strum
          strumChordVoicing(ctx, [null, 3, 2, 0, 1, 0], 0.025, 0.65, 0.34)
        } else {
          // Fingerstyle sparkling harmonic + Dadd9 fingerpicking
          strumChordVoicing(ctx, [null, null, 0, 2, 3, 0], 0.042, 0.65, 0.38, { bright: true })
          scheduleHarmonicBell(ctx, 1174.66, 0.14, 0.32, 0.09)
        }
        break
      }

      case 'attack': {
        // Percussive soundboard golpe thump + sharp E5 power chord hit
        scheduleBodyKnock(ctx, 0, 0.36)
        strumChordVoicing(ctx, [0, 2, 2, 1, null, null], 0.012, 0.44, 0.36, { overdrive: true, bright: true })
        break
      }

      case 'heal': {
        // Warm ascending Cmaj9 guitar arpeggio + gentle chime
        const freqs = [261.63, 329.63, 392.0, 493.88, 587.33]
        freqs.forEach((f, idx) => {
          schedulePluck(ctx, f, idx * 0.055, 0.62, 0.32, { bright: true })
        })
        scheduleHarmonicBell(ctx, 1046.5, 0.24, 0.4, 0.1)
        break
      }

      case 'shield': {
        // 12th-fret natural guitar harmonic chord (E5 + B5 + G#5)
        schedulePluck(ctx, 329.63, 0, 0.55, 0.3, { bright: true })
        scheduleHarmonicBell(ctx, 659.25, 0.02, 0.38, 0.13)
        scheduleHarmonicBell(ctx, 830.61, 0.07, 0.4, 0.12)
        scheduleHarmonicBell(ctx, 987.77, 0.12, 0.44, 0.13)
        break
      }

      case 'freeze': {
        // Crisp icy crystal harmonics
        scheduleHarmonicBell(ctx, 1318.5, 0, 0.28, 0.12)
        scheduleHarmonicBell(ctx, 1567.98, 0.05, 0.32, 0.11)
        scheduleHarmonicBell(ctx, 1975.53, 0.1, 0.36, 0.1)
        break
      }

      case 'hero_power': {
        // Expressive two-chord guitar flourish
        strumChordVoicing(ctx, [null, 0, 2, 2, 2, 0], 0.02, 0.55, 0.34, {
          overdrive: faction === 'electric',
          bright: true,
        })
        scheduleHarmonicBell(ctx, 880, 0.12, 0.34, 0.12)
        break
      }

      case 'select_target': {
        // Crisp 12th-fret harmonic tap for attacker lock-in
        scheduleBodyKnock(ctx, 0, 0.11)
        scheduleHarmonicBell(ctx, 659.25, 0.006, 0.16, 0.11)
        scheduleHarmonicBell(ctx, 1318.51, 0.026, 0.2, 0.085)
        break
      }

      case 'ko_shatter': {
        // Punchy muted soundboard thump + descending harmonic shatter decay
        scheduleBodyKnock(ctx, 0, 0.42)
        scheduleBodyKnock(ctx, 0.065, 0.24)
        schedulePluck(ctx, fretFrequency(6, 3), 0.01, 0.42, 0.34, { overdrive: true })
        scheduleHarmonicBell(ctx, 987.77, 0.018, 0.19, 0.11)
        scheduleHarmonicBell(ctx, 659.25, 0.08, 0.24, 0.095)
        scheduleHarmonicBell(ctx, 329.63, 0.15, 0.34, 0.08)
        break
      }

      case 'turn_start':
      case 'theme_switch': {
        scheduleBodyKnock(ctx, 0, 0.16)
        schedulePluck(ctx, 440, 0.02, 0.45, 0.26, { bright: true })
        scheduleHarmonicBell(ctx, 880, 0.08, 0.28, 0.08)
        break
      }

      case 'victory': {
        // Triumphant C -> D -> G major acoustic + harmonic fanfare
        strumChordVoicing(ctx, [null, 3, 2, 0, 1, 0], 0.02, 0.5, 0.32, { bright: true })
        setTimeout(() => {
          const c2 = getBattleAudioCtx()
          if (!c2) return
          strumChordVoicing(c2, [null, null, 0, 2, 3, 2], 0.02, 0.5, 0.34, { bright: true })
        }, 160)
        setTimeout(() => {
          const c3 = getBattleAudioCtx()
          if (!c3) return
          strumChordVoicing(c3, [3, 2, 0, 0, 3, 3], 0.024, 0.95, 0.38, { bright: true })
          scheduleHarmonicBell(c3, 1567.98, 0.12, 0.55, 0.13)
        }, 340)
        break
      }

      case 'defeat': {
        // Gentle warm nylon descending Am7 cadence
        const notes = [440, 392.0, 329.63, 261.63, 220.0]
        notes.forEach((f, idx) => {
          schedulePluck(ctx, f, idx * 0.11, 0.72, 0.28)
        })
        break
      }
    }
  } catch {
    // Safe silent fallback
  }
}
