import { describe, expect, it } from 'vitest'

import {
  alignTranscriptionEvidence,
  runOfflineTranscription,
  type RecordingInput,
  type TranscriptionProvider,
} from './transcription'
import type { TargetEvent } from './audio'

const target = (id: string, onsetMs: number, expectedHz: number): TargetEvent => ({
  id,
  onsetMs,
  kind: 'note',
  expectedFrequenciesHz: [expectedHz],
})

const recording: RecordingInput = {
  audio: new ArrayBuffer(8),
  mimeType: 'audio/webm',
  durationMs: 1_000,
  inputHash: 'sha256:practice-recording',
}

describe('offline transcription evidence', () => {
  it('attaches provider, model version and input hash to local post-practice results', async () => {
    const events = [{
      id: 'p1',
      onsetMs: 20,
      durationMs: 250,
      frequenciesHz: [440],
      confidence: .92,
      pitchBendCents: 3,
    }]
    const provider: TranscriptionProvider = {
      id: 'local-basic-pitch',
      modelVersion: 'test-model-1',
      analyze: async () => ({ events }),
    }

    const result = await runOfflineTranscription(provider, recording)

    expect(result).toMatchObject({
      source: 'post-practice',
      providerId: 'local-basic-pitch',
      modelVersion: 'test-model-1',
      inputHash: recording.inputHash,
      events,
    })
    expect(result.events).not.toBe(events)
    expect(result.events[0].frequenciesHz).not.toBe(events[0].frequenciesHz)
  })

  it('aligns post-practice pitch evidence to targets while preserving its provenance', () => {
    const result = alignTranscriptionEvidence([
      target('n1', 0, 440),
      target('n2', 500, 493.88),
    ], {
      source: 'post-practice',
      providerId: 'local-basic-pitch',
      modelVersion: 'test-model-1',
      inputHash: recording.inputHash,
      events: [
        { id: 'p1', onsetMs: 20, durationMs: 250, frequenciesHz: [440], confidence: .92 },
        { id: 'p2', onsetMs: 515, durationMs: 250, frequenciesHz: [493.88], confidence: .88 },
      ],
    })

    expect(result).toMatchObject({
      source: 'post-practice',
      providerId: 'local-basic-pitch',
      modelVersion: 'test-model-1',
      inputHash: recording.inputHash,
      unmatchedEventIds: [],
    })
    expect(result.targetResults).toEqual([
      expect.objectContaining({ targetId: 'n1', evidenceId: 'p1', classification: 'correct', timingErrorMs: 20, evidenceScope: 'pitch-content' }),
      expect.objectContaining({ targetId: 'n2', evidenceId: 'p2', classification: 'correct', timingErrorMs: 15, evidenceScope: 'pitch-content' }),
    ])
  })

  it('does not use an early matching pitch as proof of a future target', () => {
    const result = alignTranscriptionEvidence([
      target('n1', 0, 493.88),
      target('n2', 500, 440),
    ], {
      source: 'post-practice',
      providerId: 'local-basic-pitch',
      inputHash: recording.inputHash,
      events: [{ id: 'p1', onsetMs: 0, durationMs: 200, frequenciesHz: [440], confidence: .9 }],
    })

    expect(result.targetResults).toEqual([
      expect.objectContaining({ targetId: 'n1', evidenceId: 'p1', classification: 'wrong-note' }),
      expect.objectContaining({ targetId: 'n2', evidenceId: undefined, classification: 'missed' }),
    ])
  })

  it('marks a target missed instead of consuming a later event meant for the next beat', () => {
    const result = alignTranscriptionEvidence([
      target('n1', 0, 440),
      target('n2', 500, 493.88),
    ], {
      source: 'post-practice',
      providerId: 'local-basic-pitch',
      inputHash: recording.inputHash,
      events: [{ id: 'p2', onsetMs: 500, durationMs: 200, frequenciesHz: [493.88], confidence: .9 }],
    })

    expect(result.targetResults).toEqual([
      expect.objectContaining({ targetId: 'n1', classification: 'missed' }),
      expect.objectContaining({ targetId: 'n2', evidenceId: 'p2', classification: 'correct' }),
    ])
  })
})
