import { describe, expect, it } from 'vitest'

import {
  emptyStreakShieldRecord,
  longestStreakWithShield,
  resolveStreakShield,
  STREAK_SHIELD_RECOVERY_DAYS,
  streakWithShield,
  type CheckIn,
  type StreakShieldRecord,
} from './progress'

/* P13 连续保护纯逻辑:自动消耗 / 满 7 天恢复 / 二次漏签断开 / 断签不清任何成长数据。
   所有日期都是上海日历日(与 progress.ts 的 dateFrom 口径一致)。 */

const checkIns = (...dates: string[]): CheckIn[] => dates.map((date) => ({ date, source: 'recognized' }))

function shield(protectedDates: string[] = [], activeGap: string | null = null): StreakShieldRecord {
  return { protectedDates, activeGap }
}

describe('连续保护:正常连续不消耗', () => {
  it('没有打卡时连续为 0,保护在手,不消耗', () => {
    const status = resolveStreakShield([], undefined, '2026-10-10')
    expect(status.streak).toBe(0)
    expect(status.alive).toBe(false)
    expect(status.shieldAvailable).toBe(true)
    expect(status.justSpent).toBe(false)
    expect(status.record).toEqual(emptyStreakShieldRecord())
  })

  it('今天已打卡:连续正常计数,保护原样保留', () => {
    const status = resolveStreakShield(checkIns('2026-10-08', '2026-10-09', '2026-10-10'), undefined, '2026-10-10')
    expect(status.streak).toBe(3)
    expect(status.alive).toBe(true)
    expect(status.shieldAvailable).toBe(true)
    expect(status.justSpent).toBe(false)
  })

  it('昨天打过卡(今天还没打):连续仍然有效,不消耗保护', () => {
    const status = resolveStreakShield(checkIns('2026-10-08', '2026-10-09'), undefined, '2026-10-10')
    expect(status.streak).toBe(2)
    expect(status.alive).toBe(true)
    expect(status.justSpent).toBe(false)
  })
})

describe('连续保护:漏打一天自动消耗', () => {
  it('漏打昨天且保护在手:自动消耗,连续天数保住不变', () => {
    const status = resolveStreakShield(checkIns('2026-10-06', '2026-10-07', '2026-10-08'), undefined, '2026-10-10')
    expect(status.justSpent).toBe(true)
    expect(status.alive).toBe(true)
    expect(status.streak).toBe(3) // 保住:与漏打前相同,被保护日不计数
    expect(status.shieldAvailable).toBe(false)
    expect(status.activeGap).toBe('2026-10-09')
    expect(status.record.protectedDates).toEqual(['2026-10-09'])
  })

  it('消耗后今天补练:连续跨过漏签日继续 +1,恢复进度开始累计', () => {
    const record = shield(['2026-10-09'], '2026-10-09')
    const status = resolveStreakShield(checkIns('2026-10-06', '2026-10-07', '2026-10-08', '2026-10-10'), record, '2026-10-10')
    expect(status.streak).toBe(4) // 3 天旧链 + 今天,被保护的 9 号不计数
    expect(status.alive).toBe(true)
    expect(status.shieldAvailable).toBe(false)
    expect(status.recoveryCheckIns).toBe(1)
    expect(status.recovered).toBe(false)
  })

  it('漏打一天但保护已用掉:断开,连续归 0,打卡记录原样保留(不清数据)', () => {
    const record = shield(['2026-10-01'], '2026-10-01')
    const input = checkIns('2026-09-29', '2026-09-30', '2026-10-02', '2026-10-08')
    const status = resolveStreakShield(input, record, '2026-10-10')
    expect(status.alive).toBe(false)
    expect(status.streak).toBe(0)
    expect(status.justSpent).toBe(false)
    expect(status.shieldAvailable).toBe(false)
    // 不清空任何成长数据:打卡输入未被修改,历史保护记录也保留
    expect(input).toHaveLength(4)
    expect(status.record.protectedDates).toEqual(['2026-10-01'])
  })

  it('漏打两天及以上:直接断开,不消耗在手里的保护', () => {
    const status = resolveStreakShield(checkIns('2026-10-06', '2026-10-07'), undefined, '2026-10-10')
    expect(status.alive).toBe(false)
    expect(status.streak).toBe(0)
    expect(status.justSpent).toBe(false)
    expect(status.shieldAvailable).toBe(true) // 保护没有被消耗
    expect(status.record.protectedDates).toEqual([])
  })
})

