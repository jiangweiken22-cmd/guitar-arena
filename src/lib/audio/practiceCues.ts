/** Short local timer and training cues. The metronome owns its separate clock. */
import { unlockPlaybackAudioSession } from './audioSessionUnlock'
export type PracticeCue = 'start' | 'finish' | 'click' | 'correct' | 'wrong'

type CueDeps = { createContext?: () => AudioContext; complete?: boolean }
export const PRACTICE_CUES_CHANGED = 'tingxian-practice-cues-changed'
const memoryPreferences = new Map<string, boolean>()

let sharedContext: AudioContext | null = null
let sharedFactory: (() => AudioContext) | null = null
let closeTimer: number | null = null
let generation = 0
let scheduledUntil = 0
const pageHidden = () => document.visibilityState === 'hidden'

function preferenceKey(): string {
  try { return `tingxian-practice-cues:${window.localStorage.getItem('tingxian-active-account') ?? 'guest'}` }
  catch { return 'tingxian-practice-cues:guest' }
}

export function practiceCuesEnabled(): boolean {
  const key = preferenceKey()
  if (memoryPreferences.has(key)) return memoryPreferences.get(key)!
  try {
    const saved = window.localStorage.getItem(key)
    return saved !== 'false'
  } catch { return memoryPreferences.get(key) ?? true }
}

function stopCues(): void {
  generation += 1
  if (closeTimer !== null) window.clearTimeout(closeTimer)
  closeTimer = null
  scheduledUntil = 0
  const context = sharedContext
  sharedContext = null
  sharedFactory = null
  if (context && context.state !== 'closed') void context.close().catch(() => undefined)
}

export function setPracticeCuesEnabled(enabled: boolean): void {
  const key = preferenceKey()
  try { window.localStorage.setItem(key, String(enabled)); memoryPreferences.delete(key) }
  catch { memoryPreferences.set(key, enabled) }
  if (!enabled) stopCues()
  window.dispatchEvent(new Event(PRACTICE_CUES_CHANGED))
}

function browserAudioContext(): AudioContext {
  const Constructor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Constructor) throw new Error('audio-unavailable')
  return new Constructor()
}

export async function playPracticeCue(cue: PracticeCue, deps: CueDeps = {}): Promise<void> {
  if (!practiceCuesEnabled() || pageHidden()) return
  unlockPlaybackAudioSession()
  const account = preferenceKey()
  const createContext = deps.createContext ?? browserAudioContext
  let context: AudioContext
  try {
    if (!sharedContext || sharedContext.state === 'closed' || sharedFactory !== createContext) {
      stopCues()
      sharedContext = createContext()
      sharedFactory = createContext
    }
    if (closeTimer !== null) window.clearTimeout(closeTimer)
    closeTimer = null
    context = sharedContext
  }
  catch { return }
  const currentGeneration = generation
  try {
    if (context.state !== 'running') await context.resume()
    if (currentGeneration !== generation || sharedContext !== context || account !== preferenceKey() || !practiceCuesEnabled() || pageHidden()) {
      if (sharedContext === context) stopCues()
      return
    }
    const patterns: Record<PracticeCue, number[]> = {
      start: [523.25, 659.25], finish: [659.25, 783.99, 1046.5],
      click: [740], correct: [659.25, 880], wrong: [261.63, 220],
    }
    const notes = deps.complete ? [...patterns[cue], ...patterns.finish] : patterns[cue]
    const spacing = cue === 'click' ? 0.025 : 0.085
    const duration = cue === 'click' ? 0.035 : 0.11
    const start = context.currentTime + 0.01
    notes.forEach((frequency, index) => {
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      const at = start + index * spacing
      oscillator.type = 'sine'
      oscillator.frequency.setValueAtTime(frequency, at)
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime(cue === 'click' ? 0.025 : 0.075, at + 0.012)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + duration)
      oscillator.connect(gain)
      gain.connect(context.destination)
      oscillator.start(at)
      oscillator.stop(at + duration + 0.01)
    })
    scheduledUntil = Math.max(scheduledUntil, start + (notes.length - 1) * spacing + duration + 0.01)
    if (closeTimer !== null) window.clearTimeout(closeTimer)
    closeTimer = window.setTimeout(() => {
      if (sharedContext !== context) return
      sharedContext = null
      sharedFactory = null
      closeTimer = null
      void context.close().catch(() => undefined)
    }, (scheduledUntil - context.currentTime + 0.08) * 1000)
  } catch {
    if (sharedContext === context) {
      sharedContext = null
      sharedFactory = null
    }
    await context.close().catch(() => undefined)
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (pageHidden()) stopCues()
  })
  window.addEventListener('storage', () => { if (!practiceCuesEnabled()) stopCues() })
}
