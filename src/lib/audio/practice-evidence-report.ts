import type { EvidenceClassification } from './audio'
import type {
  PerformanceEvidence,
  TranscriptionAlignment,
} from './transcription'

export interface RealtimeTargetEvidenceInput {
  targetId: string
  classification: EvidenceClassification
  timingErrorMs: number | null
  confidence: number
}

export interface PersistedRealtimeEvidence {
  source: 'real-time'
  /** The real-time follower currently establishes individual note pitch only. */
  scope: 'single-note-pitch'
  targetResults: RealtimeTargetEvidenceInput[]
}

export interface PersistedPostPracticeEvent {
  id: string
  onsetMs: number
  durationMs: number
  frequenciesHz: number[]
  confidence: number
  pitchBendCents?: number
}

export interface PersistedPostPracticeEvidence {
  source: 'post-practice'
  /** A transcription may support pitch-content review, never guitar technique claims. */
  scope: 'pitch-content'
  providerId: string
  modelVersion?: string
  inputHash: string
  events: PersistedPostPracticeEvent[]
  targetResults: Array<{
    targetId: string
    evidenceId?: string
    classification: EvidenceClassification
    timingErrorMs: number | null
  }>
  unmatchedEventIds: string[]
}

/** A compact IndexedDB/JSON-ready audit trail for a completed practice session. */
export interface PracticeEvidenceReport {
  schemaVersion: 1
  realTime: PersistedRealtimeEvidence
  postPractice?: PersistedPostPracticeEvidence
  /** Explicit product limits so callers cannot use this report to unlock unsupported techniques. */
  limitations: ['string-and-fret-unverified', 'chord-and-strum-unverified']
}

export interface BuildPracticeEvidenceReportInput {
  realTime: RealtimeTargetEvidenceInput[]
  postPractice?: {
    evidence: PerformanceEvidence
    alignment: TranscriptionAlignment
  }
}

/**
 * Creates a deliberately narrow evidence snapshot.  It never keeps an audio
 * blob or any string/fret/chord/strum field, even if a provider adds one.
 */
export function buildPracticeEvidenceReport(input: BuildPracticeEvidenceReportInput): PracticeEvidenceReport {
  return {
    schemaVersion: 1,
    realTime: {
      source: 'real-time',
      scope: 'single-note-pitch',
      targetResults: input.realTime.map(copyRealtimeResult),
    },
    ...(input.postPractice ? { postPractice: copyPostPractice(input.postPractice.evidence, input.postPractice.alignment) } : {}),
    limitations: ['string-and-fret-unverified', 'chord-and-strum-unverified'],
  }
}

function copyRealtimeResult(result: RealtimeTargetEvidenceInput): RealtimeTargetEvidenceInput {
  return {
    targetId: result.targetId,
    classification: result.classification,
    timingErrorMs: result.timingErrorMs,
    confidence: result.confidence,
  }
}

function copyPostPractice(evidence: PerformanceEvidence, alignment: TranscriptionAlignment): PersistedPostPracticeEvidence {
  return {
    source: 'post-practice',
    scope: 'pitch-content',
    providerId: evidence.providerId,
    ...(evidence.modelVersion === undefined ? {} : { modelVersion: evidence.modelVersion }),
    inputHash: evidence.inputHash,
    events: evidence.events.map((event) => ({
      id: event.id,
      onsetMs: event.onsetMs,
      durationMs: event.durationMs,
      frequenciesHz: [...event.frequenciesHz],
      confidence: event.confidence,
      ...(event.pitchBendCents === undefined ? {} : { pitchBendCents: event.pitchBendCents }),
    })),
    targetResults: alignment.targetResults.map((result) => ({
      targetId: result.targetId,
      ...(result.evidenceId === undefined ? {} : { evidenceId: result.evidenceId }),
      classification: result.classification,
      timingErrorMs: result.timingErrorMs,
    })),
    unmatchedEventIds: [...alignment.unmatchedEventIds],
  }
}
