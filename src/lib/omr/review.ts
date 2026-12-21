import { migrateScoreDraft, validateScoreDraft, type ScoreDraft, type ScoreDraftEventV2, type ScoreDraftReviewState, type ScoreDraftV2 } from './scoreDraft'

export type ScoreDraftReviewPatch = Partial<Pick<ScoreDraftEventV2, 'bar' | 'beat' | 'durationBeats' | 'chord' | 'strings' | 'frets' | 'strumDirection' | 'fingers' | 'reviewState'>>

export type ScoreDraftReviewEntry = {
  eventId: string
  changedAt: string
  before: ScoreDraftEventV2
  after: ScoreDraftEventV2
}

export type ScoreDraftReviewResult =
  | { ok: true; draft: ScoreDraftV2; entry: ScoreDraftReviewEntry }
  | { ok: false; error: string }

/** Applies one explicit learner correction and rejects invalid TAB rather than guessing it. */
export function applyScoreDraftReviewEdit(
  source: ScoreDraft,
  eventId: string,
  patch: ScoreDraftReviewPatch,
  changedAt = new Date().toISOString(),
): ScoreDraftReviewResult {
  const draft = migrateScoreDraft(source)
  const index = draft.events.findIndex((event) => event.id === eventId)
  if (index < 0) return { ok: false, error: '未找到要校对的谱面事件' }

  const before = draft.events[index]
  const after = { ...before, ...patch }
  const candidate: ScoreDraftV2 = { ...draft, events: draft.events.map((event, itemIndex) => itemIndex === index ? after : event) }
  const checked = validateScoreDraft(candidate)
  if (!checked.ok) return { ok: false, error: checked.errors.join('；') }

  return { ok: true, draft: checked.value, entry: { eventId, changedAt, before, after: checked.value.events[index] } }
}

export const REVIEW_STATES: readonly { value: ScoreDraftReviewState; label: string }[] = [
  { value: 'confirmed', label: '已确认' },
  { value: 'needs-review', label: '待校对' },
  { value: 'unknown', label: '未知' },
]
