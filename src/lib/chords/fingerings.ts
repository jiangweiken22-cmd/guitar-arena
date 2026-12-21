export type GuitarString = 1 | 2 | 3 | 4 | 5 | 6
export type FrettingFinger = 1 | 2 | 3 | 4

export type ChordPosition = {
  /** Six-line TAB order is always low E (6) through high e (1). */
  string: GuitarString
  /** `null` means mute this string; zero means an open string. */
  fret: number | null
  finger?: FrettingFinger
}

export type ChordBarre = {
  finger: 1
  fret: number
  fromString: GuitarString
  toString: GuitarString
}

export type ChordDifficulty = {
  barres: number
  fretSpan: number
  openStrings: number
}

export type ChordStrumSuggestion = {
  direction: 'down'
  fromString: GuitarString
  toString: GuitarString
  instruction: string
}

export type ChordFingeringCandidate = {
  id: string
  positions: ChordPosition[]
  barres: ChordBarre[]
  difficulty: ChordDifficulty
  fingerGuide: string
  strum: ChordStrumSuggestion
  rank: number
}

export type ChordFingeringResult =
  | {
      status: 'found'
      chordName: string
      tuning: 'standard'
      candidates: ChordFingeringCandidate[]
    }
  | {
      status: 'missing'
      requestedChord: string
      tuning: 'standard'
      message: string
    }

type ShapeSeed = {
  id: string
  positions: ChordPosition[]
  barres?: ChordBarre[]
  fromString: GuitarString
}

const FINGER_NAMES: Record<FrettingFinger, string> = {
  1: '食指',
  2: '中指',
  3: '无名指',
  4: '小指',
}

const position = (string: GuitarString, fret: number | null, finger?: FrettingFinger): ChordPosition => ({
  string,
  fret,
  ...(finger ? { finger } : {}),
})

// ponytail: a reviewed starter library is safer than generating unverified guitar shapes.
const SHAPES: Record<string, ShapeSeed[]> = {
  C: [{
    id: 'C-open', fromString: 5,
    positions: [position(6, null), position(5, 3, 3), position(4, 2, 2), position(3, 0), position(2, 1, 1), position(1, 0)],
  }],
  G: [{
    id: 'G-open', fromString: 6,
    positions: [position(6, 3, 3), position(5, 2, 2), position(4, 0), position(3, 0), position(2, 0), position(1, 3, 4)],
  }],
  D: [{
    id: 'D-open', fromString: 4,
    positions: [position(6, null), position(5, null), position(4, 0), position(3, 2, 1), position(2, 3, 3), position(1, 2, 2)],
  }],
  Am: [{
    id: 'Am-open', fromString: 5,
    positions: [position(6, null), position(5, 0), position(4, 2, 2), position(3, 2, 3), position(2, 1, 1), position(1, 0)],
  }],
  Em: [{
    id: 'Em-open', fromString: 6,
    positions: [position(6, 0), position(5, 2, 2), position(4, 2, 3), position(3, 0), position(2, 0), position(1, 0)],
  }],
  E: [{
    id: 'E-open', fromString: 6,
    positions: [position(6, 0), position(5, 2, 2), position(4, 2, 3), position(3, 1, 1), position(2, 0), position(1, 0)],
  }],
  A: [{
    id: 'A-open', fromString: 5,
    positions: [position(6, null), position(5, 0), position(4, 2, 1), position(3, 2, 2), position(2, 2, 3), position(1, 0)],
  }],
  Dm: [{
    id: 'Dm-open', fromString: 4,
    positions: [position(6, null), position(5, null), position(4, 0), position(3, 2, 2), position(2, 3, 3), position(1, 1, 1)],
  }],
  F: [{
    id: 'F-barre', fromString: 6,
    barres: [{ finger: 1, fret: 1, fromString: 6, toString: 1 }],
    positions: [position(6, 1, 1), position(5, 3, 3), position(4, 3, 4), position(3, 2, 2), position(2, 1, 1), position(1, 1, 1)],
  }],
}

