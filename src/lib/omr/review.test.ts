import { describe, expect, it } from 'vitest'

import { applyScoreDraftReviewEdit } from './review'

describe('score draft review edits', () => {
  it('records a validated per-event correction without guessing missing TAB data', () => {
    const result = applyScoreDraftReviewEdit({
      schemaVersion: 2,
      title: '校对练习',
      tuning: 'standard',
      notation: 'tab',
      events: [{
        id: 'n1', bar: 1, beat: 1, durationBeats: 1, kind: 'note',
        strings: [1], frets: [2], confidence: .62, reviewState: 'needs-review',
      }],
      provenance: { providerId: 'test', inputHash: 'sha256:test' },
      warnings: [],
    }, 'n1', {
      bar: 2,
      strings: [2],
      frets: [3],
      reviewState: 'confirmed',
    }, '2026-08-23T10:00:00.000Z')

    expect(result).toEqual({
      ok: true,
      draft: expect.objectContaining({ events: [expect.objectContaining({ bar: 2, strings: [2], frets: [3], reviewState: 'confirmed' })] }),
      entry: expect.objectContaining({
        eventId: 'n1', changedAt: '2026-08-23T10:00:00.000Z',
        before: expect.objectContaining({ bar: 1, reviewState: 'needs-review' }),
        after: expect.objectContaining({ bar: 2, strings: [2], frets: [3], reviewState: 'confirmed' }),
      }),
    })
  })

  it('rejects an invalid correction rather than repairing it silently', () => {
    const result = applyScoreDraftReviewEdit({
      title: '校对练习', tuning: 'standard', events: [{ id: 'n1', bar: 1, beat: 1, kind: 'note', strings: [1], frets: [2], confidence: .9 }],
    }, 'n1', { strings: [1, 2], frets: [3] })

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/弦品位置/) })
  })
})
