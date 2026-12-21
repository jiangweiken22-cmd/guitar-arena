import { describe, expect, it } from 'vitest'

import {
  buildPracticeEvidenceReport,
  type RealtimeTargetEvidenceInput,
} from './practice-evidence-report'
import type { PerformanceEvidence, TranscriptionAlignment } from './transcription'

describe('practice evidence report', () => {
  it('persists real-time and post-practice pitch evidence separately without carrying unsupported guitar claims', () => {
    const realTime: RealtimeTargetEvidenceInput[] = [{
      targetId: 'n1', classification: 'correct', timingErrorMs: 12, confidence: .84,
      string: 1, fret: 3, chord: 'A', strumDirection: 'down',
    } as never]
    const evidence: PerformanceEvidence = {
      source: 'post-practice', providerId: 'local-basic-pitch', modelVersion: 'test-1', inputHash: 'sha256:recording',
      events: [{
        id: 'attack-1', onsetMs: 12, durationMs: 180, frequenciesHz: [440], confidence: .93, pitchBendCents: 2,
        string: 1, frets: [3], chord: 'A', strumDirection: 'down',
      } as never],
    }
    const alignment: TranscriptionAlignment = {
      source: 'post-practice', providerId: 'local-basic-pitch', modelVersion: 'test-1', inputHash: 'sha256:recording',
      targetResults: [{ targetId: 'n1', evidenceId: 'attack-1', classification: 'correct', timingErrorMs: 12, evidenceScope: 'pitch-content' }],
      unmatchedEventIds: [],
    }

    const report = buildPracticeEvidenceReport({ realTime, postPractice: { evidence, alignment } })

    expect(JSON.parse(JSON.stringify(report))).toEqual({
      schemaVersion: 1,
      realTime: {
        source: 'real-time', scope: 'single-note-pitch',
        targetResults: [{ targetId: 'n1', classification: 'correct', timingErrorMs: 12, confidence: .84 }],
      },
      postPractice: {
        source: 'post-practice', scope: 'pitch-content', providerId: 'local-basic-pitch', modelVersion: 'test-1', inputHash: 'sha256:recording',
        events: [{ id: 'attack-1', onsetMs: 12, durationMs: 180, frequenciesHz: [440], confidence: .93, pitchBendCents: 2 }],
        targetResults: [{ targetId: 'n1', evidenceId: 'attack-1', classification: 'correct', timingErrorMs: 12 }],
        unmatchedEventIds: [],
      },
      limitations: ['string-and-fret-unverified', 'chord-and-strum-unverified'],
    })
  })

  it('keeps an independently persistable real-time snapshot when no local model result exists', () => {
    expect(buildPracticeEvidenceReport({ realTime: [] })).toEqual({
      schemaVersion: 1,
      realTime: { source: 'real-time', scope: 'single-note-pitch', targetResults: [] },
      limitations: ['string-and-fret-unverified', 'chord-and-strum-unverified'],
    })
  })
})
