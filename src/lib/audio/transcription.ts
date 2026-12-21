import {
  classifyTargetEventEvidence,
  type EvidenceClassification,
  type PitchEvidence,
  type TargetEvent,
} from './audio'

/** Local recording input. Audio bytes remain with the caller/provider and are never stored in the report. */
export interface RecordingInput {
  audio: ArrayBuffer
  mimeType: string
  durationMs: number
  inputHash: string
}

export interface TranscriptionEvent {
  id: string
  onsetMs: number
  durationMs: number
  frequenciesHz: number[]
  confidence: number
  pitchBendCents?: number
}

export interface TranscriptionAnalysis {
  events: TranscriptionEvent[]
}

/** Adapter boundary for an optional local/Web Worker transcription model. */
export interface TranscriptionProvider {
  id: string
  modelVersion?: string
  analyze(input: RecordingInput): Promise<TranscriptionAnalysis>
}

/** Reviewable post-practice evidence; it deliberately makes no string, fret, or strum claim. */
export interface PerformanceEvidence {
  source: 'post-practice'
  providerId: string
  modelVersion?: string
  inputHash: string
  events: TranscriptionEvent[]
}

export interface TranscriptionTargetResult {
  targetId: string
  evidenceId?: string
  classification: EvidenceClassification
  timingErrorMs: number | null
  evidenceScope: 'pitch-content'
}

export interface TranscriptionAlignment {
  source: 'post-practice'
  providerId: string
  modelVersion?: string
  inputHash: string
  targetResults: TranscriptionTargetResult[]
  unmatchedEventIds: string[]
}

const EARLY_ALIGNMENT_MS = 120
const LATE_ALIGNMENT_MS = 350

/** Runs an optional local model and snapshots only its reviewable note evidence. */
export async function runOfflineTranscription(
  provider: TranscriptionProvider,
  input: RecordingInput,
): Promise<PerformanceEvidence> {
  const analysis = await provider.analyze(input)
  return {
    source: 'post-practice',
    providerId: provider.id,
    modelVersion: provider.modelVersion,
    inputHash: input.inputHash,
    events: analysis.events.map(copyEvent),
  }
}

/**
 * Assigns each detected attack to its nearest viable score target, then
 * classifies pitch content. This prevents an early/later same-pitch attack
 * from becoming proof for a different beat.
 */
export function alignTranscriptionEvidence(targets: TargetEvent[], evidence: PerformanceEvidence): TranscriptionAlignment {
  const selected = new Map<number, TranscriptionEvent>()
  const unmatched = new Set(evidence.events.map((event) => event.id))

  for (const event of evidence.events) {
    const targetIndex = nearestViableTargetIndex(targets, event.onsetMs)
    if (targetIndex < 0) continue
    const previous = selected.get(targetIndex)
    if (!previous || distanceTo(targets[targetIndex], event) < distanceTo(targets[targetIndex], previous)) {
      if (previous) unmatched.add(previous.id)
      selected.set(targetIndex, event)
      unmatched.delete(event.id)
    }
  }

  return {
    source: evidence.source,
    providerId: evidence.providerId,
    modelVersion: evidence.modelVersion,
    inputHash: evidence.inputHash,
    targetResults: targets.map((target, index) => targetResult(target, selected.get(index))),
    unmatchedEventIds: [...unmatched],
  }
}

function copyEvent(event: TranscriptionEvent): TranscriptionEvent {
  return { ...event, frequenciesHz: [...event.frequenciesHz] }
}

function nearestViableTargetIndex(targets: TargetEvent[], onsetMs: number): number {
  let closestIndex = -1
  let closestDistance = Infinity
  for (let index = 0; index < targets.length; index += 1) {
    const offsetMs = onsetMs - targets[index].onsetMs
    if (offsetMs < -EARLY_ALIGNMENT_MS || offsetMs > LATE_ALIGNMENT_MS) continue
    const distance = Math.abs(offsetMs)
    if (distance < closestDistance) {
      closestDistance = distance
      closestIndex = index
    }
  }
  return closestIndex
}

function distanceTo(target: TargetEvent, event: TranscriptionEvent): number {
  return Math.abs(target.onsetMs - event.onsetMs)
}

function targetResult(target: TargetEvent, event?: TranscriptionEvent): TranscriptionTargetResult {
  const result = classifyTargetEventEvidence(target, event && toPitchEvidence(event))
  return {
    targetId: target.id,
    evidenceId: event?.id,
    classification: result.classification,
    timingErrorMs: result.timingErrorMs,
    evidenceScope: 'pitch-content',
  }
}

function toPitchEvidence(event: TranscriptionEvent): PitchEvidence {
  return {
    onsetMs: event.onsetMs,
    frequenciesHz: event.frequenciesHz,
    confidence: event.confidence,
    rmsDb: 0,
  }
}