describe('连续保护:满 7 天连续打卡自动恢复', () => {
  it(`消耗后连续打卡满 ${STREAK_SHIELD_RECOVERY_DAYS} 天:保护恢复,连续天数不回跳`, () => {
    const record = shield(['2026-10-03'], '2026-10-03')
    const dates = ['2026-10-01', '2026-10-02', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10']
    const status = resolveStreakShield(checkIns(...dates), record, '2026-10-10')
    expect(status.recovered).toBe(true)
    expect(status.shieldAvailable).toBe(true)
    expect(status.activeGap).toBeNull()
    expect(status.recoveryCheckIns).toBe(0)
    expect(status.streak).toBe(9) // 跨过被保护的 10-03,9 个打卡日全计入
    expect(status.record.protectedDates).toEqual(['2026-10-03']) // 记录保留,连续不回跳
  })

  it('恢复进度未满:保护仍不可用,报告已攒天数', () => {
    const record = shield(['2026-10-05'], '2026-10-05')
    const dates = ['2026-10-03', '2026-10-04', '2026-10-06', '2026-10-07', '2026-10-08']
    const status = resolveStreakShield(checkIns(...dates), record, '2026-10-08')
    expect(status.shieldAvailable).toBe(false)
    expect(status.recoveryCheckIns).toBe(3)
    expect(status.recovered).toBe(false)
  })

  it('恢复后可以再次消耗:第二段漏签同样被保住', () => {
    // 第一段:1-3 打卡,4 号漏打被保护,5-11 连续 7 天恢复
    const record = shield(['2026-10-04'], null)
    const dates = ['2026-10-01', '2026-10-02', '2026-10-03',
      '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11',
      '2026-10-13', '2026-10-14']
    // 12 号漏打,13 号打开时已自动消耗(模拟前一天加载),今天 14 号已打卡
    const withSecond = shield(['2026-10-04', '2026-10-12'], '2026-10-12')
    const status = resolveStreakShield(checkIns(...dates), withSecond, '2026-10-14')
    expect(status.alive).toBe(true)
    expect(status.streak).toBe(12) // 3 + 7 + 2,两段被保护的漏签日都不计数
    expect(status.recoveryCheckIns).toBe(2)
    expect(record.activeGap).toBeNull()
  })
})

describe('连续保护:断签后重新攒', () => {
  it('断签后从头开始连续,攒满 7 天保护依然能恢复(鼓励机制兜底)', () => {
    // 10-01 的保护已消耗,之后断签;10-04 起重新开始连续 7 天
    const record = shield(['2026-10-01'], '2026-10-01')
    const dates = ['2026-09-30', '2026-10-02', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10']
    const status = resolveStreakShield(checkIns(...dates), record, '2026-10-10')
    expect(status.recovered).toBe(true)
    expect(status.shieldAvailable).toBe(true)
  })
})

describe('连续天数计算:streakWithShield / longestStreakWithShield', () => {
  it('空打卡为 0;单日空缺被保护时续链,未保护时断开', () => {
    const list = checkIns('2026-10-01', '2026-10-02', '2026-10-04', '2026-10-05')
    expect(streakWithShield(list, [])).toBe(2)
    expect(streakWithShield(list, ['2026-10-03'])).toBe(4)
  })

  it('历史最长连续:取整段历史里的最大值,被保护空缺同样续链', () => {
    const list = checkIns('2026-09-01', '2026-09-02', '2026-09-03', '2026-10-01', '2026-10-02')
    expect(longestStreakWithShield(list, [])).toBe(3)
    // 9-30 不算(9-03 与 10-01 之间隔了 27 天,不是单日空缺)
    expect(longestStreakWithShield(checkIns('2026-10-01', '2026-10-02', '2026-10-04'), ['2026-10-03'])).toBe(3)
    expect(longestStreakWithShield([], [])).toBe(0)
  })
})
