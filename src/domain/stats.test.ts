import { describe, expect, it } from 'vitest'
import { applyCheckIn, createProgress } from './progress'
import { allocateStatPoint, allocatedStatPoints, availableStatPoints, STATS } from './stats'

describe('stat catalog', () => {
  it('ships the four growth stats with icons', () => {
    expect(STATS.map((stat) => stat.id)).toEqual(['intonation', 'rhythm', 'steadiness', 'courage'])
    for (const stat of STATS) {
      expect(stat.name).toBeTruthy()
      expect(stat.icon).toBe(`./assets/generated/prototype-stat-${stat.id}-20261001-transparent.png`)
    }
  })
})

describe('availableStatPoints', () => {
  it('starts at zero and grows only with recognized check-ins and opened chests', () => {
    let state = createProgress()
    expect(availableStatPoints(state)).toBe(0)

    // 手动打卡不发属性点。
    state = applyCheckIn(state, '2026-08-18', 'manual', 30)
    expect(availableStatPoints(state)).toBe(0)

    state = applyCheckIn(state, '2026-08-18', 'recognized', 30)
    state = applyCheckIn(state, '2026-08-19', 'recognized', 30)
    expect(availableStatPoints(state)).toBe(2)

    // 已开宝箱每个加一点。
    state = { ...state, claimedTreasures: [7, 14] }
    expect(availableStatPoints(state)).toBe(4)
  })

  it('subtracts allocated points and never goes below zero', () => {
    let state = applyCheckIn(createProgress(), '2026-08-18', 'recognized', 30)
    state = allocateStatPoint(state, 'rhythm')
    expect(availableStatPoints(state)).toBe(0)

    // 旧数据被外部改动时也不出现负数。
    const corrupted = { ...state, allocatedStats: { rhythm: 5 } }
    expect(availableStatPoints(corrupted)).toBe(0)
  })
})

describe('allocateStatPoint', () => {
  it('spends one available point on the chosen stat', () => {
    let state = applyCheckIn(createProgress(), '2026-08-18', 'recognized', 30)
    state = applyCheckIn(state, '2026-08-19', 'recognized', 30)

    state = allocateStatPoint(state, 'intonation')
    state = allocateStatPoint(state, 'intonation')

    expect(state.allocatedStats).toEqual({ intonation: 2 })
    expect(allocatedStatPoints(state)).toBe(2)
    expect(availableStatPoints(state)).toBe(0)
  })

  it('refuses to allocate without available points', () => {
    const state = createProgress()

    expect(() => allocateStatPoint(state, 'courage')).toThrow(/属性点不足/)
    expect(() => allocateStatPoint(state, 'courage')).toThrow(/认真练琴/)
  })

  it('rejects unknown stats', () => {
    const state = applyCheckIn(createProgress(), '2026-08-18', 'recognized', 30)

    expect(() => allocateStatPoint(state, 'luck' as never)).toThrow(/未找到该属性/)
  })
})
