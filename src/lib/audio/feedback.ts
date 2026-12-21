import {
  classifyTargetEventEvidence,
  type PitchEvidence,
  type TargetEvent,
} from './audio'

export type TuningSample = { expectedHz: number; observedHz: number; confidence: number }

export type PracticeFeedbackError = {
  kind: 'wrong-note' | 'unclear-tone' | 'missed-note'
  bar: number
  beat: number
  advice: string
}

export type PracticeFeedback = {
  errors: PracticeFeedbackError[]
  reminders: string[]
}

const MAX_TUNING_OFFSET_CENTS = 90
const MIN_TUNING_SAMPLES = 3
const MIN_DISTINCT_TUNING_REFERENCES = 3
const FEEDBACK_MATCH_WINDOW_MS = 700
const FEEDBACK_EARLY_MATCH_MS = 120

/** Estimates only a stable global tuning offset; uncertain or large offsets stay uncorrected. */
export function estimateTuningOffsetCents(samples: TuningSample[]): number | null {
  const usable = samples
    .filter((sample) => sample.confidence >= .75 && finitePositive(sample.expectedHz) && finitePositive(sample.observedHz))
  if (new Set(usable.map((sample) => sample.expectedHz)).size < MIN_DISTINCT_TUNING_REFERENCES) return null
  const cents = usable
    .map((sample) => 1200 * Math.log2(sample.observedHz / sample.expectedHz))
    .filter((value) => Math.abs(value) <= MAX_TUNING_OFFSET_CENTS)
  if (cents.length < MIN_TUNING_SAMPLES) return null
  const ordered = [...cents].sort((left, right) => left - right)
  const middle = ordered[Math.floor(ordered.length / 2)]
  return cents.every((value) => Math.abs(value - middle) <= 18) ? Math.round(middle) : null
}

/** Applies a known global tuning offset to score targets without mutating them. */
export function compensateTargets(targets: TargetEvent[], tuningOffsetCents: number): TargetEvent[] {
  return targets.map((target) => ({
    ...target,
    expectedFrequenciesHz: target.expectedFrequenciesHz.map((frequencyHz) => frequencyHz * 2 ** (tuningOffsetCents / 1200)),
  }))
}

/**
 * Generates reviewable musical feedback from known score targets. A contiguous
 * skip becomes a reminder, never a wrong-note accusation.
 */
export function buildPracticeFeedback(targets: TargetEvent[], evidence: PitchEvidence[], tuningOffsetCents = 0): PracticeFeedback {
  const adjusted = compensateTargets(targets, tuningOffsetCents)
  const errors: PracticeFeedbackError[] = []
  const skipped = new Set<string>()
  let cursor = 0

  for (const item of evidence) {
    const matchingIndex = adjusted.findIndex((target, index) => index >= cursor
      && item.onsetMs - target.onsetMs >= -FEEDBACK_EARLY_MATCH_MS
      && item.onsetMs - target.onsetMs <= FEEDBACK_MATCH_WINDOW_MS
      && classifyTargetEventEvidence(target, item).classification === 'correct')
    if (matchingIndex >= 0) {
      for (let index = cursor; index < matchingIndex; index += 1) skipped.add(adjusted[index].id)
      cursor = matchingIndex + 1
      continue
    }
    const targetIndex = nearestTargetIndex(adjusted, cursor, item.onsetMs)
    if (targetIndex < 0) continue
    const classification = classifyTargetEventEvidence(adjusted[targetIndex], item).classification
    if (classification === 'wrong-note') errors.push(errorFor(adjusted[targetIndex], 'wrong-note'))
    if (classification === 'unclear') errors.push(errorFor(adjusted[targetIndex], 'unclear-tone'))
    cursor = targetIndex + 1
  }

  for (let index = cursor; index < adjusted.length; index += 1) {
    const target = adjusted[index]
    if (!skipped.has(target.id)) errors.push(errorFor(target, 'missed-note'))
  }
  const skippedTargets = adjusted.filter((target) => skipped.has(target.id))
  return { errors, reminders: skipReminder(skippedTargets) }
}

function nearestTargetIndex(targets: TargetEvent[], start: number, onsetMs: number): number {
  let closestIndex = -1
  let closestDistance = Infinity
  for (let index = start; index < targets.length; index += 1) {
    const distance = Math.abs(targets[index].onsetMs - onsetMs)
    if (distance > FEEDBACK_MATCH_WINDOW_MS) continue
    if (distance < closestDistance) {
      closestIndex = index
      closestDistance = distance
    }
  }
  return closestIndex
}

function errorFor(target: TargetEvent, kind: PracticeFeedbackError['kind']): PracticeFeedbackError {
  const location = `第 ${target.bar ?? 0} 小节第 ${target.beat ?? 0} 拍`
  const stringAndFret = target.string ? `第 ${target.string} 弦${target.fret ?? 0} 品` : '目标音'
  const fingering = target.fingering ? `；${target.fingering}` : ''
  const advice = kind === 'wrong-note'
    ? `${location} 请核对 ${stringAndFret}${fingering}`
    : kind === 'unclear-tone'
      ? `${location} 的 ${stringAndFret} 发声不够清晰，放慢后单独拨响${fingering}`
      : `${location} 似乎漏掉了 ${stringAndFret}，回到这里补一遍${fingering}`
  return { kind, bar: target.bar ?? 0, beat: target.beat ?? 0, advice }
}

function skipReminder(targets: TargetEvent[]): string[] {
  if (!targets.length) return []
  const bars = [...new Set(targets.map((target) => target.bar ?? 0))].sort((left, right) => left - right)
  const range = bars.length === 1 ? `第 ${bars[0]} 小节` : `第 ${bars[0]}–${bars.at(-1)} 小节`
  return [`${range}有跳过的片段，复盘时可以回到这里慢练。`]
}

function finitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0
}
