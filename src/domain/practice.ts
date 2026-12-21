import type { PracticeMetric, PracticeScore } from './types'

export type { PracticeMetric, PracticeScore } from './types'

const MIN_CONFIDENCE = 0.6

const clamp = (value: number) => Math.min(1, Math.max(0, value))

export function scorePractice(metrics: PracticeMetric[], completion: number): PracticeScore {
  const reliableMetrics = metrics.filter(({ confidence }) => confidence >= MIN_CONFIDENCE)

  if (reliableMetrics.length === 0
    || reliableMetrics.length / Math.max(metrics.length, 1) < 0.5
    || !reliableMetrics.some(({ clarity }) => clamp(clarity) > 0)) {
    return {
      score: null,
      accuracy: null,
      reliable: false,
      excludedEvents: metrics.length - reliableMetrics.length
    }
  }

  const total = reliableMetrics.length
  const accuracy = reliableMetrics.filter(({ hit }) => hit).length / total
  const timing = reliableMetrics.reduce((sum, metric) => sum + clamp(metric.timing), 0) / total
  const clarity = reliableMetrics.reduce((sum, metric) => sum + clamp(metric.clarity), 0) / total
  const score = accuracy * 45 + timing * 25 + clarity * 20 + clamp(completion) * 10

  return {
    score: Math.round(score),
    accuracy: Math.round(accuracy * 100),
    reliable: true,
    excludedEvents: metrics.length - total
  }
}
