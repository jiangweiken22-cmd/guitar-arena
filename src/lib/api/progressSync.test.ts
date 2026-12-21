import { describe, expect, it } from 'vitest'
import { serverStatsFromSnapshot } from './progressSync'

describe('serverStatsFromSnapshot', () => {
  it('keeps the server timezone/date contract and normalizes durations', () => {
    expect(serverStatsFromSnapshot({
      points: 0,
      todaySeconds: 125.9,
      weekSeconds: -3,
      timezone: 'Asia/Shanghai',
      today: '2026-10-17',
      checkIns: [],
    })).toMatchObject({ todaySeconds: 125, weekSeconds: 0, timezone: 'Asia/Shanghai', today: '2026-10-17' })
  })

  it('returns null when an older server omits the independent stats fields', () => {
    expect(serverStatsFromSnapshot({ points: 0, checkIns: [] })).toBeNull()
  })
})