/** The only chords backed by the bundled reviewed standard-tuning library. */
export const COMMON_CHORD_NAMES = Object.freeze(Object.keys(SHAPES))

/**
 * Gets reviewed standard-tuning chord shapes for a learner-facing TAB/chord diagram.
 * Missing names deliberately return a message instead of a guessed fingering.
 */
export function findChordFingerings(chordName: string): ChordFingeringResult {
  const requestedChord = chordName.trim()
  const canonicalChord = canonicalChordName(requestedChord)
  const shapes = canonicalChord ? SHAPES[canonicalChord] : undefined

  if (!canonicalChord || !shapes) {
    return {
      status: 'missing',
      requestedChord,
      tuning: 'standard',
      message: requestedChord
        ? `暂未收录 ${requestedChord} 的标准调弦指法，请手动补充后再练习。`
        : '未提供和弦名称，无法推荐指法。',
    }
  }

  const candidates = shapes
    .map(toCandidate)
    .sort(compareDifficulty)
    .map((candidate, index) => ({ ...candidate, rank: index + 1 }))

  return { status: 'found', chordName: canonicalChord, tuning: 'standard', candidates }
}

function canonicalChordName(chordName: string): string | undefined {
  const match = /^([A-Ga-g])([mM]?)$/.exec(chordName)
  if (!match) return undefined
  const name = `${match[1].toUpperCase()}${match[2] === 'm' ? 'm' : ''}`
  return name in SHAPES ? name : undefined
}

function toCandidate(shape: ShapeSeed): ChordFingeringCandidate {
  const barres = shape.barres ? shape.barres.map((barre) => ({ ...barre })) : []
  const positions = shape.positions.map((entry) => ({ ...entry }))
  const difficulty = getDifficulty(positions, barres)
  const strum = makeStrumSuggestion(shape.fromString)
  return {
    id: shape.id,
    positions,
    barres,
    difficulty,
    fingerGuide: makeFingerGuide(positions, barres),
    strum,
    rank: 0,
  }
}

function getDifficulty(positions: ChordPosition[], barres: ChordBarre[]): ChordDifficulty {
  const fretted = positions.flatMap(({ fret }) => fret && fret > 0 ? [fret] : [])
  return {
    barres: barres.length,
    fretSpan: fretted.length ? Math.max(...fretted) - Math.min(...fretted) : 0,
    openStrings: positions.filter(({ fret }) => fret === 0).length,
  }
}

function makeStrumSuggestion(fromString: GuitarString): ChordStrumSuggestion {
  return {
    direction: 'down',
    fromString,
    toString: 1,
    instruction: `建议从第 ${fromString} 弦向第 1 弦下扫，避开标记为 × 的弦。`,
  }
}

function makeFingerGuide(positions: ChordPosition[], barres: ChordBarre[]): string {
  const barreGuide = barres.map((barre) => `${FINGER_NAMES[barre.finger]}横按第 ${barre.fromString} 弦至第 ${barre.toString} 弦 ${barre.fret} 品`)
  const barredFingerAndFret = new Set(barres.map((barre) => `${barre.finger}:${barre.fret}`))
  const fingers = ([1, 2, 3, 4] as const).flatMap((finger) => positions
    .filter((entry) => entry.finger === finger && entry.fret !== null && entry.fret > 0 && !barredFingerAndFret.has(`${finger}:${entry.fret}`))
    .map((entry) => `${FINGER_NAMES[finger]}按第 ${entry.string} 弦 ${entry.fret} 品`))
  return [...barreGuide, ...fingers].join('；')
}

function compareDifficulty(left: ChordFingeringCandidate, right: ChordFingeringCandidate): number {
  return left.difficulty.barres - right.difficulty.barres
    || left.difficulty.fretSpan - right.difficulty.fretSpan
    || right.difficulty.openStrings - left.difficulty.openStrings
    || left.id.localeCompare(right.id)
}
