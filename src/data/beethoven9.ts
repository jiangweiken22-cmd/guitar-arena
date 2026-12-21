import type { TargetEvent } from '../lib/audio/audio'

type TabAttack = readonly [string: number, fret: number]
type TabBar = readonly (readonly TabAttack[])[]

const OPEN_STRING_HZ = [329.63, 246.94, 196, 146.83, 110, 82.41]
const EIGHTH_NOTE_MS = 250

/**
 * Manually transcribed from the bundled 17-bar standard-tuning tab.  Each
 * inner array is one audible attack; simultaneous tab notes remain one event.
 */
const TAB_BARS: readonly TabBar[] = [
  [[[1, 0], [5, 3]], [[3, 0]], [[1, 0]], [[3, 0]], [[1, 1]], [[3, 0]], [[1, 3]], [[3, 0]]],
  [[[1, 3], [5, 2]], [[3, 0]], [[1, 1]], [[3, 0]], [[1, 0]], [[3, 0]], [[2, 3]], [[3, 0]]],
  [[[2, 1], [5, 0]], [[3, 0]], [[2, 1]], [[3, 0]], [[2, 3]], [[3, 0]], [[1, 0]], [[3, 0]]],
  [[[1, 0], [6, 3]], [[4, 0]], [[3, 0]], [[2, 3]], [[2, 3]], [[4, 0]], [[3, 0]], [[4, 0]]],
  [[[1, 0], [5, 3]], [[3, 0]], [[1, 0]], [[3, 0]], [[1, 1]], [[3, 0]], [[1, 3]], [[3, 0]]],
  [[[1, 3], [5, 2]], [[3, 0]], [[1, 1]], [[3, 0]], [[1, 0]], [[3, 0]], [[2, 3]], [[3, 0]]],
  [[[2, 1], [5, 0]], [[3, 0]], [[2, 1]], [[3, 0]], [[2, 3]], [[3, 0]], [[1, 0]], [[3, 0]]],
  [[[2, 3], [6, 3]], [[4, 0]], [[3, 0]], [[2, 1]], [[2, 1]], [[5, 3]], [[4, 2]], [[3, 0]]],
  [[[6, 3], [2, 3]], [[3, 0]], [[2, 3]], [[3, 0]], [[1, 0]], [[3, 0]], [[2, 1]], [[3, 0]]],
  [[[6, 3], [2, 3]], [[3, 0]], [[1, 0]], [[1, 1]], [[1, 0]], [[3, 0]], [[2, 1]], [[3, 0]]],
  [[[6, 3], [2, 3]], [[3, 0]], [[1, 0]], [[1, 1]], [[1, 0]], [[3, 0]], [[2, 3]], [[3, 0]]],
  [[[5, 3], [2, 1]], [[3, 0]], [[2, 3]], [[3, 0]], [[6, 3], [3, 0]], [[3, 0]], [[4, 0]], [[3, 0]]],
  [[[5, 3], [1, 0]], [[3, 0]], [[1, 0]], [[3, 0]], [[1, 1]], [[3, 0]], [[1, 3]], [[3, 0]]],
  [[[5, 2], [1, 3]], [[3, 0]], [[1, 1]], [[3, 0]], [[1, 0]], [[3, 0]], [[2, 3]], [[3, 0]]],
  [[[4, 0], [2, 1]], [[3, 0]], [[2, 1]], [[3, 0]], [[2, 3]], [[3, 0]], [[1, 0]], [[3, 0]]],
  [[[6, 3], [2, 3]], [[3, 0]], [[2, 1]], [[3, 0]], [[5, 3], [2, 1]], [[3, 0]], [[4, 2]], [[3, 0]]],
  [[[1, 0], [2, 1], [3, 0], [4, 2], [5, 3], [6, 3]]],
]

export const BEETHOVEN_9_MEASURES = TAB_BARS.length

export const BEETHOVEN_9_TARGETS: TargetEvent[] = TAB_BARS.flatMap((bar, barIndex) => bar.map((attack, slotIndex) => {
  const scoredAttack = attack.reduce((lowest, candidate) => tabFrequency(...candidate) < tabFrequency(...lowest) ? candidate : lowest)
  const isChord = attack.length > 1
  return {
    id: `beethoven-9-m${barIndex + 1}-s${slotIndex + 1}`,
    onsetMs: (barIndex * 8 + slotIndex) * EIGHTH_NOTE_MS,
    kind: isChord ? 'chord' : 'note',
    // The analyser is monophonic, so chord scoring uses its lowest bass/root note.
    expectedFrequenciesHz: [tabFrequency(...scoredAttack)],
    bar: barIndex + 1,
    beat: 1 + slotIndex / 2,
    string: scoredAttack[0],
    fret: scoredAttack[1],
    fingering: isChord ? `先单独拨第 ${scoredAttack[0]} 弦低音，再合奏标记和弦` : `右手拨第 ${scoredAttack[0]} 弦`,
  }
}))

export function tabFrequency(string: number, fret: number): number {
  const open = OPEN_STRING_HZ[string - 1]
  if (!open || !Number.isInteger(fret) || fret < 0) throw new Error('无效的六线谱弦品')
  return open * 2 ** (fret / 12)
}
