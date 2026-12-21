/** Pure evidence types and helpers shared by uploaded-video analysis. */

export type TargetEventKind = 'note' | 'chord' | 'strum'

export interface TargetEvent {
  id: string
  onsetMs: number
  kind: TargetEventKind
  expectedFrequenciesHz: number[]
  /** Optional score metadata used only for human-readable review feedback. */
  bar?: number
  beat?: number
  string?: number
  fret?: number
  fingering?: string
}

export interface PitchEvidence {
  onsetMs: number
  frequenciesHz: number[]
  confidence: number
  rmsDb: number
}

export type EvidenceClassification = 'correct' | 'wrong-note' | 'missed' | 'unclear'

export interface EvidenceClassificationResult {
  targetId: string
  classification: EvidenceClassification
  timingErrorMs: number | null
  matchedFrequenciesHz: number[]
  missingFrequenciesHz: number[]
  extraFrequenciesHz: number[]
  confidence: number
}

export interface EvidenceClassificationOptions {
  /** Maximum pitch distance from a target tone in cents. */
  toleranceCents?: number
  /** Evidence below this confidence is not used to make a musical claim. */
  minimumConfidence?: number
}

const DEFAULT_TOLERANCE_CENTS = 50
const DEFAULT_MINIMUM_CONFIDENCE = 0.5
// Quiet decoded guitar video frames commonly sit around -40 dBFS.
const QUIET_RMS_DB = -44
const CLIPPING_RATIO = 0.05
const PITCH_CHANGE_CENTS = 55
const REPLUCK_PEAK_RISE = 0.12

export interface NoteOnsetInput {
  rmsDb: number
  peak: number
  clippingRatio: number
  frequencyHz: number | null
  previousRmsDb: number
  previousPeak: number
  previousFrequencyHz: number | null
}

/** Detects a new note attack without treating small sustained-signal changes as a re-pluck. */
export function detectNoteOnset(input: NoteOnsetInput): boolean {
  const { rmsDb, peak, clippingRatio, frequencyHz, previousRmsDb, previousPeak, previousFrequencyHz } = input
  if (rmsDb < QUIET_RMS_DB || clippingRatio >= CLIPPING_RATIO || !isPositiveFrequency(frequencyHz)) return false

  const pitchChanged = !isPositiveFrequency(previousFrequencyHz)
    || Math.abs(1200 * Math.log2(frequencyHz / previousFrequencyHz)) > PITCH_CHANGE_CENTS
  const rmsRisen = previousRmsDb <= QUIET_RMS_DB || rmsDb - previousRmsDb > 3
  // A fresh pluck often has the same pitch and only a modest RMS increase, but a clear new peak.
  const replucked = peak - previousPeak >= REPLUCK_PEAK_RISE

  return rmsRisen || pitchChanged || replucked
}

/** Classifies one target event against one extracted evidence frame. */
export function classifyTargetEventEvidence(
  target: TargetEvent,
  evidence?: PitchEvidence,
  options: EvidenceClassificationOptions = {},
): EvidenceClassificationResult {
  const toleranceCents = options.toleranceCents ?? DEFAULT_TOLERANCE_CENTS
  const minimumConfidence = options.minimumConfidence ?? DEFAULT_MINIMUM_CONFIDENCE
  const expected = finitePositive(target.expectedFrequenciesHz)
  const observed = finitePositive(evidence?.frequenciesHz ?? [])
  const confidence = evidence?.confidence ?? 0
  const timingErrorMs = evidence ? evidence.onsetMs - target.onsetMs : null

  if (!evidence) {
    return {
      targetId: target.id,
      classification: 'missed',
      timingErrorMs: null,
      matchedFrequenciesHz: [],
      missingFrequenciesHz: expected,
      extraFrequenciesHz: [],
      confidence: 0,
    }
  }
  if (confidence < minimumConfidence || observed.length === 0) {
    return {
      targetId: target.id,
      classification: 'unclear',
      timingErrorMs,
      matchedFrequenciesHz: [],
      missingFrequenciesHz: expected,
      extraFrequenciesHz: observed,
      confidence,
    }
  }

  const matches = matchFrequencies(expected, observed, toleranceCents)
  const classification: EvidenceClassification =
    matches.missing.length === 0 && matches.extra.length === 0 ? 'correct' : 'wrong-note'

  return {
    targetId: target.id,
    classification,
    timingErrorMs,
    matchedFrequenciesHz: matches.matched,
    missingFrequenciesHz: matches.missing,
    extraFrequenciesHz: matches.extra,
    confidence,
  }
}

interface FrequencyMatches {
  matched: number[]
  missing: number[]
  extra: number[]
}

function matchFrequencies(expected: number[], observed: number[], toleranceCents: number): FrequencyMatches {
  const observedToExpected = new Map<number, number>()
  const assign = (expectedIndex: number, visited: Set<number>): boolean => {
    const candidates = observed
      .map((frequency, index) => ({ index, distance: centsBetween(expected[expectedIndex], frequency) }))
      .filter(({ distance }) => distance <= toleranceCents)
      .sort((left, right) => left.distance - right.distance)
    for (const { index } of candidates) {
      if (visited.has(index)) continue
      visited.add(index)
      const previousExpectedIndex = observedToExpected.get(index)
      if (previousExpectedIndex === undefined || assign(previousExpectedIndex, visited)) {
        observedToExpected.set(index, expectedIndex)
        return true
      }
    }
    return false
  }

  for (let index = 0; index < expected.length; index += 1) assign(index, new Set())
  const matchedIndexes = new Set(observedToExpected.values())
  const usedObservedIndexes = new Set(observedToExpected.keys())

  return {
    matched: expected.filter((_, index) => matchedIndexes.has(index)),
    missing: expected.filter((_, index) => !matchedIndexes.has(index)),
    extra: observed.filter((_, index) => !usedObservedIndexes.has(index)),
  }
}

function centsBetween(firstHz: number, secondHz: number): number {
  return Math.abs(1200 * Math.log2(secondHz / firstHz))
}

function finitePositive(values: number[]): number[] {
  return values.filter((value) => Number.isFinite(value) && value > 0)
}

function isPositiveFrequency(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0
}

export type FollowerMovement = 'advance' | 'skip' | 'repeat' | 'hold'

export interface FollowerResult extends EvidenceClassificationResult {
  movement: FollowerMovement
  skippedTargetIds: string[]
  targetIndex: number
}
